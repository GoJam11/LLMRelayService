/**
 * Extensible provider remaining-quota / credits fetcher with short-lived in-memory caching.
 *
 * Currently implemented adapters:
 *   - `vercel`: Vercel AI Gateway (`GET /v1/credits` — 5h rolling window, monthly Token Pass,
 *     account balance, and lifetime spend).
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

export interface ProviderQuotaSnapshot {
  channelName: string;
  builtinProvider: string;
  builtinProviderLabel: string;
  currency: 'USD';
  balance: number | null;
  totalUsed: number | null;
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

const QUOTA_ADAPTERS: Record<string, ProviderQuotaFetcher> = {
  vercel: fetchVercelAiGatewayQuota,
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
