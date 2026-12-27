import { eq } from 'drizzle-orm';
import { createDbClient, type DbClient } from './db/client';
import { gatewaySettings } from './db/schema';

export const BYTES_PER_GB = 1024 * 1024 * 1024;
export const BYTES_PER_MB = 1024 * 1024;

export interface RequestDetailStorageSettings {
  /** Maximum retained request detail bytes (payloads + headers). 0 disables byte-based pruning. */
  maxDetailBytes: number;
  /** Maximum retained request record count. 0 disables count-based pruning. */
  maxRecords: number;
}

export interface RequestDetailStorageLimit {
  minBytes: number;
  minPositiveBytes: number;
  maxBytes: number;
  allowZero: true;
  minRecords: number;
  minPositiveRecords: number;
  maxRecords: number;
  allowZeroRecords: true;
}

export interface RequestDetailStorageUsage {
  currentDetailBytes: number;
  rowsWithDetails: number;
  totalRows: number;
  tableTotalBytes: number | null;
}

export type RequestDetailStorageSettingsView = RequestDetailStorageSettings & {
  defaults: RequestDetailStorageSettings;
  limits: RequestDetailStorageLimit;
  updatedAt: number | null;
  usage?: RequestDetailStorageUsage;
};

type RequestDetailStorageSettingsInput = Partial<RequestDetailStorageSettings>;

const SETTINGS_KEY = 'gateway.request_detail_storage';
const SETTINGS_CACHE_TTL_MS = 5_000;
const SETTINGS_WARNING_INTERVAL_MS = 60_000;

export const CODE_DEFAULT_REQUEST_DETAIL_STORAGE: RequestDetailStorageSettings = {
  maxDetailBytes: 10 * BYTES_PER_GB,
  maxRecords: 50_000,
};

export const REQUEST_DETAIL_STORAGE_LIMITS: RequestDetailStorageLimit = {
  minBytes: 0,
  minPositiveBytes: 100 * BYTES_PER_MB,
  maxBytes: 1024 * BYTES_PER_GB,
  allowZero: true,
  minRecords: 0,
  minPositiveRecords: 200,
  maxRecords: 10_000_000,
  allowZeroRecords: true,
};

let db: DbClient | null = null;
let cachedSettings: RequestDetailStorageSettingsView | null = null;
let cachedSettingsLoadedAt = 0;
let lastSettingsWarningAt = 0;

function getDb(): DbClient {
  if (!db) db = createDbClient();
  return db;
}

function readNonNegativeIntegerEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return undefined;

  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function readNonNegativeGbEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return undefined;

  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.round(parsed * BYTES_PER_GB);
}

export function getRequestDetailStorageDefaults(): RequestDetailStorageSettings {
  const envMaxRecords = readNonNegativeIntegerEnv('DEBUG_DB_MAX_RECORDS');
  const maxRecords = envMaxRecords == null
    ? CODE_DEFAULT_REQUEST_DETAIL_STORAGE.maxRecords
    : envMaxRecords === 0
      ? 0
      : Math.min(
          REQUEST_DETAIL_STORAGE_LIMITS.maxRecords,
          Math.max(REQUEST_DETAIL_STORAGE_LIMITS.minPositiveRecords, envMaxRecords),
        );

  return {
    maxDetailBytes:
      readNonNegativeIntegerEnv('REQUEST_DETAIL_MAX_BYTES')
      ?? readNonNegativeGbEnv('REQUEST_DETAIL_MAX_GB')
      ?? CODE_DEFAULT_REQUEST_DETAIL_STORAGE.maxDetailBytes,
    maxRecords,
  };
}

function assertMaxRecordsInRange(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error('maxRecords must be a finite number');
  }

  const normalized = Math.trunc(value);
  if (normalized === 0) return 0;

  if (
    normalized < REQUEST_DETAIL_STORAGE_LIMITS.minPositiveRecords
    || normalized > REQUEST_DETAIL_STORAGE_LIMITS.maxRecords
  ) {
    throw new Error(
      `maxRecords must be 0 (unlimited) or between ${REQUEST_DETAIL_STORAGE_LIMITS.minPositiveRecords} and ${REQUEST_DETAIL_STORAGE_LIMITS.maxRecords}`,
    );
  }

  return normalized;
}

function assertMaxDetailBytesInRange(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error('maxDetailBytes must be a finite number');
  }

  const normalized = Math.trunc(value);
  if (normalized === 0) return 0;

  if (
    normalized < REQUEST_DETAIL_STORAGE_LIMITS.minPositiveBytes
    || normalized > REQUEST_DETAIL_STORAGE_LIMITS.maxBytes
  ) {
    throw new Error(
      `maxDetailBytes must be 0 (unlimited) or between ${REQUEST_DETAIL_STORAGE_LIMITS.minPositiveBytes} and ${REQUEST_DETAIL_STORAGE_LIMITS.maxBytes} bytes`,
    );
  }

  return normalized;
}

export function normalizeRequestDetailStorageSettings(
  input: RequestDetailStorageSettingsInput,
  defaults = getRequestDetailStorageDefaults(),
): RequestDetailStorageSettings {
  return {
    maxDetailBytes: assertMaxDetailBytesInRange(
      input.maxDetailBytes ?? defaults.maxDetailBytes,
    ),
    maxRecords: assertMaxRecordsInRange(
      input.maxRecords ?? defaults.maxRecords,
    ),
  };
}

function buildSettingsView(
  input: RequestDetailStorageSettingsInput,
  updatedAt: number | null,
  defaults = getRequestDetailStorageDefaults(),
): RequestDetailStorageSettingsView {
  return {
    ...normalizeRequestDetailStorageSettings(input, defaults),
    defaults,
    limits: REQUEST_DETAIL_STORAGE_LIMITS,
    updatedAt,
  };
}

function parseStoredSettings(valueJson: string): RequestDetailStorageSettingsInput {
  if (!valueJson.trim()) return {};

  const parsed = JSON.parse(valueJson) as Record<string, unknown>;
  return {
    maxDetailBytes:
      typeof parsed.maxDetailBytes === 'number'
        ? parsed.maxDetailBytes
        : undefined,
    maxRecords:
      typeof parsed.maxRecords === 'number'
        ? parsed.maxRecords
        : undefined,
  };
}

function warnSettingsFallback(error: unknown): void {
  const now = Date.now();
  if (now - lastSettingsWarningAt < SETTINGS_WARNING_INTERVAL_MS) return;
  lastSettingsWarningAt = now;
  console.warn(
    '[REQUEST_DETAIL_STORAGE_SETTINGS_FALLBACK]',
    error instanceof Error ? error.message : String(error),
  );
}

export function clearRequestDetailStorageSettingsCache(): void {
  cachedSettings = null;
  cachedSettingsLoadedAt = 0;
}

export function getCachedMaxDebugRecords(): number {
  return cachedSettings?.maxRecords ?? getRequestDetailStorageDefaults().maxRecords;
}

export async function getRequestDetailStorageSettings(): Promise<RequestDetailStorageSettingsView> {
  const now = Date.now();
  if (cachedSettings && now - cachedSettingsLoadedAt < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings;
  }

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
    cachedSettingsLoadedAt = now;
    return view;
  } catch (error) {
    warnSettingsFallback(error);
    if (cachedSettings) return cachedSettings;
    return buildSettingsView({}, null);
  }
}

export async function updateRequestDetailStorageSettings(
  input: RequestDetailStorageSettingsInput,
): Promise<RequestDetailStorageSettingsView> {
  const defaults = getRequestDetailStorageDefaults();
  const current = await getRequestDetailStorageSettings();
  const merged: RequestDetailStorageSettingsInput = {
    maxDetailBytes: input.maxDetailBytes === undefined ? current.maxDetailBytes : input.maxDetailBytes,
    maxRecords: input.maxRecords === undefined ? current.maxRecords : input.maxRecords,
  };
  const settings = normalizeRequestDetailStorageSettings(merged, defaults);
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
