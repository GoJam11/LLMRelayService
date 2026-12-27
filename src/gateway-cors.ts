import { eq } from 'drizzle-orm';
import { createDbClient, type DbClient } from './db/client';
import { gatewaySettings } from './db/schema';

export interface GatewayCorsSettings {
  /** Whether cross-origin (CORS) headers are enabled for responses. */
  enabled: boolean;
  /** '*' or comma-separated allowed origin URLs (e.g. 'https://app.example.com, http://localhost:3000'). */
  allowOrigin: string;
}

export type GatewayCorsSettingsView = GatewayCorsSettings & {
  defaults: GatewayCorsSettings;
  updatedAt: number | null;
};

type GatewayCorsSettingsInput = Partial<GatewayCorsSettings>;

const SETTINGS_KEY = 'gateway.cors';
const SETTINGS_CACHE_TTL_MS = 5_000;
const SETTINGS_WARNING_INTERVAL_MS = 60_000;

export const CODE_DEFAULT_GATEWAY_CORS: GatewayCorsSettings = {
  enabled: true,
  allowOrigin: '*',
};

let db: DbClient | null = null;
let cachedSettings: GatewayCorsSettingsView | null = null;
let cachedSettingsLoadedAt = 0;
let pendingRefresh: Promise<GatewayCorsSettingsView> | null = null;
let lastSettingsWarningAt = 0;

function getDb(): DbClient {
  if (!db) db = createDbClient();
  return db;
}

function readBooleanEnv(name: string): boolean | undefined {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return undefined;
}

function readNonEmptyStringEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw ? raw : undefined;
}

export function getGatewayCorsDefaults(): GatewayCorsSettings {
  return {
    enabled: readBooleanEnv('CORS_ENABLED') ?? CODE_DEFAULT_GATEWAY_CORS.enabled,
    allowOrigin: readNonEmptyStringEnv('CORS_ALLOW_ORIGIN') ?? CODE_DEFAULT_GATEWAY_CORS.allowOrigin,
  };
}

function normalizeAllowOrigin(rawValue: string, enabled: boolean): string {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    if (enabled) {
      throw new Error('allowOrigin 不能为空，请填写 * 或逗号分隔的来源 URL');
    }
    return '*';
  }

  if (trimmed === '*') return '*';

  const parts = trimmed
    .split(/[,\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    if (enabled) {
      throw new Error('allowOrigin 不能为空，请填写 * 或逗号分隔的来源 URL');
    }
    return '*';
  }

  if (parts.includes('*')) {
    if (parts.length > 1) {
      throw new Error('allowOrigin 为 * 时不能与其他来源混用');
    }
    return '*';
  }

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    let url: URL;
    try {
      url = new URL(part);
    } catch {
      throw new Error(`allowOrigin 包含无效 URL: "${part}"`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`allowOrigin 仅支持 http/https 来源: "${part}"`);
    }
    if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
      throw new Error(`allowOrigin 只能填写来源（协议+域名+端口），不能包含路径或参数: "${part}"`);
    }
    const origin = url.origin;
    const key = origin.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(origin);
    }
  }

  return normalized.join(', ');
}

export function normalizeGatewayCorsSettings(
  input: GatewayCorsSettingsInput,
  defaults = getGatewayCorsDefaults(),
): GatewayCorsSettings {
  const enabled = input.enabled === undefined ? defaults.enabled : input.enabled;
  if (typeof enabled !== 'boolean') {
    throw new Error('enabled must be a boolean');
  }

  const rawAllowOrigin = input.allowOrigin === undefined ? defaults.allowOrigin : input.allowOrigin;
  if (typeof rawAllowOrigin !== 'string') {
    throw new Error('allowOrigin must be a string');
  }

  return {
    enabled,
    allowOrigin: normalizeAllowOrigin(rawAllowOrigin, enabled),
  };
}

function buildSettingsView(
  input: GatewayCorsSettingsInput,
  updatedAt: number | null,
  defaults = getGatewayCorsDefaults(),
): GatewayCorsSettingsView {
  return {
    ...normalizeGatewayCorsSettings(input, defaults),
    defaults,
    updatedAt,
  };
}

function parseStoredSettings(valueJson: string): GatewayCorsSettingsInput {
  if (!valueJson.trim()) return {};
  const parsed = JSON.parse(valueJson) as Record<string, unknown>;
  return {
    enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : undefined,
    allowOrigin: typeof parsed.allowOrigin === 'string' ? parsed.allowOrigin : undefined,
  };
}

function warnSettingsFallback(error: unknown): void {
  const now = Date.now();
  if (now - lastSettingsWarningAt < SETTINGS_WARNING_INTERVAL_MS) return;
  lastSettingsWarningAt = now;
  console.warn(
    '[GATEWAY_CORS_SETTINGS_FALLBACK]',
    error instanceof Error ? error.message : String(error),
  );
}

export function clearGatewayCorsSettingsCache(): void {
  cachedSettings = null;
  cachedSettingsLoadedAt = 0;
  pendingRefresh = null;
}

function loadCorsSettingsFromDb(): Promise<GatewayCorsSettingsView> {
  if (pendingRefresh) return pendingRefresh;

  pendingRefresh = (async () => {
    try {
      const rows = await getDb()
        .select()
        .from(gatewaySettings)
        .where(eq(gatewaySettings.key, SETTINGS_KEY))
        .limit(1);

      const row = rows[0];
      const view = row
        ? buildSettingsView(parseStoredSettings(row.valueJson), row.updatedAt)
        : buildSettingsView({}, null);

      cachedSettings = view;
      cachedSettingsLoadedAt = Date.now();
      return view;
    } catch (error) {
      warnSettingsFallback(error);
      if (cachedSettings) return cachedSettings;
      return buildSettingsView({}, null);
    } finally {
      pendingRefresh = null;
    }
  })();

  return pendingRefresh;
}

/**
 * Synchronous read for hot-path CORS header injection.
 * Triggers a background single-flight refresh when the 5s cache TTL expires.
 */
export function getCachedGatewayCorsSettings(): GatewayCorsSettings {
  const now = Date.now();
  if (cachedSettings) {
    if (now - cachedSettingsLoadedAt >= SETTINGS_CACHE_TTL_MS && !pendingRefresh) {
      void loadCorsSettingsFromDb();
    }
    return { enabled: cachedSettings.enabled, allowOrigin: cachedSettings.allowOrigin };
  }
  return getGatewayCorsDefaults();
}

export async function warmGatewayCorsSettings(): Promise<GatewayCorsSettingsView> {
  return loadCorsSettingsFromDb();
}

export async function getGatewayCorsSettings(): Promise<GatewayCorsSettingsView> {
  const now = Date.now();
  if (cachedSettings && now - cachedSettingsLoadedAt < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings;
  }
  return loadCorsSettingsFromDb();
}

export async function updateGatewayCorsSettings(
  input: GatewayCorsSettingsInput,
): Promise<GatewayCorsSettingsView> {
  const defaults = getGatewayCorsDefaults();
  const current = await getGatewayCorsSettings();
  const merged: GatewayCorsSettingsInput = {
    enabled: input.enabled === undefined ? current.enabled : input.enabled,
    allowOrigin: input.allowOrigin === undefined ? current.allowOrigin : input.allowOrigin,
  };
  const settings = normalizeGatewayCorsSettings(merged, defaults);
  const updatedAt = Date.now();

  await getDb()
    .insert(gatewaySettings)
    .values({
      key: SETTINGS_KEY,
      valueJson: JSON.stringify(settings),
      updatedAt,
    })
    .onConflictDoUpdate({
      target: gatewaySettings.key,
      set: {
        valueJson: JSON.stringify(settings),
        updatedAt,
      },
    });

  cachedSettings = buildSettingsView(settings, updatedAt, defaults);
  cachedSettingsLoadedAt = updatedAt;
  return cachedSettings;
}
