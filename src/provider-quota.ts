/**
 * Extensible provider remaining-quota / credits fetcher with short-lived in-memory caching.
 *
 * Currently implemented adapters:
 *   - `vercel`: Vercel AI Gateway (`GET /v1/credits` — 5h rolling window, monthly Token Pass,
 *     account balance, and lifetime spend).
 *   - `deepseek`: DeepSeek Official (`GET /user/balance` — availability flag and per-currency
 *     total/granted/topped-up balances).
 *   - `commandcode`: CommandCode (`GET /alpha/billing/credits` + best-effort
 *     `GET /alpha/billing/subscriptions` — 5h/weekly rolling windows, monthly grant, and balance).
 */

import { getBuiltinProviderById, type BuiltinProviderDefinition } from './builtin-providers';

export type QuotaWindowPeriod = '5h' | 'daily' | 'weekly' | 'monthly' | 'balance' | 'other';
export type QuotaUnit = 'usd' | 'tokens' | 'requests' | 'credits';
export type QuotaWindowStatus = 'active' | 'idle' | 'exhausted' | 'available';

export interface ProviderQuotaWindow {
  id: string;
  period: QuotaWindowPeriod;
  label: string;
  unit: QuotaUnit;
  limit: number | null;
  used: number | null;
  remaining: number | null;
  remainingPercent: number | null;
  usedPercent: number | null;
  startedAt: string | null;
  resetsAt: string | null;
  status: QuotaWindowStatus;
}

export interface ProviderBalanceBreakdownItem {
  currency: string;
  total: number;
  granted: number | null;
  toppedUp: number | null;
}

export interface ProviderQuotaSnapshot {
  channelName: string;
  builtinProvider: string;
  builtinProviderLabel: string;
  currency: string;
  balance: number | null;
  totalUsed: number | null;
  planName?: string;
  isAvailable?: boolean;
  balanceBreakdown?: ProviderBalanceBreakdownItem[];
  windows: ProviderQuotaWindow[];
  fetchedAt: number;
  cached: boolean;
  raw?: unknown;
}

export interface ProviderQuotaRequestContext {
  channelName: string;
  builtinProvider: BuiltinProviderDefinition;
  targetBaseUrl: string;
  authHeader: 'authorization' | 'x-api-key';
  authValue: string;
  timeoutMs?: number;
}

type ProviderQuotaFetcher = (
  ctx: ProviderQuotaRequestContext,
  fetchImpl: typeof fetch,
) => Promise<ProviderQuotaSnapshot>;

const DEFAULT_QUOTA_TIMEOUT_MS = 15_000;
const QUOTA_CACHE_TTL_MS = 30_000;

interface QuotaCacheEntry {
  fingerprint: string;
  snapshot: ProviderQuotaSnapshot;
  expiresAt: number;
}

const quotaCache = new Map<string, QuotaCacheEntry>();

function hashFingerprint(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function buildCacheFingerprint(ctx: {
  builtinProvider: string;
  targetBaseUrl: string;
  authHeader: string;
  authValue: string;
}): string {
  return hashFingerprint(`${ctx.builtinProvider}|${ctx.targetBaseUrl}|${ctx.authHeader}|${ctx.authValue}`);
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseOptionalIsoString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function roundPercent(value: number): number {
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 10) / 10;
}

function computePercents(
  limit: number | null,
  used: number | null,
  remaining: number | null,
): { usedPercent: number | null; remainingPercent: number | null } {
  if (limit == null || limit <= 0) {
    return { usedPercent: null, remainingPercent: null };
  }
  if (remaining != null) {
    const remPct = roundPercent((remaining / limit) * 100);
    return { remainingPercent: remPct, usedPercent: roundPercent(100 - remPct) };
  }
  if (used != null) {
    const usedPct = roundPercent((used / limit) * 100);
    return { usedPercent: usedPct, remainingPercent: roundPercent(100 - usedPct) };
  }
  return { usedPercent: null, remainingPercent: null };
}

function buildAuthHeaders(authHeader: 'authorization' | 'x-api-key', authValue: string): Record<string, string> {
  if (authHeader === 'authorization') {
    const value = /^Bearer\s+/i.test(authValue) ? authValue : `Bearer ${authValue}`;
    return { Authorization: value };
  }
  return { 'x-api-key': authValue };
}

/**
 * Parse the Vercel AI Gateway `/v1/credits` response into a normalized snapshot.
 */
export function parseVercelCreditsPayload(
  channelName: string,
  builtinDef: BuiltinProviderDefinition,
  raw: unknown,
  fetchedAt = Date.now(),
): ProviderQuotaSnapshot {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};

  const balance = parseFiniteNumber(record.balance);
  const totalUsed = parseFiniteNumber(record.total_used);
  const windows: ProviderQuotaWindow[] = [];

  const tokenPass = record.token_pass && typeof record.token_pass === 'object' && !Array.isArray(record.token_pass)
    ? (record.token_pass as Record<string, unknown>)
    : null;

  if (tokenPass) {
    const windowObj = tokenPass.window && typeof tokenPass.window === 'object' && !Array.isArray(tokenPass.window)
      ? (tokenPass.window as Record<string, unknown>)
      : null;

    if (windowObj) {
      const limit = parseFiniteNumber(windowObj.limit);
      const used = parseFiniteNumber(windowObj.used) ?? 0;
      const remaining = limit != null ? Math.max(0, limit - used) : null;
      const startedAt = parseOptionalIsoString(windowObj.started_at);
      const resetsAt = parseOptionalIsoString(windowObj.resets_at);
      const { usedPercent, remainingPercent } = computePercents(limit, used, remaining);

      const status: QuotaWindowStatus = remaining != null && remaining <= 0
        ? 'exhausted'
        : !startedAt && !resetsAt && used === 0
          ? 'idle'
          : 'active';

      windows.push({
        id: 'window_5h',
        period: '5h',
        label: '5小时窗口',
        unit: 'usd',
        limit,
        used,
        remaining,
        remainingPercent,
        usedPercent,
        startedAt,
        resetsAt,
        status,
      });
    }

    const granted = parseFiniteNumber(tokenPass.granted);
    const remaining = parseFiniteNumber(tokenPass.remaining);
    const used = granted != null && remaining != null
      ? Math.max(0, granted - remaining)
      : parseFiniteNumber(tokenPass.used);
    const resetsAt = parseOptionalIsoString(tokenPass.resets_at);
    const { usedPercent, remainingPercent } = computePercents(granted, used, remaining);

    const status: QuotaWindowStatus = remaining != null && remaining <= 0
      ? 'exhausted'
      : 'active';

    windows.push({
      id: 'monthly_token_pass',
      period: 'monthly',
      label: '月度额度',
      unit: 'usd',
      limit: granted,
      used,
      remaining,
      remainingPercent,
      usedPercent,
      startedAt: null,
      resetsAt,
      status,
    });
  }

  return {
    channelName,
    builtinProvider: builtinDef.id,
    builtinProviderLabel: builtinDef.label,
    currency: 'USD',
    balance,
    totalUsed,
    windows,
    fetchedAt,
    cached: false,
    raw,
  };
}

function buildVercelCreditsUrl(targetBaseUrl: string): string {
  const base = targetBaseUrl.replace(/\/+$/, '');
  return base.endsWith('/v1') ? `${base}/credits` : `${base}/v1/credits`;
}

async function fetchVercelAiGatewayQuota(
  ctx: ProviderQuotaRequestContext,
  fetchImpl: typeof fetch,
): Promise<ProviderQuotaSnapshot> {
  const url = buildVercelCreditsUrl(ctx.targetBaseUrl);
  const headers = {
    ...buildAuthHeaders(ctx.authHeader, ctx.authValue),
    Accept: 'application/json',
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ctx.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('aborted') || message.includes('AbortError')) {
      throw new Error('查询 Vercel 剩余额度超时（15 秒）');
    }
    throw new Error(`查询 Vercel 剩余额度失败: ${message}`);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    let errorDetail = '';
    try {
      const parsed = JSON.parse(errorText) as { error?: { message?: string }; message?: string };
      errorDetail = parsed.error?.message || parsed.message || '';
    } catch {
      errorDetail = errorText.slice(0, 200);
    }

    if (response.status === 401) {
      throw new Error(errorDetail ? `Vercel API Key 无效或已过期: ${errorDetail}` : 'Vercel API Key 无效或已过期');
    }
    if (response.status === 403) {
      throw new Error(
        errorDetail
          ? `无权读取 Vercel 额度（请勿使用仅限 Token Pass 的受限 Key）: ${errorDetail}`
          : '无权读取 Vercel 额度（请确认使用的是标准团队 AI Gateway API Key，而非仅限 Token Pass 的受限 Key）',
      );
    }
    if (response.status === 429) {
      throw new Error(errorDetail ? `查询 Vercel 额度请求过于频繁: ${errorDetail}` : '查询 Vercel 额度请求过于频繁，请稍后重试');
    }
    throw new Error(`上游返回 HTTP ${response.status}${errorDetail ? `: ${errorDetail}` : ''}`);
  }

  const raw = await response.json().catch(() => {
    throw new Error('Vercel 额度接口返回了无效的 JSON 响应');
  });

  return parseVercelCreditsPayload(ctx.channelName, ctx.builtinProvider, raw, Date.now());
}

/**
 * Parse the DeepSeek `/user/balance` response into a normalized snapshot.
 */
export function parseDeepSeekBalancePayload(
  channelName: string,
  builtinDef: BuiltinProviderDefinition,
  raw: unknown,
  fetchedAt = Date.now(),
): ProviderQuotaSnapshot {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};

  const isAvailable = typeof record.is_available === 'boolean' ? record.is_available : undefined;
  const rawInfos = Array.isArray(record.balance_infos) ? record.balance_infos : [];
  const balanceBreakdown: ProviderBalanceBreakdownItem[] = [];

  for (const entry of rawInfos) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const currencyRaw = typeof item.currency === 'string' ? item.currency.trim().toUpperCase() : '';
    const total = parseFiniteNumber(item.total_balance);
    if (!currencyRaw || total == null) continue;
    balanceBreakdown.push({
      currency: currencyRaw,
      total,
      granted: parseFiniteNumber(item.granted_balance),
      toppedUp: parseFiniteNumber(item.topped_up_balance),
    });
  }

  const primary = balanceBreakdown.find((item) => item.total > 0) ?? balanceBreakdown[0];

  return {
    channelName,
    builtinProvider: builtinDef.id,
    builtinProviderLabel: builtinDef.label,
    currency: primary?.currency ?? 'CNY',
    balance: primary?.total ?? null,
    totalUsed: null,
    ...(isAvailable !== undefined ? { isAvailable } : {}),
    balanceBreakdown,
    windows: [],
    fetchedAt,
    cached: false,
    raw,
  };
}

function buildDeepSeekBalanceUrl(targetBaseUrl: string): string {
  try {
    const parsed = new URL(targetBaseUrl);
    return `${parsed.origin}/user/balance`;
  } catch {
    const base = targetBaseUrl.trim().replace(/\/+$/, '').replace(/\/(v1|anthropic)$/i, '');
    return `${base}/user/balance`;
  }
}

function buildBearerAuthHeader(authValue: string): Record<string, string> {
  const rawToken = authValue.trim().replace(/^Bearer\s+/i, '').trim();
  return { Authorization: `Bearer ${rawToken}` };
}

async function fetchDeepSeekBalanceQuota(
  ctx: ProviderQuotaRequestContext,
  fetchImpl: typeof fetch,
): Promise<ProviderQuotaSnapshot> {
  const url = buildDeepSeekBalanceUrl(ctx.targetBaseUrl);
  // DeepSeek `/user/balance` always requires `Authorization: Bearer <key>`,
  // even for `deepseek-anthropic` channels that store `x-api-key` for inference.
  const headers = {
    ...buildBearerAuthHeader(ctx.authValue),
    Accept: 'application/json',
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ctx.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('aborted') || message.includes('AbortError')) {
      throw new Error('查询 DeepSeek 余额超时（15 秒）');
    }
    throw new Error(`查询 DeepSeek 余额失败: ${message}`);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    let errorDetail = '';
    try {
      const parsed = JSON.parse(errorText) as { error?: { message?: string }; message?: string };
      errorDetail = parsed.error?.message || parsed.message || '';
    } catch {
      errorDetail = errorText.slice(0, 200);
    }

    if (response.status === 401) {
      throw new Error(errorDetail ? `DeepSeek API Key 无效或已过期: ${errorDetail}` : 'DeepSeek API Key 无效或已过期');
    }
    if (response.status === 403) {
      throw new Error(errorDetail ? `无权读取 DeepSeek 余额: ${errorDetail}` : '无权读取 DeepSeek 余额');
    }
    if (response.status === 429) {
      throw new Error(errorDetail ? `查询 DeepSeek 余额请求过于频繁: ${errorDetail}` : '查询 DeepSeek 余额请求过于频繁，请稍后重试');
    }
    throw new Error(`上游返回 HTTP ${response.status}${errorDetail ? `: ${errorDetail}` : ''}`);
  }

  const raw = await response.json().catch(() => {
    throw new Error('DeepSeek 余额接口返回了无效的 JSON 响应');
  });

  return parseDeepSeekBalancePayload(ctx.channelName, ctx.builtinProvider, raw, Date.now());
}

interface CommandCodePlanInfo {
  id: string;
  displayName: string;
  monthlyCreditsUSD: number;
}

const COMMAND_CODE_PLAN_CATALOG: Record<string, CommandCodePlanInfo> = {
  'individual-go': { id: 'individual-go', displayName: 'Go', monthlyCreditsUSD: 10 },
  'individual-go-v1': { id: 'individual-go-v1', displayName: 'Go', monthlyCreditsUSD: 10 },
  'individual-goat': { id: 'individual-goat', displayName: 'GOAT', monthlyCreditsUSD: 70 },
  'individual-pro': { id: 'individual-pro', displayName: 'Pro', monthlyCreditsUSD: 30 },
  'individual-pro-v1': { id: 'individual-pro-v1', displayName: 'Pro', monthlyCreditsUSD: 80 },
  'individual-max': { id: 'individual-max', displayName: 'Max', monthlyCreditsUSD: 150 },
  'individual-ultra': { id: 'individual-ultra', displayName: 'Ultra', monthlyCreditsUSD: 300 },
};

function parseEpochOrIsoDate(value: unknown): string | null {
  const num = parseFiniteNumber(value);
  if (num != null) {
    if (num <= 0) return null;
    const ms = num > 10_000_000_000 ? num : num * 1000;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  const iso = parseOptionalIsoString(value);
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function parseCommandCodeSubscription(raw: unknown): {
  planId: string;
  status: string;
  currentPeriodEnd: string | null;
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const root = raw as Record<string, unknown>;
  if (root.success !== true) return null;
  if (!root.data || typeof root.data !== 'object' || Array.isArray(root.data)) return null;
  const data = root.data as Record<string, unknown>;
  const planId = typeof data.planId === 'string' ? data.planId.trim() : '';
  if (!planId) return null;
  return {
    planId,
    status: typeof data.status === 'string' ? data.status : 'unknown',
    currentPeriodEnd: parseEpochOrIsoDate(data.currentPeriodEnd),
  };
}

function buildCommandCodeWindow(
  id: string,
  period: QuotaWindowPeriod,
  label: string,
  rawWindow: unknown,
): ProviderQuotaWindow | null {
  if (!rawWindow || typeof rawWindow !== 'object' || Array.isArray(rawWindow)) return null;
  const win = rawWindow as Record<string, unknown>;
  const cap = parseFiniteNumber(win.cap);
  if (cap == null || cap <= 0) return null;
  const used = parseFiniteNumber(win.used) ?? 0;
  const remaining = Math.max(0, cap - used);
  const resetsAt = parseEpochOrIsoDate(win.resetAt);
  const { usedPercent, remainingPercent } = computePercents(cap, used, remaining);
  const status: QuotaWindowStatus =
    win.exceeded === true || remaining <= 0
      ? 'exhausted'
      : !resetsAt && used === 0
        ? 'idle'
        : 'active';
  return {
    id,
    period,
    label,
    unit: 'usd',
    limit: cap,
    used,
    remaining,
    remainingPercent,
    usedPercent,
    startedAt: null,
    resetsAt,
    status,
  };
}

/**
 * Parse CommandCode `/alpha/billing/credits` (and optional `/alpha/billing/subscriptions`)
 * responses into a normalized quota snapshot. Ported from CodexBar's CommandCode fetcher.
 */
export function parseCommandCodeQuotaPayload(
  channelName: string,
  builtinDef: BuiltinProviderDefinition,
  creditsRaw: unknown,
  subscriptionRaw: unknown,
  fetchedAt = Date.now(),
): ProviderQuotaSnapshot {
  const root = creditsRaw && typeof creditsRaw === 'object' && !Array.isArray(creditsRaw)
    ? (creditsRaw as Record<string, unknown>)
    : {};
  const credits = root.credits && typeof root.credits === 'object' && !Array.isArray(root.credits)
    ? (root.credits as Record<string, unknown>)
    : null;
  if (!credits) {
    throw new Error('CommandCode 额度接口缺少 credits 字段');
  }
  const monthlyCredits = parseFiniteNumber(credits.monthlyCredits);
  if (monthlyCredits == null) {
    throw new Error('CommandCode 额度接口缺少 monthlyCredits 字段');
  }
  const purchasedCredits = parseFiniteNumber(credits.purchasedCredits) ?? 0;
  const freeCredits = parseFiniteNumber(credits.freeCredits) ?? 0;
  const monthlyCreditsGranted = parseFiniteNumber(credits.monthlyCreditsGranted);

  const windowLimits = (root.windowLimits && typeof root.windowLimits === 'object' && !Array.isArray(root.windowLimits)
    ? (root.windowLimits as Record<string, unknown>)
    : null) ?? (credits.windowLimits && typeof credits.windowLimits === 'object' && !Array.isArray(credits.windowLimits)
    ? (credits.windowLimits as Record<string, unknown>)
    : null);

  const windows: ProviderQuotaWindow[] = [];
  const fiveHour = buildCommandCodeWindow('window_5h', '5h', '5小时窗口', windowLimits?.fiveHour);
  if (fiveHour) windows.push(fiveHour);
  const weekly = buildCommandCodeWindow('window_weekly', 'weekly', '每周额度', windowLimits?.weekly);
  if (weekly) windows.push(weekly);

  const subscription = parseCommandCodeSubscription(subscriptionRaw);
  const catalogPlan = subscription ? COMMAND_CODE_PLAN_CATALOG[subscription.planId.toLowerCase()] : undefined;
  const monthlyLimit =
    monthlyCreditsGranted != null && monthlyCreditsGranted > 0
      ? monthlyCreditsGranted
      : catalogPlan?.monthlyCreditsUSD ?? null;

  if (monthlyLimit != null || monthlyCredits > 0) {
    const used = monthlyLimit != null ? Math.max(0, monthlyLimit - monthlyCredits) : null;
    const { usedPercent, remainingPercent } = computePercents(monthlyLimit, used, monthlyCredits);
    windows.push({
      id: 'monthly_credits',
      period: 'monthly',
      label: '月度额度',
      unit: 'usd',
      limit: monthlyLimit,
      used,
      remaining: monthlyCredits,
      remainingPercent,
      usedPercent,
      startedAt: null,
      resetsAt: subscription?.currentPeriodEnd ?? null,
      status: monthlyCredits <= 0 ? 'exhausted' : 'active',
    });
  }

  const totalBalance = Math.round((monthlyCredits + purchasedCredits + freeCredits) * 1e6) / 1e6;
  const planName = catalogPlan?.displayName ?? subscription?.planId;

  return {
    channelName,
    builtinProvider: builtinDef.id,
    builtinProviderLabel: builtinDef.label,
    currency: 'USD',
    balance: totalBalance,
    totalUsed: null,
    ...(planName ? { planName } : {}),
    windows,
    fetchedAt,
    cached: false,
    raw: {
      credits: creditsRaw,
      ...(subscriptionRaw !== undefined ? { subscription: subscriptionRaw } : {}),
    },
  };
}

function buildCommandCodeOrigin(targetBaseUrl: string): string {
  try {
    return new URL(targetBaseUrl).origin;
  } catch {
    return 'https://api.commandcode.ai';
  }
}

async function fetchCommandCodeQuota(
  ctx: ProviderQuotaRequestContext,
  fetchImpl: typeof fetch,
): Promise<ProviderQuotaSnapshot> {
  const origin = buildCommandCodeOrigin(ctx.targetBaseUrl);
  const headers = {
    ...buildBearerAuthHeader(ctx.authValue),
    Accept: 'application/json',
  };

  // Start best-effort subscription enrichment in parallel with credits lookup.
  const subController = new AbortController();
  const subPromise = fetchImpl(`${origin}/alpha/billing/subscriptions`, {
    method: 'GET',
    headers,
    signal: subController.signal,
  })
    .then(async (res) => (res.ok ? res.json().catch(() => null) : null))
    .catch(() => null);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ctx.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS);

  let creditsRes: Response;
  try {
    creditsRes = await fetchImpl(`${origin}/alpha/billing/credits`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    subController.abort();
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('aborted') || message.includes('AbortError')) {
      throw new Error('查询 CommandCode 剩余额度超时（15 秒）');
    }
    throw new Error(`查询 CommandCode 剩余额度失败: ${message}`);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!creditsRes.ok) {
    subController.abort();
    const errorText = await creditsRes.text().catch(() => '');
    let errorDetail = '';
    try {
      const parsed = JSON.parse(errorText) as { error?: { message?: string }; message?: string };
      errorDetail = parsed.error?.message || parsed.message || '';
    } catch {
      errorDetail = errorText.slice(0, 200);
    }

    if (creditsRes.status === 401 || creditsRes.status === 403) {
      throw new Error(errorDetail ? `CommandCode API Key 无效或无权读取额度: ${errorDetail}` : 'CommandCode API Key 无效或无权读取额度');
    }
    if (creditsRes.status === 429) {
      throw new Error(errorDetail ? `查询 CommandCode 额度请求过于频繁: ${errorDetail}` : '查询 CommandCode 额度请求过于频繁，请稍后重试');
    }
    throw new Error(`上游返回 HTTP ${creditsRes.status}${errorDetail ? `: ${errorDetail}` : ''}`);
  }

  const creditsRaw = await creditsRes.json().catch(() => {
    subController.abort();
    throw new Error('CommandCode 额度接口返回了无效的 JSON 响应');
  });

  // Give subscriptions up to 3s grace after credits completes; never fail overall lookup on it.
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const subscriptionRaw = await Promise.race([
    subPromise,
    new Promise<null>((resolve) => {
      graceTimer = setTimeout(() => {
        subController.abort();
        resolve(null);
      }, 3_000);
    }),
  ]);
  if (graceTimer) clearTimeout(graceTimer);

  return parseCommandCodeQuotaPayload(
    ctx.channelName,
    ctx.builtinProvider,
    creditsRaw,
    subscriptionRaw,
    Date.now(),
  );
}

const QUOTA_ADAPTERS: Record<string, ProviderQuotaFetcher> = {
  vercel: fetchVercelAiGatewayQuota,
  deepseek: fetchDeepSeekBalanceQuota,
  commandcode: fetchCommandCodeQuota,
};

export function clearProviderQuotaCache(channelName?: string): void {
  if (channelName === undefined) {
    quotaCache.clear();
    return;
  }
  quotaCache.delete(channelName);
}

export async function fetchProviderQuota(
  params: {
    channelName: string;
    builtinProviderId: string;
    targetBaseUrl: string;
    authHeader: 'authorization' | 'x-api-key';
    authValue: string;
    timeoutMs?: number;
  },
  options?: {
    refresh?: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<ProviderQuotaSnapshot> {
  const builtinDef = getBuiltinProviderById(params.builtinProviderId);
  if (!builtinDef || !builtinDef.capabilities.quota) {
    throw new Error('该渠道不支持额度查询');
  }
  const adapter = QUOTA_ADAPTERS[builtinDef.id];
  if (!adapter) {
    throw new Error(`内置渠道 "${builtinDef.label}" 尚未实现额度查询适配器`);
  }
  if (!params.authValue) {
    throw new Error('该渠道未配置认证信息，无法查询剩余额度');
  }

  const fingerprint = buildCacheFingerprint({
    builtinProvider: builtinDef.id,
    targetBaseUrl: params.targetBaseUrl,
    authHeader: params.authHeader,
    authValue: params.authValue,
  });

  const now = Date.now();
  const cachedEntry = quotaCache.get(params.channelName);
  if (
    !options?.refresh &&
    cachedEntry &&
    cachedEntry.fingerprint === fingerprint &&
    cachedEntry.expiresAt > now
  ) {
    return { ...cachedEntry.snapshot, cached: true };
  }

  const snapshot = await adapter(
    {
      channelName: params.channelName,
      builtinProvider: builtinDef,
      targetBaseUrl: params.targetBaseUrl,
      authHeader: params.authHeader,
      authValue: params.authValue,
      timeoutMs: params.timeoutMs,
    },
    options?.fetchImpl ?? fetch,
  );

  quotaCache.set(params.channelName, {
    fingerprint,
    snapshot,
    expiresAt: Date.now() + QUOTA_CACHE_TTL_MS,
  });

  return snapshot;
}
