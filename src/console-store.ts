import {
  buildPendingRequestCostSnapshot,
  buildRequestCostSnapshot,
  ensurePricingLoaded,
  evaluateRowCost,
  getModelPricing,
  normalizeCostViewMode,
  resolveEffectivePricingPolicy,
  type ActualCostSource,
  type CostBreakdown,
  type CostViewMode,
  type EffectivePricingPolicy,
  type ModelPricing,
  type PricingBillingMode,
  type RequestCostSnapshot,
} from './pricing';
import { ensureProviderConfigsLoaded, getProviderConfig, getProviderEndpoints } from './config';
import { resolveBuiltinProviderForConfig } from './builtin-providers';
import { detectRequestKindForProvider } from './providers';
import type { DetectedRequestKind } from './providers';
import { createDbClient } from './db/client';
import { getDatabaseUrl, getDbDriver } from './db/config';
import { isTrustedTestDatabaseUrl } from './db/test-database';

import { consoleRequests, consoleApiKeys } from './db/schema';
import { eq, desc, asc, and, or, sql, count, gte, lte, isNotNull, isNull, like, notInArray, inArray, type SQL } from 'drizzle-orm';
import { elapsedPerfMs, getMaxPerfPhase, nowPerfMs, shouldLogBackgroundPerf } from './perf-detail';
import { recordBackgroundPerfSample } from './perf-monitor';
import { getModelOverrideKey, listModelMetadataOverrides, type ModelMetadataOverride } from './model-metadata-overrides';
import { usdCostToChargeMicrousd } from './api-key-quota';
import { getCachedMaxDebugRecords, getRequestDetailStorageSettings, type RequestDetailStorageUsage } from './gateway-request-detail-storage';

export type UpstreamTypeForConsole = 'anthropic' | 'openai';

export interface PayloadSummaryForConsole {
  model: string;
  stream: boolean;
  metadata_user_id: string;
  system_len: number;
  system_head: string;
  first_user_len: number;
  first_user_head: string;
  messages_count: number;
  message_roles?: string[];
}

export interface ForwardHeadersSummary {
  authorization: string;
  user_agent: string;
  x_app: string;
  anthropic_beta: string;
  anthropic_version: string;
  anthropic_dangerous_direct_browser_access: string;
  x_stainless_arch: string;
  x_stainless_lang: string;
  x_stainless_package_version: string;
}

export interface ResponseUsageForConsole {
  model: string;
  stop_reason: string;
  input_tokens: number;
  uncached_input_tokens?: number;
  output_tokens: number;
  total_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  ephemeral_5m_input_tokens: number;
  ephemeral_1h_input_tokens: number;
  cost?: number;
  cost_breakdown?: CostBreakdown;
  cost_pricing?: ModelPricing;
  /** 实际用于取价的模型 ID（上游返回的模型名对不上价目表时会回退到请求模型）。 */
  cost_pricing_model?: string;
  cost_billing_mode?: PricingBillingMode;
  cost_configured_mode?: PricingBillingMode;
  cost_actual_source?: ActualCostSource;
  cost_list?: number;
  cost_actual?: number;
  cost_discount_multiplier?: number | null;
  upstream_cost?: number;
  upstream_market_cost?: number;
  estimated?: boolean;
}

export interface ResponseTimingSnapshotForConsole {
  response_body_bytes: number;
  first_chunk_at: number | null;
  first_token_at: number | null;
  completed_at: number | null;
  has_streaming_content: boolean;
}

export interface ResponseTimingForConsole extends ResponseTimingSnapshotForConsole {
  first_chunk_latency_ms: number | null;
  first_token_latency_ms: number | null;
  duration_ms: number | null;
  generation_duration_ms: number | null;
}

export interface ConsoleRequestSnapshotInput {
  request_id: string;
  created_at: number;
  route_prefix: string;
  upstream_type?: UpstreamTypeForConsole;
  method: string;
  path: string;
  target_url: string;
  request_model: string;
  api_key_id?: string | null;
  api_key_name?: string | null;
  original_payload: string | null;
  original_payload_truncated: boolean;
  original_summary: PayloadSummaryForConsole | null;
  forwarded_payload: string | null;
  forwarded_payload_truncated: boolean;
  forwarded_summary: PayloadSummaryForConsole | null;
  original_headers: Record<string, string> | null;
  forward_headers: ForwardHeadersSummary | null;
  failover_from: string | null;
  failover_chain: string[];
  original_route_prefix: string | null;
  original_request_model: string | null;
  failover_reason: string | null;
  retry_attempt?: number;
  source_request_type?: string;
}

export interface ConsoleResponseSnapshotInput {
  request_id: string;
  response_status: number;
  response_status_text: string;
  response_headers?: Record<string, string> | null;
  response_payload: string | null;
  response_payload_truncated: boolean;
  response_payload_truncation_reason?: string | null;
  response_usage: ResponseUsageForConsole;
  response_timing?: Partial<ResponseTimingSnapshotForConsole> | null;
}

interface ConsoleRequestRow {
  request_id: string;
  created_at: number | string;
  route_prefix: string;
  upstream_type: string;
  method: string;
  path: string;
  target_url: string;
  request_model: string;
  api_key_id: string | null;
  api_key_name: string | null;
  original_payload: string | null;
  original_payload_truncated: number | string;
  original_summary_json: string | null;
  forwarded_payload: string | null;
  forwarded_payload_truncated: number | string;
  forwarded_summary_json: string | null;
  original_headers_json: string | null;
  forward_headers_json: string | null;
  response_headers_json: string | null;
  response_status: number | string | null;
  response_status_text: string | null;
  response_payload: string | null;
  response_payload_truncated: number | string;
  response_payload_truncation_reason: string | null;
  response_body_bytes: number | string;
  first_chunk_at: number | string | null;
  first_token_at: number | string | null;
  completed_at: number | string | null;
  has_streaming_content: number | string;
  response_model: string | null;
  stop_reason: string | null;
  input_tokens: number | string;
  output_tokens: number | string;
  total_tokens: number | string;
  cache_creation_input_tokens: number | string;
  cache_read_input_tokens: number | string;
  cached_input_tokens: number | string;
  reasoning_output_tokens: number | string;
  ephemeral_5m_input_tokens: number | string;
  ephemeral_1h_input_tokens: number | string;
  token_usage_estimated: number | string;
  cost_pricing_json: string | null;
  cost_snapshot_json: string | null;
  cost_usd: number | null;
  list_cost_usd: number | null;
  actual_cost_usd: number | null;
  failover_from: string | null;
  failover_chain_json: string | null;
  original_route_prefix: string | null;
  original_request_model: string | null;
  failover_reason: string | null;
  retry_attempt: number | string;
}

export interface StoredConsoleRequest {
  request_id: string;
  created_at: number;
  route_prefix: string;
  upstream_type: UpstreamTypeForConsole;
  method: string;
  path: string;
  target_url: string;
  request_model: string;
  original_payload: string | null;
  original_payload_truncated: boolean;
  original_summary: PayloadSummaryForConsole | null;
  forwarded_payload: string | null;
  forwarded_payload_truncated: boolean;
  forwarded_summary: PayloadSummaryForConsole | null;
  original_headers: Record<string, string> | null;
  forward_headers: ForwardHeadersSummary | null;
  response_headers: Record<string, string> | null;
  response_status: number | null;
  response_status_text: string;
  response_payload: string | null;
  response_payload_truncated: boolean;
  response_payload_truncation_reason: string | null;
  response_timing: ResponseTimingForConsole;
  response_usage: ResponseUsageForConsole;
  failover_from: string | null;
  failover_chain: string[];
  original_route_prefix: string | null;
  original_request_model: string | null;
  failover_reason: string | null;
  retry_attempt: number;
}

export interface ConsoleRequestDetailResult {
  record: StoredConsoleRequest;
  previous: StoredConsoleRequest | null;
  analysis: CacheAnalysisResult;
  source_request_type: DetectedRequestKind;
  client_label: string;
  api_key_id: string | null;
  api_key_name: string | null;
}

export interface CacheAnalysisResult {
  cache_state: 'hit' | 'create' | 'miss';
  summary: string;
}

export interface ConsoleRequestListItem {
  request_id: string;
  created_at: number;
  route_prefix: string;
  upstream_type: UpstreamTypeForConsole;
  source_request_type: DetectedRequestKind;
  client_label: string;
  api_key_id: string | null;
  api_key_name: string | null;
  path: string;
  target_url: string;
  request_model: string;
  response_status: number | null;
  response_status_text: string;
  response_payload_truncated: boolean;
  response_payload_truncation_reason: string | null;
  response_timing: ResponseTimingForConsole;
  response_usage: ResponseUsageForConsole;
  forwarded_summary: PayloadSummaryForConsole | null;
  analysis: CacheAnalysisResult;
  failover_from: string | null;
  failover_chain: string[];
  original_route_prefix: string | null;
  original_request_model: string | null;
  failover_reason: string | null;
  retry_attempt: number;
}

type ConsoleRequestListRow = Pick<ConsoleRequestRow,
  'request_id'
  | 'created_at'
  | 'route_prefix'
  | 'upstream_type'
  | 'path'
  | 'target_url'
  | 'request_model'
  | 'api_key_id'
  | 'api_key_name'
  | 'forwarded_summary_json'
  | 'response_status'
  | 'response_status_text'
  | 'response_payload_truncated'
  | 'response_payload_truncation_reason'
  | 'response_body_bytes'
  | 'first_chunk_at'
  | 'first_token_at'
  | 'completed_at'
  | 'has_streaming_content'
  | 'response_model'
  | 'stop_reason'
  | 'input_tokens'
  | 'output_tokens'
  | 'total_tokens'
  | 'cache_creation_input_tokens'
  | 'cache_read_input_tokens'
  | 'cached_input_tokens'
  | 'reasoning_output_tokens'
  | 'ephemeral_5m_input_tokens'
  | 'ephemeral_1h_input_tokens'
  | 'token_usage_estimated'
  | 'cost_pricing_json'
  | 'cost_snapshot_json'
  | 'cost_usd'
  | 'list_cost_usd'
  | 'actual_cost_usd'
  | 'failover_from'
  | 'failover_chain_json'
  | 'original_route_prefix'
  | 'original_request_model'
  | 'failover_reason'
  | 'retry_attempt'
>;

export interface ConsoleOverview {
  total: number;
  cache_hits: number;
  cache_creates: number;
  cache_misses: number;
  errors: number;
  failovers: number;
  hit_rate: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_creation_tokens: number;
  total_cache_read_tokens: number;
  total_cached_input_tokens: number;
  total_reasoning_output_tokens: number;
  total_tokens: number;
  total_cost: number;
  total_list_cost?: number;
  total_actual_cost?: number;
  cost_mode?: CostViewMode;
  total_cost_savings?: number;
  total_input_cost: number;
  total_output_cost: number;
  total_cache_read_cost: number;
  total_cache_write_cost: number;
  estimated_savings?: number;
  avg_first_chunk_ms: number | null;
  avg_first_token_ms: number | null;
  avg_duration_ms: number | null;
  avg_generation_ms: number | null;
  storage_backend: 'postgresql';
  retention_max_records: number;
}

export interface ConsoleStatsBucket {
  key: string;
  label: string;
  requests: number;
  errors: number;
  cache_hits: number;
  cache_creates: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_creation_tokens: number;
  total_cache_read_tokens: number;
  total_cached_input_tokens: number;
  total_reasoning_output_tokens: number;
  total_tokens: number;
  total_cost: number;
  total_list_cost?: number;
  total_actual_cost?: number;
  cost_mode?: CostViewMode;
  total_cost_savings?: number;
  avg_first_chunk_ms: number | null;
  avg_first_token_ms: number | null;
  avg_duration_ms: number | null;
  last_seen_at: number;
}

export interface ConsoleUsageFilterOptions {
  routes: Array<{ value: string; label: string }>;
  models: Array<{ value: string; label: string }>;
  clients: Array<{ value: string; label: string }>;
}

export interface ConsoleGatewayStats {
  routes: ConsoleStatsBucket[];
  models: ConsoleStatsBucket[];
  clients: ConsoleStatsBucket[];
}

export interface ConsoleUsageTimeSeriesPoint {
  bucket_start: number;
  bucket_label: string;
  requests: number;
  total_tokens: number;
  total_cost: number;
  cost_savings?: number;
  cache_hits?: number;
  errors: number;
}

export interface ConsoleUsageStatsPayload {
  overview: ConsoleOverview;
  stats: ConsoleGatewayStats;
  filters: ConsoleUsageFilterOptions;
  timeseries: ConsoleUsageTimeSeriesPoint[];
}

/** Effective max retained request records (DB-backed via gateway_settings, env DEBUG_DB_MAX_RECORDS fallback). */
export function getMaxDebugRecords(): number {
  return getCachedMaxDebugRecords();
}

const db = createDbClient();
const consoleStoreReady = Promise.resolve();

function assertConsoleClearAllowed(): void {
  if (process.env.ALLOW_CONSOLE_DB_CLEAR === '1') return;

  // SQLite is an embedded, single-file local database — there is no remote host
  // to accidentally wipe, so console clears are always permitted.
  if (getDbDriver() === 'sqlite') return;

  const databaseUrl = getDatabaseUrl();
  const parsed = new URL(databaseUrl);
  const host = parsed.hostname.toLowerCase();
  const database = parsed.pathname.replace(/^\/+/, '').toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isTestDatabase = database.includes('test');
  const isTrustedTestDatabase = isTrustedTestDatabaseUrl(databaseUrl);

  if (!isLocalHost && !isTestDatabase && !isTrustedTestDatabase) {
    throw new Error(`Refusing to clear console tables on non-test database ${host}/${database}. Set ALLOW_CONSOLE_DB_CLEAR=1 to override.`);
  }
}

interface ConsoleQueryFilters {
  route?: string;
  model?: string;
  client?: string; // DetectedRequestKind 或 API key 名称
  api_key_name?: string;         // 用于 logs 按 API Key 名称筛选
  created_after?: number;
  created_before?: number;
  search?: string;
  status?: "success" | "error";
  cache_state?: "hit" | "create" | "miss" | "bypass" | "error";
  cost_mode?: CostViewMode;
}

type UsageAccumulator = {
  requests: number;
  errors: number;
  cache_hits: number;
  cache_creates: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_creation_tokens: number;
  total_cache_read_tokens: number;
  total_cached_input_tokens: number;
  total_reasoning_output_tokens: number;
  total_tokens: number;
  total_cost: number;
  total_list_cost: number;
  total_actual_cost: number;
  total_cost_savings: number;
  total_input_cost: number;
  total_output_cost: number;
  total_cache_read_cost: number;
  total_cache_write_cost: number;
  first_chunk_latency_total: number;
  first_chunk_latency_count: number;
  first_token_latency_total: number;
  first_token_latency_count: number;
  duration_total: number;
  duration_count: number;
  generation_total: number;
  generation_count: number;
  last_seen_at: number;
};

type ConsoleUsageRow = {
  request_id: string;
  created_at: number;
  route_prefix: string;
  request_model: string;
  response_model: string | null;
  original_payload: string | null;
  original_headers_json: string | null;
  upstream_type: UpstreamTypeForConsole;
  response_status: number | null;
  api_key_name: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  ephemeral_5m_input_tokens: number;
  ephemeral_1h_input_tokens: number;
  first_chunk_at: number | null;
  first_token_at: number | null;
  completed_at: number | null;
  cost_pricing_json: string | null;
  cost_snapshot_json: string | null;
  cost_usd: number | null;
  list_cost_usd: number | null;
  actual_cost_usd: number | null;
  failover_from: string | null;
};

const CLIENT_LABELS: Record<DetectedRequestKind, string> = {
  generic: 'Generic',
  unknown: '未知',
};

function getModelBucketExpression() {
  return sql<string>`coalesce(nullif(${consoleRequests.responseModel}, ''), ${consoleRequests.requestModel})`;
}

function getEffectiveModel(row: Pick<ConsoleUsageRow, 'response_model' | 'request_model'>): string {
  return row.response_model && row.response_model.length > 0
    ? row.response_model
    : row.request_model;
}

/**
 * 价目表是 pricing 模块的进程内缓存，只有显式加载过才有内容。日志、用量这些**读**路径
 * 也要取价（行上没有 cost_pricing_json 快照时按当前价现算），漏了这一步的话，冷启动后
 * 一直到有人打开「模型」页之前，所有价格都查不到，成本一律显示 0。
 */
async function ensurePricingLoadedSafely(context: Record<string, unknown> = {}): Promise<void> {
  try {
    await ensurePricingLoaded();
  } catch (error) {
    console.warn('[CONSOLE_PRICING_LOAD_ERR]', { ...context, error });
  }
}

export interface ResolvedPricing {
  pricing: ModelPricing;
  /** 命中价格的那个模型 ID，用于在日志里说明这条请求按谁的价计费。 */
  model: string;
}

/**
 * 取价用的候选模型 ID：上游返回的模型名优先，其次是客户端请求的模型名。
 *
 * 有些中转上游会在响应里返回自己的代号而不是真实模型（实测 cliproxyapi 会返回
 * `openclaw` / `code`），只按响应模型取价就会一个都对不上，整条请求按 0 计费 ——
 * 缓存 token 占大头的会话看起来就像"没计缓存"。回退到请求模型才能拿到价格。
 */
export function getPricingModelCandidates(...models: Array<string | null | undefined>): string[] {
  const candidates: string[] = [];
  for (const model of models) {
    const normalized = model?.trim();
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  }
  return candidates;
}

/**
 * 按候选模型依次取价。手动覆盖价先于价目表整体优先，避免"响应模型恰好在价目表里、
 * 请求模型上配的自定义价反而被忽略"。
 */
export function getEffectivePricing(
  routePrefix: string,
  models: string[],
  overrides?: Map<string, ModelMetadataOverride>,
): ResolvedPricing | null {
  for (const model of models) {
    const pricing = overrides?.get(getModelOverrideKey(routePrefix, model))?.pricing;
    if (pricing) return { pricing, model };
  }
  for (const model of models) {
    const pricing = getModelPricing(model);
    if (pricing) return { pricing, model };
  }
  return null;
}

// Cost is computed from the price effective when the request ran. Prefer the snapshot
// persisted on the row (cost_pricing_json); fall back to current pricing for legacy rows
// recorded before the snapshot column existed.
function resolveRowPricing(
  costPricingJson: string | null | undefined,
  routePrefix: string,
  models: string[],
  overrides?: Map<string, ModelMetadataOverride>,
): ResolvedPricing | null {
  const resolved = getEffectivePricing(routePrefix, models, overrides);
  const snapshot = parseJson<ModelPricing>(costPricingJson ?? null);
  if (snapshot && typeof snapshot.input === 'number' && typeof snapshot.output === 'number') {
    // 价格用落库的快照（写入时生效的价，不受后来改价影响）；模型 ID 只是给页面标注
    // "这条按谁的价算"，快照没存模型名，按同一套候选顺序推一个出来即可。
    return { pricing: snapshot, model: resolved?.model ?? models[0] ?? '' };
  }
  return resolved;
}

function getClientLabel(kind: string): string {
  return CLIENT_LABELS[kind as DetectedRequestKind] ?? kind;
}

function resolveChannelPricingPolicy(
  routePrefix: string,
  model: string | undefined,
  overrides?: Map<string, ModelMetadataOverride>,
): EffectivePricingPolicy {
  const channel = getProviderConfig(routePrefix);
  const builtin = channel
    ? resolveBuiltinProviderForConfig({
        ...channel,
        endpoints: getProviderEndpoints(channel),
      })
    : null;
  const override = model ? overrides?.get(getModelOverrideKey(routePrefix, model)) : undefined;
  return resolveEffectivePricingPolicy(
    channel?.pricingConfig,
    override,
    { preferUpstreamCost: Boolean(builtin?.capabilities.upstreamCostReporting) },
  );
}

// Cost is read purely from the persisted DB values (cost_snapshot_json + cost_usd /
// list_cost_usd / actual_cost_usd) whenever a row is finalized, so editing model prices,
// discount multipliers, or billing modes later NEVER changes historical requests.
// Legacy rows recorded before finalization fall back to live pricing reconstruction until
// `backfillMissingRequestCosts()` freezes them.
interface PersistedRowCosts {
  cost_usd?: number | null;
  list_cost_usd?: number | null;
  actual_cost_usd?: number | null;
}

function parseFinalizedSnapshot(costSnapshotJson: string | null | undefined): RequestCostSnapshot | null {
  const snapshot = parseJson<RequestCostSnapshot>(costSnapshotJson ?? null);
  if (
    !snapshot ||
    snapshot.finalized === false ||
    typeof snapshot.list_cost !== 'number' ||
    typeof snapshot.actual_cost !== 'number' ||
    (snapshot.billing_mode !== 'list' && snapshot.billing_mode !== 'actual')
  ) {
    return null;
  }
  return snapshot;
}

function evaluateStoredRowCost(
  usage: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    cached_input_tokens?: number;
    ephemeral_5m_input_tokens?: number;
    ephemeral_1h_input_tokens?: number;
  },
  upstreamType: UpstreamTypeForConsole,
  costSnapshotJson: string | null | undefined,
  costPricingJson: string | null | undefined,
  routePrefix: string,
  models: string[],
  overrides: Map<string, ModelMetadataOverride> | undefined,
  costMode: CostViewMode,
  persistedCosts?: PersistedRowCosts,
): ReturnType<typeof evaluateRowCost> & { model: string } {
  const finalizedSnapshot = parseFinalizedSnapshot(costSnapshotJson);
  const persistedCost = normalizeNullableNumber(persistedCosts?.cost_usd);
  const persistedListCost = normalizeNullableNumber(persistedCosts?.list_cost_usd);
  const persistedActualCost = normalizeNullableNumber(persistedCosts?.actual_cost_usd);

  if (finalizedSnapshot) {
    // Authoritative numeric DB columns win when populated; never consult live pricing or channel config.
    const authoritativeSnapshot: RequestCostSnapshot = {
      ...finalizedSnapshot,
      list_cost: persistedListCost ?? finalizedSnapshot.list_cost,
      actual_cost: persistedActualCost ?? finalizedSnapshot.actual_cost,
    };
    const neutralPolicy: EffectivePricingPolicy = {
      billingMode: authoritativeSnapshot.billing_mode,
      discountMultiplier: authoritativeSnapshot.discount_multiplier ?? 1,
      preferUpstreamCost: false,
      actualPricingOverride: null,
    };
    const evaluated = evaluateRowCost(
      usage,
      upstreamType,
      costMode,
      authoritativeSnapshot,
      null,
      neutralPolicy,
    );
    return {
      ...evaluated,
      model: authoritativeSnapshot.pricing_model ?? models[0] ?? '',
    };
  }

  if (persistedCost != null) {
    // Numeric DB columns are populated even if snapshot JSON is absent/pending — stay pure-DB.
    const legacyListPricing = parseJson<ModelPricing>(costPricingJson ?? null);
    const listCost = persistedListCost ?? persistedCost;
    const actualCost = persistedActualCost ?? persistedCost;
    const synthesized: RequestCostSnapshot = {
      finalized: true,
      billing_mode: 'list',
      list_pricing: legacyListPricing,
      actual_pricing: legacyListPricing,
      discount_multiplier: 1,
      list_cost: listCost,
      actual_cost: actualCost,
      actual_source: 'list_fallback',
    };
    const neutralPolicy: EffectivePricingPolicy = {
      billingMode: 'list',
      discountMultiplier: 1,
      preferUpstreamCost: false,
      actualPricingOverride: null,
    };
    const evaluated = evaluateRowCost(
      usage,
      upstreamType,
      costMode,
      synthesized,
      null,
      neutralPolicy,
    );
    return {
      ...evaluated,
      model: models[0] ?? '',
    };
  }

  // Unbackfilled legacy row: reconstruct dynamically from legacy cost_pricing_json or current catalog.
  const resolved = resolveRowPricing(costPricingJson, routePrefix, models, overrides);
  const model = resolved?.model ?? models[0] ?? '';
  const policy = resolveChannelPricingPolicy(routePrefix, model || undefined, overrides);
  const evaluated = evaluateRowCost(
    usage,
    upstreamType,
    costMode,
    null,
    resolved?.pricing ?? null,
    policy,
  );
  return { ...evaluated, model };
}

function createUsageAccumulator(): UsageAccumulator {
  return {
    requests: 0,
    errors: 0,
    cache_hits: 0,
    cache_creates: 0,
    total_input_tokens: 0,
    total_output_tokens: 0,
    total_cache_creation_tokens: 0,
    total_cache_read_tokens: 0,
    total_cached_input_tokens: 0,
    total_reasoning_output_tokens: 0,
    total_tokens: 0,
    total_cost: 0,
    total_list_cost: 0,
    total_actual_cost: 0,
    total_cost_savings: 0,
    total_input_cost: 0,
    total_output_cost: 0,
    total_cache_read_cost: 0,
    total_cache_write_cost: 0,
    first_chunk_latency_total: 0,
    first_chunk_latency_count: 0,
    first_token_latency_total: 0,
    first_token_latency_count: 0,
    duration_total: 0,
    duration_count: 0,
    generation_total: 0,
    generation_count: 0,
    last_seen_at: 0,
  };
}

function roundAverage(total: number, count: number): number | null {
  if (count <= 0) return null;
  return Math.round((total / count) * 10) / 10;
}

function addLatencySample(totalKey: keyof Pick<UsageAccumulator, 'first_chunk_latency_total' | 'first_token_latency_total' | 'duration_total' | 'generation_total'>, countKey: keyof Pick<UsageAccumulator, 'first_chunk_latency_count' | 'first_token_latency_count' | 'duration_count' | 'generation_count'>, value: number | null, accumulator: UsageAccumulator) {
  if (value == null || !Number.isFinite(value) || value < 0) return;
  accumulator[totalKey] += value;
  accumulator[countKey] += 1;
}

function detectClientKindFromRow(row: { source_request_type?: string | null; original_payload?: string | null; upstream_type: string; original_headers_json?: string | null }): DetectedRequestKind {
  // Use pre-computed source_request_type if available (new rows)
  if (row.source_request_type && row.source_request_type !== 'unknown') {
    return row.source_request_type as DetectedRequestKind;
  }
  // Fallback for legacy rows that don't have the column populated
  if (row.original_payload != null) {
    const originalHeaders = parseJson<Record<string, string>>(row.original_headers_json ?? null);
    return detectRequestKindForProvider(
      row.original_payload,
      row.upstream_type as UpstreamTypeForConsole,
      originalHeaders ? new Headers(originalHeaders) : undefined,
    );
  }
  return 'unknown';
}

function matchesUsageFilters(row: ConsoleUsageRow, clientBucketKey: string, filters?: ConsoleQueryFilters): boolean {
  if (filters?.client && clientBucketKey !== filters.client) return false;
  return true;
}

/** API key 名称优先，否则用 detectedKind */
function getClientBucketKey(row: ConsoleUsageRow): string {
  if (row.api_key_name && row.api_key_name.trim()) return row.api_key_name.trim();
  return detectClientKindFromRow(row);
}

function isUsageCacheHit(
  upstreamType: UpstreamTypeForConsole,
  usage: Pick<ConsoleUsageRow, 'cache_read_input_tokens' | 'cached_input_tokens'>,
): boolean {
  return upstreamType === 'openai'
    ? usage.cached_input_tokens > 0
    : usage.cache_read_input_tokens > 0;
}

function updateUsageAccumulator(
  accumulator: UsageAccumulator,
  row: ConsoleUsageRow,
  model: string,
  overrides?: Map<string, ModelMetadataOverride>,
  costMode: CostViewMode = 'configured',
) {
  accumulator.requests += 1;
  if (row.response_status != null && row.response_status >= 400) {
    accumulator.errors += 1;
  }
  if (isUsageCacheHit(row.upstream_type, row)) {
    accumulator.cache_hits += 1;
  }
  if (row.upstream_type === 'anthropic' && row.cache_creation_input_tokens > 0) {
    accumulator.cache_creates += 1;
  }

  accumulator.total_input_tokens += row.input_tokens;
  accumulator.total_output_tokens += row.output_tokens;
  accumulator.total_cache_creation_tokens += row.cache_creation_input_tokens;
  accumulator.total_cache_read_tokens += row.cache_read_input_tokens;
  accumulator.total_cached_input_tokens += row.cached_input_tokens;
  accumulator.total_reasoning_output_tokens += row.reasoning_output_tokens;
  accumulator.total_tokens += row.total_tokens;
  accumulator.last_seen_at = Math.max(accumulator.last_seen_at, row.created_at);

  if (model) {
    const evaluated = evaluateStoredRowCost(
      {
        input_tokens: row.input_tokens,
        output_tokens: row.output_tokens,
        cache_creation_input_tokens: row.cache_creation_input_tokens,
        cache_read_input_tokens: row.cache_read_input_tokens,
        cached_input_tokens: row.cached_input_tokens,
        ephemeral_5m_input_tokens: row.ephemeral_5m_input_tokens,
        ephemeral_1h_input_tokens: row.ephemeral_1h_input_tokens,
      },
      row.upstream_type,
      row.cost_snapshot_json,
      row.cost_pricing_json,
      row.route_prefix,
      getPricingModelCandidates(row.response_model, row.request_model),
      overrides,
      costMode,
      row,
    );
    const cost = evaluated.breakdown;

    accumulator.total_cost += evaluated.cost;
    accumulator.total_list_cost += evaluated.list_cost;
    accumulator.total_actual_cost += evaluated.actual_cost;
    accumulator.total_input_cost += cost.input_cost;
    accumulator.total_output_cost += cost.output_cost;
    accumulator.total_cache_read_cost += cost.cache_read_cost;
    accumulator.total_cache_write_cost += cost.cache_write_cost;

    if (evaluated.pricing && evaluated.pricing.input != null) {
      const readTokens = (row.cache_read_input_tokens || 0) + (row.cached_input_tokens || 0);
      const cacheReadRate = evaluated.pricing.cache_read ?? 0;
      if (readTokens > 0 && evaluated.pricing.input > cacheReadRate) {
        const savings = (readTokens / 1_000_000) * (evaluated.pricing.input - cacheReadRate);
        accumulator.total_cost_savings += savings;
      }
    }
  }

  const firstChunkLatency = row.first_chunk_at == null ? null : row.first_chunk_at - row.created_at;
  const firstTokenLatency = row.first_token_at == null ? null : row.first_token_at - row.created_at;
  const duration = row.completed_at == null ? null : row.completed_at - row.created_at;
  const generation = row.completed_at == null || row.first_token_at == null
    ? null
    : row.completed_at - row.first_token_at;

  addLatencySample('first_chunk_latency_total', 'first_chunk_latency_count', firstChunkLatency, accumulator);
  addLatencySample('first_token_latency_total', 'first_token_latency_count', firstTokenLatency, accumulator);
  addLatencySample('duration_total', 'duration_count', duration, accumulator);
  addLatencySample('generation_total', 'generation_count', generation, accumulator);
}

function usageAccumulatorToOverview(accumulator: UsageAccumulator): ConsoleOverview {
  return {
    total: accumulator.requests,
    cache_hits: accumulator.cache_hits,
    cache_creates: accumulator.cache_creates,
    cache_misses: Math.max(0, accumulator.requests - accumulator.cache_hits - accumulator.cache_creates),
    errors: accumulator.errors,
    failovers: 0,
    hit_rate: accumulator.requests > 0 ? Number(((accumulator.cache_hits / accumulator.requests) * 100).toFixed(1)) : 0,
    total_input_tokens: accumulator.total_input_tokens,
    total_output_tokens: accumulator.total_output_tokens,
    total_cache_creation_tokens: accumulator.total_cache_creation_tokens,
    total_cache_read_tokens: accumulator.total_cache_read_tokens,
    total_cached_input_tokens: accumulator.total_cached_input_tokens,
    total_reasoning_output_tokens: accumulator.total_reasoning_output_tokens,
    total_tokens: accumulator.total_tokens,
    total_cost: accumulator.total_cost,
    total_list_cost: accumulator.total_list_cost,
    total_actual_cost: accumulator.total_actual_cost,
    total_cost_savings: accumulator.total_cost_savings,
    estimated_savings: accumulator.total_cost_savings,
    total_input_cost: accumulator.total_input_cost,
    total_output_cost: accumulator.total_output_cost,
    total_cache_read_cost: accumulator.total_cache_read_cost,
    total_cache_write_cost: accumulator.total_cache_write_cost,
    avg_first_chunk_ms: roundAverage(accumulator.first_chunk_latency_total, accumulator.first_chunk_latency_count),
    avg_first_token_ms: roundAverage(accumulator.first_token_latency_total, accumulator.first_token_latency_count),
    avg_duration_ms: roundAverage(accumulator.duration_total, accumulator.duration_count),
    avg_generation_ms: roundAverage(accumulator.generation_total, accumulator.generation_count),
    storage_backend: 'postgresql',
    retention_max_records: getMaxDebugRecords(),
  };
}

function usageAccumulatorToBucket(key: string, label: string, accumulator: UsageAccumulator): ConsoleStatsBucket {
  return {
    key,
    label,
    requests: accumulator.requests,
    errors: accumulator.errors,
    cache_hits: accumulator.cache_hits,
    cache_creates: accumulator.cache_creates,
    total_input_tokens: accumulator.total_input_tokens,
    total_output_tokens: accumulator.total_output_tokens,
    total_cache_creation_tokens: accumulator.total_cache_creation_tokens,
    total_cache_read_tokens: accumulator.total_cache_read_tokens,
    total_cached_input_tokens: accumulator.total_cached_input_tokens,
    total_reasoning_output_tokens: accumulator.total_reasoning_output_tokens,
    total_tokens: accumulator.total_tokens,
    total_cost: accumulator.total_cost,
    total_list_cost: accumulator.total_list_cost,
    total_actual_cost: accumulator.total_actual_cost,
    total_cost_savings: accumulator.total_cost_savings,
    avg_first_chunk_ms: roundAverage(accumulator.first_chunk_latency_total, accumulator.first_chunk_latency_count),
    avg_first_token_ms: roundAverage(accumulator.first_token_latency_total, accumulator.first_token_latency_count),
    avg_duration_ms: roundAverage(accumulator.duration_total, accumulator.duration_count),
    last_seen_at: accumulator.last_seen_at,
  };
}

function sortUsageBuckets(buckets: ConsoleStatsBucket[]): ConsoleStatsBucket[] {
  return buckets
    .sort((left, right) => {
      if (left.requests !== right.requests) {
        return right.requests - left.requests;
      }
      return right.last_seen_at - left.last_seen_at;
    })
    .slice(0, 20);
}

function getUsageTimeBucketSizeMs(filters?: ConsoleQueryFilters): number {
  const start = filters?.created_after;
  const end = filters?.created_before ?? Date.now();
  if (start == null) return 24 * 60 * 60 * 1000;

  const rangeMs = Math.max(end - start, 0);
  if (rangeMs <= 2 * 60 * 60 * 1000) return 5 * 60 * 1000;
  if (rangeMs <= 24 * 60 * 60 * 1000) return 60 * 60 * 1000;
  if (rangeMs <= 3 * 24 * 60 * 60 * 1000) return 6 * 60 * 60 * 1000;
  if (rangeMs <= 14 * 24 * 60 * 60 * 1000) return 24 * 60 * 60 * 1000;
  if (rangeMs <= 60 * 24 * 60 * 60 * 1000) return 24 * 60 * 60 * 1000;
  return 7 * 24 * 60 * 60 * 1000;
}

function floorToUsageBucket(timestamp: number, bucketSizeMs: number): number {
  return Math.floor(timestamp / bucketSizeMs) * bucketSizeMs;
}

function formatUsageBucketLabel(bucketStart: number, bucketSizeMs: number): string {
  const date = new Date(bucketStart);
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  const hour = `${date.getHours()}`.padStart(2, '0');
  const minute = `${date.getMinutes()}`.padStart(2, '0');

  if (bucketSizeMs < 24 * 60 * 60 * 1000) {
    return `${month}-${day} ${hour}:${minute}`;
  }

  return `${month}-${day}`;
}

async function listUsageRows(filters?: ConsoleQueryFilters): Promise<ConsoleUsageRow[]> {
  await consoleStoreReady;

  const rows = await db.select({
    request_id: consoleRequests.requestId,
    created_at: consoleRequests.createdAt,
    route_prefix: consoleRequests.routePrefix,
    request_model: consoleRequests.requestModel,
    response_model: consoleRequests.responseModel,
    source_request_type: consoleRequests.sourceRequestType,
    upstream_type: consoleRequests.upstreamType,
    api_key_name: consoleRequests.apiKeyName,
    response_status: consoleRequests.responseStatus,
    input_tokens: consoleRequests.inputTokens,
    output_tokens: consoleRequests.outputTokens,
    total_tokens: consoleRequests.totalTokens,
    cache_creation_input_tokens: consoleRequests.cacheCreationInputTokens,
    cache_read_input_tokens: consoleRequests.cacheReadInputTokens,
    cached_input_tokens: consoleRequests.cachedInputTokens,
    reasoning_output_tokens: consoleRequests.reasoningOutputTokens,
    ephemeral_5m_input_tokens: consoleRequests.ephemeral5mInputTokens,
    ephemeral_1h_input_tokens: consoleRequests.ephemeral1hInputTokens,
    first_chunk_at: consoleRequests.firstChunkAt,
    first_token_at: consoleRequests.firstTokenAt,
    completed_at: consoleRequests.completedAt,
    cost_pricing_json: consoleRequests.costPricingJson,
    cost_snapshot_json: consoleRequests.costSnapshotJson,
    cost_usd: consoleRequests.costUsd,
    list_cost_usd: consoleRequests.listCostUsd,
    actual_cost_usd: consoleRequests.actualCostUsd,
    failover_from: consoleRequests.failoverFrom,
  }).from(consoleRequests)
    .where(buildRequestWhere(filters));

  return rows.map((row) => ({
    request_id: String(row.request_id),
    created_at: normalizeNumber(row.created_at),
    route_prefix: String(row.route_prefix),
    request_model: String(row.request_model),
    response_model: row.response_model ? String(row.response_model) : null,
    source_request_type: row.source_request_type ?? 'unknown',
    original_payload: null,
    original_headers_json: null,
    api_key_name: row.api_key_name ?? null,
    upstream_type: row.upstream_type === 'openai' ? 'openai' : 'anthropic',
    response_status: normalizeNullableNumber(row.response_status),
    input_tokens: normalizeNumber(row.input_tokens),
    output_tokens: normalizeNumber(row.output_tokens),
    total_tokens: normalizeNumber(row.total_tokens),
    cache_creation_input_tokens: normalizeNumber(row.cache_creation_input_tokens),
    cache_read_input_tokens: normalizeNumber(row.cache_read_input_tokens),
    cached_input_tokens: normalizeNumber(row.cached_input_tokens),
    reasoning_output_tokens: normalizeNumber(row.reasoning_output_tokens),
    ephemeral_5m_input_tokens: normalizeNumber(row.ephemeral_5m_input_tokens),
    ephemeral_1h_input_tokens: normalizeNumber(row.ephemeral_1h_input_tokens),
    first_chunk_at: normalizeNullableNumber(row.first_chunk_at),
    first_token_at: normalizeNullableNumber(row.first_token_at),
    completed_at: normalizeNullableNumber(row.completed_at),
    cost_pricing_json: row.cost_pricing_json ?? null,
    cost_snapshot_json: row.cost_snapshot_json ?? null,
    cost_usd: normalizeNullableNumber(row.cost_usd),
    list_cost_usd: normalizeNullableNumber(row.list_cost_usd),
    actual_cost_usd: normalizeNullableNumber(row.actual_cost_usd),
    failover_from: row.failover_from ?? null,
  }));
}

async function buildUsageStats(filters?: ConsoleQueryFilters): Promise<ConsoleUsageStatsPayload> {
  const costMode = normalizeCostViewMode(filters?.cost_mode);
  const [rows, overrides] = await Promise.all([
    listUsageRows(filters),
    listModelMetadataOverrides(),
    ensureProviderConfigsLoaded(),
    ensurePricingLoadedSafely({ scope: 'usage_stats' }),
  ]);

  const overviewAccumulator = createUsageAccumulator();
  const routeMap = new Map<string, UsageAccumulator>();
  const modelMap = new Map<string, UsageAccumulator>();
  const clientMap = new Map<string, UsageAccumulator>();
  const routeOptions = new Map<string, string>();
  const modelOptions = new Map<string, string>();
  const clientOptions = new Set<string>();
  const bucketSizeMs = getUsageTimeBucketSizeMs(filters);
  const timeSeriesMap = new Map<number, { requests: number; total_tokens: number; total_cost: number; cost_savings: number; cache_hits: number; errors: number }>();

  if (filters?.created_after != null) {
    const startTime = filters.created_after;
    const endTime = Math.min(filters.created_before ?? Date.now(), Date.now());
    if (endTime > startTime) {
      const startBucket = floorToUsageBucket(startTime, bucketSizeMs);
      const endBucket = floorToUsageBucket(endTime, bucketSizeMs);
      const estimatedBuckets = Math.floor((endBucket - startBucket) / bucketSizeMs);
      if (estimatedBuckets >= 0 && estimatedBuckets <= 200) {
        for (let t = startBucket; t <= endBucket; t += bucketSizeMs) {
          timeSeriesMap.set(t, { requests: 0, total_tokens: 0, total_cost: 0, cost_savings: 0, cache_hits: 0, errors: 0 });
        }
      }
    }
  }

  let failovers = 0;

  for (const row of rows) {
    const clientBucketKey = getClientBucketKey(row);
    const model = getEffectiveModel(row);

    routeOptions.set(row.route_prefix, row.route_prefix);
    modelOptions.set(model, model);
    clientOptions.add(clientBucketKey);

    if (!matchesUsageFilters(row, clientBucketKey, filters)) {
      continue;
    }

    if (row.failover_from) {
      failovers += 1;
    }

    updateUsageAccumulator(overviewAccumulator, row, model, overrides, costMode);

    const routeAccumulator = routeMap.get(row.route_prefix) ?? createUsageAccumulator();
    updateUsageAccumulator(routeAccumulator, row, model, overrides, costMode);
    routeMap.set(row.route_prefix, routeAccumulator);

    const modelAccumulator = modelMap.get(model) ?? createUsageAccumulator();
    updateUsageAccumulator(modelAccumulator, row, model, overrides, costMode);
    modelMap.set(model, modelAccumulator);

    const clientAccumulator = clientMap.get(clientBucketKey) ?? createUsageAccumulator();
    updateUsageAccumulator(clientAccumulator, row, model, overrides, costMode);
    clientMap.set(clientBucketKey, clientAccumulator);

    const bucketStart = floorToUsageBucket(row.created_at, bucketSizeMs);
    const point = timeSeriesMap.get(bucketStart) ?? { requests: 0, total_tokens: 0, total_cost: 0, cost_savings: 0, cache_hits: 0, errors: 0 };
    point.requests += 1;
    point.total_tokens += row.total_tokens;
    if (row.response_status != null && row.response_status >= 400) {
      point.errors += 1;
    }
    if (isUsageCacheHit(row.upstream_type, row)) {
      point.cache_hits += 1;
    }
    if (model) {
      const evaluated = evaluateStoredRowCost(
        {
          input_tokens: row.input_tokens,
          output_tokens: row.output_tokens,
          cache_creation_input_tokens: row.cache_creation_input_tokens,
          cache_read_input_tokens: row.cache_read_input_tokens,
          cached_input_tokens: row.cached_input_tokens,
          ephemeral_5m_input_tokens: row.ephemeral_5m_input_tokens,
          ephemeral_1h_input_tokens: row.ephemeral_1h_input_tokens,
        },
        row.upstream_type,
        row.cost_snapshot_json,
        row.cost_pricing_json,
        row.route_prefix,
        getPricingModelCandidates(row.response_model, row.request_model),
        overrides,
        costMode,
        row,
      );
      point.total_cost += evaluated.cost;

      if (evaluated.pricing && evaluated.pricing.input != null) {
        const readTokens = (row.cache_read_input_tokens || 0) + (row.cached_input_tokens || 0);
        const cacheReadRate = evaluated.pricing.cache_read ?? 0;
        if (readTokens > 0 && evaluated.pricing.input > cacheReadRate) {
          const savings = (readTokens / 1_000_000) * (evaluated.pricing.input - cacheReadRate);
          point.cost_savings += savings;
        }
      }
    }
    timeSeriesMap.set(bucketStart, point);
  }

  const overview = usageAccumulatorToOverview(overviewAccumulator);
  overview.cost_mode = costMode;
  overview.failovers = failovers;

  return {
    overview,
    stats: {
      routes: sortUsageBuckets(Array.from(routeMap.entries()).map(([key, accumulator]) => usageAccumulatorToBucket(key, key, accumulator))),
      models: sortUsageBuckets(Array.from(modelMap.entries()).map(([key, accumulator]) => usageAccumulatorToBucket(key, key, accumulator))),
      clients: sortUsageBuckets(Array.from(clientMap.entries()).map(([key, accumulator]) => usageAccumulatorToBucket(key, getClientLabel(key), accumulator))),
    },
    filters: {
      routes: Array.from(routeOptions.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN')),
      models: Array.from(modelOptions.entries())
        .map(([value, label]) => ({ value, label }))
        .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN')),
      clients: Array.from(clientOptions)
        .sort((left, right) => getClientLabel(left).localeCompare(getClientLabel(right), 'zh-CN'))
        .map((value) => ({ value, label: getClientLabel(value) })),
    },
    timeseries: Array.from(timeSeriesMap.entries())
      .sort((left, right) => left[0] - right[0])
      .map(([bucket_start, point]) => ({
        bucket_start,
        bucket_label: formatUsageBucketLabel(bucket_start, bucketSizeMs),
        requests: point.requests,
        total_tokens: point.total_tokens,
        total_cost: point.total_cost,
        cost_savings: point.cost_savings,
        cache_hits: point.cache_hits,
        errors: point.errors,
      })),
  };
}

function buildRequestWhere(filters?: ConsoleQueryFilters, options?: { requireCompletedResponse?: boolean }): SQL | undefined {
  const conditions: (SQL | undefined)[] = [];

  if (options?.requireCompletedResponse) {
    conditions.push(isNotNull(consoleRequests.responseStatus));
  }
  if (filters?.route) {
    conditions.push(eq(consoleRequests.routePrefix, filters.route));
  }
  if (filters?.model) {
    conditions.push(sql`${getModelBucketExpression()} = ${filters.model}`);
  }
  if (filters?.created_after != null) {
    conditions.push(gte(consoleRequests.createdAt, filters.created_after));
  }
  if (filters?.created_before != null) {
    conditions.push(lte(consoleRequests.createdAt, filters.created_before));
  }

  // 状态筛选
  if (filters?.status === "success") {
    conditions.push(and(isNotNull(consoleRequests.responseStatus), sql`${consoleRequests.responseStatus} >= 200`, sql`${consoleRequests.responseStatus} < 400`));
  } else if (filters?.status === "error") {
    conditions.push(or(isNull(consoleRequests.responseStatus), sql`${consoleRequests.responseStatus} >= 400`));
  }

  // API Key 名称筛选
  if (filters?.api_key_name) {
    if (filters.api_key_name === '__anonymous__') {
      conditions.push(isNull(consoleRequests.apiKeyName));
    } else {
      conditions.push(eq(consoleRequests.apiKeyName, filters.api_key_name));
    }
  }

  // 搜索筛选
  if (filters?.search) {
    const searchPattern = `%${filters.search}%`;
    conditions.push(or(
      like(consoleRequests.requestId, searchPattern),
      like(consoleRequests.path, searchPattern),
      like(consoleRequests.routePrefix, searchPattern),
      like(consoleRequests.requestModel, searchPattern),
      like(consoleRequests.upstreamType, searchPattern),
    ));
  }

  // 缓存状态筛选
  // hit: 有缓存读取 (cacheReadInputTokens > 0 或 cachedInputTokens > 0)
  // create: 有缓存创建但无读取 (cacheCreationInputTokens > 0 且无缓存读取)
  // miss: 无缓存相关 token
  if (filters?.cache_state === "hit") {
    conditions.push(or(
      sql`${consoleRequests.cacheReadInputTokens} > 0`,
      sql`${consoleRequests.cachedInputTokens} > 0`
    ));
  } else if (filters?.cache_state === "create") {
    conditions.push(and(
      sql`${consoleRequests.cacheCreationInputTokens} > 0`,
      sql`${consoleRequests.cacheReadInputTokens} = 0`,
      sql`${consoleRequests.cachedInputTokens} = 0`
    ));
  } else if (filters?.cache_state === "miss") {
    conditions.push(and(
      sql`${consoleRequests.cacheCreationInputTokens} = 0`,
      sql`${consoleRequests.cacheReadInputTokens} = 0`,
      sql`${consoleRequests.cachedInputTokens} = 0`
    ));
  }

  const validConditions = conditions.filter((c): c is SQL => Boolean(c));
  return validConditions.length > 0 ? and(...validConditions) : undefined;
}

async function upsertRequest(data: {
  request_id: string;
  created_at: number;
  route_prefix: string;
  upstream_type: string;
  method: string;
  path: string;
  target_url: string;
  request_model: string;
  original_payload: string | null;
  original_payload_truncated: number;
  original_summary_json: string | null;
  forwarded_payload: string | null;
  forwarded_payload_truncated: number;
  forwarded_summary_json: string | null;
  original_headers_json: string | null;
  forward_headers_json: string | null;
  response_headers_json: string | null;
  failover_from: string | null;
  failover_chain_json: string | null;
  original_route_prefix: string | null;
  original_request_model: string | null;
  failover_reason: string | null;
}) {
  await consoleStoreReady;
  await db.insert(consoleRequests).values({
    requestId: data.request_id,
    createdAt: data.created_at,
    routePrefix: data.route_prefix,
    upstreamType: data.upstream_type,
    method: data.method,
    path: data.path,
    targetUrl: data.target_url,
    requestModel: data.request_model,
    originalPayload: data.original_payload,
    originalPayloadTruncated: data.original_payload_truncated,
    originalSummaryJson: data.original_summary_json,
    forwardedPayload: data.forwarded_payload,
    forwardedPayloadTruncated: data.forwarded_payload_truncated,
    forwardedSummaryJson: data.forwarded_summary_json,
    originalHeadersJson: data.original_headers_json,
    forwardHeadersJson: data.forward_headers_json,
    responseHeadersJson: data.response_headers_json,
    failoverFrom: data.failover_from,
    failoverChainJson: data.failover_chain_json,
    originalRoutePrefix: data.original_route_prefix,
    originalRequestModel: data.original_request_model,
    failoverReason: data.failover_reason,
  }).onConflictDoUpdate({
    target: consoleRequests.requestId,
    set: {
      routePrefix: sql`excluded.route_prefix`,
      upstreamType: sql`excluded.upstream_type`,
      method: sql`excluded.method`,
      path: sql`excluded.path`,
      targetUrl: sql`excluded.target_url`,
      requestModel: sql`excluded.request_model`,
      originalPayload: sql`excluded.original_payload`,
      originalPayloadTruncated: sql`excluded.original_payload_truncated`,
      originalSummaryJson: sql`excluded.original_summary_json`,
      forwardedPayload: sql`excluded.forwarded_payload`,
      forwardedPayloadTruncated: sql`excluded.forwarded_payload_truncated`,
      forwardedSummaryJson: sql`excluded.forwarded_summary_json`,
      originalHeadersJson: sql`excluded.original_headers_json`,
      forwardHeadersJson: sql`excluded.forward_headers_json`,
      responseHeadersJson: sql`excluded.response_headers_json`,
      failoverFrom: sql`excluded.failover_from`,
      failoverChainJson: sql`excluded.failover_chain_json`,
      originalRoutePrefix: sql`COALESCE(console_requests.original_route_prefix, excluded.original_route_prefix)`,
      originalRequestModel: sql`COALESCE(console_requests.original_request_model, excluded.original_request_model)`,
      failoverReason: sql`COALESCE(console_requests.failover_reason, excluded.failover_reason)`,
    },
  });
}

async function updateResponse(data: {
  request_id: string;
  response_status: number;
  response_status_text: string;
  response_headers_json: string | null;
  response_payload: string | null;
  response_payload_truncated: number;
  response_body_bytes: number;
  first_chunk_at: number | null;
  first_token_at: number | null;
  completed_at: number | null;
  has_streaming_content: number;
  response_model: string | null;
  stop_reason: string | null;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  cached_input_tokens: number;
  reasoning_output_tokens: number;
  ephemeral_5m_input_tokens: number;
  ephemeral_1h_input_tokens: number;
}) {
  await consoleStoreReady;
  await db.update(consoleRequests)
    .set({
      responseStatus: data.response_status,
      responseStatusText: data.response_status_text,
      responseHeadersJson: data.response_headers_json,
      responsePayload: data.response_payload,
      responsePayloadTruncated: data.response_payload_truncated,
      responseBodyBytes: data.response_body_bytes,
      firstChunkAt: data.first_chunk_at,
      firstTokenAt: data.first_token_at,
      completedAt: data.completed_at,
      hasStreamingContent: data.has_streaming_content,
      responseModel: data.response_model,
      stopReason: data.stop_reason,
      inputTokens: data.input_tokens,
      outputTokens: data.output_tokens,
      totalTokens: data.total_tokens,
      cacheCreationInputTokens: data.cache_creation_input_tokens,
      cacheReadInputTokens: data.cache_read_input_tokens,
      cachedInputTokens: data.cached_input_tokens,
      reasoningOutputTokens: data.reasoning_output_tokens,
      ephemeral5mInputTokens: data.ephemeral_5m_input_tokens,
      ephemeral1hInputTokens: data.ephemeral_1h_input_tokens,
    })
    .where(eq(consoleRequests.requestId, data.request_id));
}

async function findRequest(request_id: string): Promise<ConsoleRequestRow | null> {
  await consoleStoreReady;
  const rows = await db.select().from(consoleRequests).where(eq(consoleRequests.requestId, request_id));
  return rows[0] ? toCamelCaseRow(rows[0]) : null;
}

function serializeJson(value: unknown): string | null {
  if (value == null) return null;
  return JSON.stringify(value);
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function normalizeNumber(value: unknown, fallback = 0): number {
  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : fallback;
}

function toCamelCaseRow(row: typeof consoleRequests.$inferSelect): ConsoleRequestRow {
  return {
    request_id: row.requestId,
    created_at: row.createdAt,
    route_prefix: row.routePrefix,
    upstream_type: row.upstreamType,
    method: row.method,
    path: row.path,
    target_url: row.targetUrl,
    request_model: row.requestModel,
    api_key_id: row.apiKeyId,
    api_key_name: row.apiKeyName,
    original_payload: row.originalPayload,
    original_payload_truncated: row.originalPayloadTruncated,
    original_summary_json: row.originalSummaryJson,
    forwarded_payload: row.forwardedPayload,
    forwarded_payload_truncated: row.forwardedPayloadTruncated,
    forwarded_summary_json: row.forwardedSummaryJson,
    original_headers_json: row.originalHeadersJson,
    forward_headers_json: row.forwardHeadersJson,
    response_headers_json: row.responseHeadersJson,
    response_status: row.responseStatus,
    response_status_text: row.responseStatusText,
    response_payload: row.responsePayload,
    response_payload_truncated: row.responsePayloadTruncated,
    response_payload_truncation_reason: row.responsePayloadTruncationReason,
    response_body_bytes: row.responseBodyBytes,
    first_chunk_at: row.firstChunkAt,
    first_token_at: row.firstTokenAt,
    completed_at: row.completedAt,
    has_streaming_content: row.hasStreamingContent,
    response_model: row.responseModel,
    stop_reason: row.stopReason,
    input_tokens: row.inputTokens,
    output_tokens: row.outputTokens,
    total_tokens: row.totalTokens,
    cache_creation_input_tokens: row.cacheCreationInputTokens,
    cache_read_input_tokens: row.cacheReadInputTokens,
    cached_input_tokens: row.cachedInputTokens,
    reasoning_output_tokens: row.reasoningOutputTokens,
    ephemeral_5m_input_tokens: row.ephemeral5mInputTokens,
    ephemeral_1h_input_tokens: row.ephemeral1hInputTokens,
    token_usage_estimated: row.tokenUsageEstimated,
    cost_pricing_json: row.costPricingJson,
    cost_snapshot_json: row.costSnapshotJson ?? null,
    cost_usd: normalizeNullableNumber(row.costUsd),
    list_cost_usd: normalizeNullableNumber(row.listCostUsd),
    actual_cost_usd: normalizeNullableNumber(row.actualCostUsd),
    failover_from: row.failoverFrom,
    failover_chain_json: row.failoverChainJson,
    original_route_prefix: row.originalRoutePrefix,
    original_request_model: row.originalRequestModel,
    failover_reason: row.failoverReason,
    retry_attempt: row.retryAttempt ?? 0,
  };
}

function normalizeNullableNumber(value: unknown): number | null {
  if (value == null) return null;
  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : null;
}

function roundNullableNumber(value: number | null | undefined): number | null {
  const normalized = normalizeNullableNumber(value);
  if (normalized == null) return null;
  return Math.round(normalized * 10) / 10;
}

function toTiming(row: Pick<ConsoleRequestRow, 'created_at' | 'response_body_bytes' | 'first_chunk_at' | 'first_token_at' | 'completed_at' | 'has_streaming_content'>): ResponseTimingForConsole {
  const createdAt = normalizeNumber(row.created_at);
  const firstChunkAt = normalizeNullableNumber(row.first_chunk_at);
  const firstTokenAt = normalizeNullableNumber(row.first_token_at);
  const completedAt = normalizeNullableNumber(row.completed_at);

  return {
    response_body_bytes: normalizeNumber(row.response_body_bytes),
    first_chunk_at: firstChunkAt,
    first_token_at: firstTokenAt,
    completed_at: completedAt,
    has_streaming_content: normalizeNumber(row.has_streaming_content) > 0,
    first_chunk_latency_ms: firstChunkAt == null ? null : Math.max(0, firstChunkAt - createdAt),
    first_token_latency_ms: firstTokenAt == null ? null : Math.max(0, firstTokenAt - createdAt),
    duration_ms: completedAt == null ? null : Math.max(0, completedAt - createdAt),
    generation_duration_ms: completedAt == null || firstTokenAt == null ? null : Math.max(0, completedAt - firstTokenAt),
  };
}

function toUsage(row: Pick<ConsoleRequestRow,
  'response_model'
  | 'stop_reason'
  | 'input_tokens'
  | 'output_tokens'
  | 'total_tokens'
  | 'cache_creation_input_tokens'
  | 'cache_read_input_tokens'
  | 'cached_input_tokens'
  | 'reasoning_output_tokens'
  | 'ephemeral_5m_input_tokens'
  | 'ephemeral_1h_input_tokens'
  | 'token_usage_estimated'
>): ResponseUsageForConsole {
  return {
    model: row.response_model ?? '',
    stop_reason: row.stop_reason ?? '',
    input_tokens: normalizeNumber(row.input_tokens),
    output_tokens: normalizeNumber(row.output_tokens),
    total_tokens: normalizeNumber(row.total_tokens),
    cache_creation_input_tokens: normalizeNumber(row.cache_creation_input_tokens),
    cache_read_input_tokens: normalizeNumber(row.cache_read_input_tokens),
    cached_input_tokens: normalizeNumber(row.cached_input_tokens),
    reasoning_output_tokens: normalizeNumber(row.reasoning_output_tokens),
    ephemeral_5m_input_tokens: normalizeNumber(row.ephemeral_5m_input_tokens),
    ephemeral_1h_input_tokens: normalizeNumber(row.ephemeral_1h_input_tokens),
    estimated: normalizeNumber(row.token_usage_estimated) > 0,
  };
}

function withCalculatedUsage(
  requestModel: string,
  responseUsage: ResponseUsageForConsole,
  upstreamType: UpstreamTypeForConsole,
  routePrefix: string,
  overrides?: Map<string, ModelMetadataOverride>,
  costPricingJson?: string | null,
  costSnapshotJson?: string | null,
  costMode: CostViewMode = 'configured',
  persistedCosts?: PersistedRowCosts,
): ResponseUsageForConsole {
  const evaluated = evaluateStoredRowCost(
    responseUsage,
    upstreamType,
    costSnapshotJson,
    costPricingJson,
    routePrefix,
    getPricingModelCandidates(responseUsage.model, requestModel),
    overrides,
    costMode,
    persistedCosts,
  );

  return {
    ...responseUsage,
    uncached_input_tokens: evaluated.breakdown.uncached_input_tokens,
    cost: evaluated.cost,
    cost_breakdown: evaluated.breakdown,
    cost_pricing: evaluated.pricing ?? undefined,
    cost_pricing_model: evaluated.model,
    cost_billing_mode: evaluated.billing_mode,
    cost_configured_mode: evaluated.configured_billing_mode,
    cost_actual_source: evaluated.actual_source,
    cost_list: evaluated.list_cost,
    cost_actual: evaluated.actual_cost,
    cost_discount_multiplier: evaluated.discount_multiplier,
  };
}

function getListCacheState(record: {
  upstream_type: UpstreamTypeForConsole;
  response_usage: ResponseUsageForConsole;
}): CacheAnalysisResult['cache_state'] {
  if (record.upstream_type === 'openai') {
    if (record.response_usage.cached_input_tokens > 0) return 'hit';
    return 'miss';
  }

  if (record.response_usage.cache_read_input_tokens > 0) return 'hit';
  if (record.response_usage.cache_creation_input_tokens > 0) return 'create';
  return 'miss';
}

function buildListAnalysis(record: {
  upstream_type: UpstreamTypeForConsole;
  response_usage: ResponseUsageForConsole;
}): CacheAnalysisResult {
  const cacheState = getListCacheState(record);

  return {
    cache_state: cacheState,
    summary: cacheState === 'hit' ? '已读取缓存' : cacheState === 'create' ? '本次创建缓存' : '未命中缓存',
  };
}

function getRequestClientLabel(apiKeyName: string | null | undefined, _sourceRequestType: DetectedRequestKind): string {
  if (apiKeyName && apiKeyName.trim()) return apiKeyName.trim();
  return '匿名';
}

/** Strip verbose message_roles array from list responses (keep for detail) */
function stripMessageRoles(summary: PayloadSummaryForConsole | null): PayloadSummaryForConsole | null {
  if (!summary) return null;
  const { message_roles: _, ...rest } = summary;
  return rest;
}

function mapListRow(
  row: ConsoleRequestListRow,
  overrides?: Map<string, ModelMetadataOverride>,
  costMode: CostViewMode = 'configured',
): ConsoleRequestListItem {
  const upstreamType = row.upstream_type === 'openai' ? 'openai' : 'anthropic';
  const responseUsage = withCalculatedUsage(
    row.request_model,
    toUsage(row),
    upstreamType,
    row.route_prefix,
    overrides,
    row.cost_pricing_json,
    row.cost_snapshot_json,
    costMode,
    row,
  );
  const sourceRequestType = ((row as any).source_request_type ?? 'unknown') as DetectedRequestKind;

  return {
    request_id: row.request_id,
    created_at: normalizeNumber(row.created_at),
    route_prefix: row.route_prefix,
    upstream_type: upstreamType,
    source_request_type: sourceRequestType,
    client_label: getRequestClientLabel(row.api_key_name, sourceRequestType),
    api_key_id: row.api_key_id ?? null,
    api_key_name: row.api_key_name ?? null,
    path: row.path,
    target_url: row.target_url,
    request_model: row.request_model,
    response_status: normalizeNullableNumber(row.response_status),
    response_status_text: row.response_status_text ?? '',
    response_payload_truncated: normalizeNumber(row.response_payload_truncated) > 0,
    response_payload_truncation_reason: row.response_payload_truncation_reason ?? null,
    response_timing: toTiming(row),
    response_usage: responseUsage,
    forwarded_summary: stripMessageRoles(parseJson<PayloadSummaryForConsole>(row.forwarded_summary_json)),
    analysis: buildListAnalysis({
      upstream_type: upstreamType,
      response_usage: responseUsage,
    }),
    failover_from: row.failover_from ?? null,
    failover_chain: parseJson<string[]>(row.failover_chain_json) ?? [],
    original_route_prefix: row.original_route_prefix ?? null,
    original_request_model: row.original_request_model ?? null,
    failover_reason: row.failover_reason ?? null,
    retry_attempt: normalizeNumber(row.retry_attempt) || 0,
  };
}

async function mapRow(row: ConsoleRequestRow, costMode: CostViewMode = 'configured'): Promise<StoredConsoleRequest> {
  const requestId = row.request_id;
  const upstreamType = row.upstream_type === 'openai' ? 'openai' : 'anthropic';
  const [overrides] = await Promise.all([
    listModelMetadataOverrides(),
    ensureProviderConfigsLoaded(),
    ensurePricingLoadedSafely({ request_id: requestId }),
  ]);
  const responseUsage = withCalculatedUsage(
    row.request_model,
    toUsage(row),
    upstreamType,
    row.route_prefix,
    overrides,
    row.cost_pricing_json,
    row.cost_snapshot_json,
    costMode,
    row,
  );

  return {
    request_id: requestId,
    created_at: normalizeNumber(row.created_at),
    route_prefix: row.route_prefix,
    upstream_type: upstreamType,
    method: row.method,
    path: row.path,
    target_url: row.target_url,
    request_model: row.request_model,
    original_payload: row.original_payload,
    original_payload_truncated: normalizeNumber(row.original_payload_truncated) > 0,
    original_summary: parseJson<PayloadSummaryForConsole>(row.original_summary_json),
    forwarded_payload: row.forwarded_payload,
    forwarded_payload_truncated: normalizeNumber(row.forwarded_payload_truncated) > 0,
    forwarded_summary: parseJson<PayloadSummaryForConsole>(row.forwarded_summary_json),
    original_headers: parseJson<Record<string, string>>(row.original_headers_json),
    forward_headers: parseJson<ForwardHeadersSummary>(row.forward_headers_json),
    response_headers: parseJson<Record<string, string>>(row.response_headers_json),
    response_status: normalizeNullableNumber(row.response_status),
    response_status_text: row.response_status_text ?? '',
    response_payload: row.response_payload,
    response_payload_truncated: normalizeNumber(row.response_payload_truncated) > 0,
    response_payload_truncation_reason: row.response_payload_truncation_reason ?? null,
    response_timing: toTiming(row),
    response_usage: responseUsage,
    failover_from: row.failover_from ?? null,
    failover_chain: parseJson<string[]>(row.failover_chain_json) ?? [],
    original_route_prefix: row.original_route_prefix ?? null,
    original_request_model: row.original_request_model ?? null,
    failover_reason: row.failover_reason ?? null,
    retry_attempt: normalizeNumber(row.retry_attempt) || 0,
  };
}

const CLEANUP_INTERVAL_MS = 60_000;
let lastCleanupAt = 0;
let cleanupRunning = false;
let detailPruneRunning = false;

function getDetailBytesSql() {
  if (getDbDriver() === 'sqlite') {
    return sql<number>`(
      COALESCE(length(CAST(${consoleRequests.originalPayload} AS BLOB)), 0)
      + COALESCE(length(CAST(${consoleRequests.forwardedPayload} AS BLOB)), 0)
      + COALESCE(length(CAST(${consoleRequests.responsePayload} AS BLOB)), 0)
      + COALESCE(length(CAST(${consoleRequests.originalHeadersJson} AS BLOB)), 0)
      + COALESCE(length(CAST(${consoleRequests.forwardHeadersJson} AS BLOB)), 0)
      + COALESCE(length(CAST(${consoleRequests.responseHeadersJson} AS BLOB)), 0)
    )`;
  }
  return sql<number>`(
    COALESCE(pg_column_size(${consoleRequests.originalPayload}), 0)
    + COALESCE(pg_column_size(${consoleRequests.forwardedPayload}), 0)
    + COALESCE(pg_column_size(${consoleRequests.responsePayload}), 0)
    + COALESCE(pg_column_size(${consoleRequests.originalHeadersJson}), 0)
    + COALESCE(pg_column_size(${consoleRequests.forwardHeadersJson}), 0)
    + COALESCE(pg_column_size(${consoleRequests.responseHeadersJson}), 0)
  )`;
}

function buildHasRequestDetailsCondition(): SQL {
  return or(
    isNotNull(consoleRequests.originalPayload),
    isNotNull(consoleRequests.forwardedPayload),
    isNotNull(consoleRequests.responsePayload),
    isNotNull(consoleRequests.originalHeadersJson),
    isNotNull(consoleRequests.forwardHeadersJson),
    isNotNull(consoleRequests.responseHeadersJson),
  )!;
}

export async function getRequestDetailStorageUsage(): Promise<RequestDetailStorageUsage> {
  await consoleStoreReady;
  const detailBytesExpr = getDetailBytesSql();
  const hasDetails = buildHasRequestDetailsCondition();

  const [row] = await db
    .select({
      currentDetailBytes: sql<number>`COALESCE(SUM(${detailBytesExpr}), 0)`,
      rowsWithDetails: sql<number>`COALESCE(SUM(CASE WHEN ${hasDetails} THEN 1 ELSE 0 END), 0)`,
      totalRows: count(),
    })
    .from(consoleRequests);

  let tableTotalBytes: number | null = null;
  if (getDbDriver() !== 'sqlite') {
    try {
      const sizeResult = await db.execute(
        sql`SELECT pg_total_relation_size('console_requests')::bigint AS total_bytes`,
      ) as unknown as Array<{ total_bytes?: number | string }> | { rows?: Array<{ total_bytes?: number | string }> };
      const rows = Array.isArray(sizeResult) ? sizeResult : (sizeResult?.rows ?? []);
      const parsed = Number(rows[0]?.total_bytes);
      if (Number.isFinite(parsed) && parsed >= 0) {
        tableTotalBytes = parsed;
      }
    } catch {
      tableTotalBytes = null;
    }
  }

  return {
    currentDetailBytes: Math.max(0, Number(row?.currentDetailBytes ?? 0) || 0),
    rowsWithDetails: Math.max(0, Number(row?.rowsWithDetails ?? 0) || 0),
    totalRows: Math.max(0, Number(row?.totalRows ?? 0) || 0),
    tableTotalBytes,
  };
}

export async function pruneOldRequestDetails(options?: {
  maxBytesOverride?: number;
  drainAll?: boolean;
  batchSize?: number;
}): Promise<{ prunedRows: number; freedBytes: number; remainingBytes: number }> {
  if (detailPruneRunning) {
    const usage = await getRequestDetailStorageUsage();
    return { prunedRows: 0, freedBytes: 0, remainingBytes: usage.currentDetailBytes };
  }

  detailPruneRunning = true;
  try {
    await consoleStoreReady;
    const maxDetailBytes = options?.maxBytesOverride
      ?? (await getRequestDetailStorageSettings()).maxDetailBytes;
    const initialUsage = await getRequestDetailStorageUsage();

    if (maxDetailBytes <= 0 || initialUsage.currentDetailBytes <= maxDetailBytes) {
      return {
        prunedRows: 0,
        freedBytes: 0,
        remainingBytes: initialUsage.currentDetailBytes,
      };
    }

    const detailBytesExpr = getDetailBytesSql();
    const hasDetails = buildHasRequestDetailsCondition();
    const batchSize = Math.max(1, Math.min(2000, Math.trunc(options?.batchSize ?? 500)));
    const maxBatches = options?.drainAll ? 1000 : 20;

    let remainingBytes = initialUsage.currentDetailBytes;
    let totalFreed = 0;
    let totalPruned = 0;

    for (let batch = 0; batch < maxBatches && remainingBytes > maxDetailBytes; batch += 1) {
      const candidates = await db
        .select({
          requestId: consoleRequests.requestId,
          detailBytes: detailBytesExpr,
        })
        .from(consoleRequests)
        .where(hasDetails)
        .orderBy(asc(consoleRequests.createdAt), asc(consoleRequests.requestId))
        .limit(batchSize);

      if (candidates.length === 0) break;

      const targetIds: string[] = [];
      let batchFreed = 0;
      const bytesNeeded = remainingBytes - maxDetailBytes;

      for (const candidate of candidates) {
        if (targetIds.length > 0 && batchFreed >= bytesNeeded) break;
        targetIds.push(candidate.requestId);
        batchFreed += Math.max(0, Number(candidate.detailBytes ?? 0) || 0);
      }

      if (targetIds.length === 0) break;

      await db
        .update(consoleRequests)
        .set({
          originalPayload: null,
          originalPayloadTruncated: 0,
          forwardedPayload: null,
          forwardedPayloadTruncated: 0,
          originalHeadersJson: null,
          forwardHeadersJson: null,
          responseHeadersJson: null,
          responsePayload: null,
          responsePayloadTruncated: 0,
          responsePayloadTruncationReason: null,
        })
        .where(inArray(consoleRequests.requestId, targetIds));

      totalPruned += targetIds.length;
      totalFreed += batchFreed;
      remainingBytes = Math.max(0, remainingBytes - batchFreed);

      if (targetIds.length < candidates.length && remainingBytes <= maxDetailBytes) {
        break;
      }
    }

    if (totalPruned > 0) {
      const finalUsage = await getRequestDetailStorageUsage();
      remainingBytes = finalUsage.currentDetailBytes;
      console.log('[CONSOLE_DETAIL_PRUNE]', {
        pruned_rows: totalPruned,
        freed_bytes: totalFreed,
        remaining_bytes: remainingBytes,
        max_detail_bytes: maxDetailBytes,
      });
    }

    return {
      prunedRows: totalPruned,
      freedBytes: totalFreed,
      remainingBytes,
    };
  } finally {
    detailPruneRunning = false;
  }
}

export async function pruneOldRequestRecords(options?: {
  maxRecordsOverride?: number;
}): Promise<{ deletedRows: number }> {
  const maxRecords = options?.maxRecordsOverride !== undefined
    ? options.maxRecordsOverride
    : (await getRequestDetailStorageSettings()).maxRecords;

  if (maxRecords <= 0) {
    return { deletedRows: 0 };
  }

  const retainedRequestIds = db.select({ requestId: consoleRequests.requestId })
    .from(consoleRequests)
    .orderBy(desc(consoleRequests.createdAt))
    .limit(maxRecords);

  const deleted = await db.delete(consoleRequests)
    .where(notInArray(consoleRequests.requestId, retainedRequestIds))
    .returning({ requestId: consoleRequests.requestId });

  return { deletedRows: deleted.length };
}

async function cleanupOldRows(): Promise<void> {
  const now = Date.now();
  if (now - lastCleanupAt < CLEANUP_INTERVAL_MS || cleanupRunning) return;

  cleanupRunning = true;
  try {
    await pruneOldRequestRecords();
    await pruneOldRequestDetails();
    lastCleanupAt = Date.now();
  } finally {
    cleanupRunning = false;
  }
}

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 50;
  return Math.min(200, Math.max(1, Math.trunc(limit)));
}

function normalizeOffset(offset: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(0, Math.trunc(offset));
}

// Capture pricing policy and unit prices when a request is dispatched so any changes made
// while the request is in flight (or afterward) never rewrite its billed cost.
async function captureDispatchPricingSnapshot(
  routePrefix: string,
  requestModel: string,
): Promise<{ pricing: ModelPricing | null; snapshot: RequestCostSnapshot } | null> {
  try {
    await Promise.all([
      ensureProviderConfigsLoaded(),
      ensurePricingLoadedSafely({ scope: 'dispatch_snapshot', route_prefix: routePrefix, model: requestModel }),
    ]);
    const overrides = await listModelMetadataOverrides();
    const models = getPricingModelCandidates(requestModel);
    const listResolved = getEffectivePricing(routePrefix, models, overrides);
    const pricingModel = listResolved?.model ?? models[0] ?? null;
    const policy = resolveChannelPricingPolicy(routePrefix, pricingModel ?? undefined, overrides);
    const snapshot = buildPendingRequestCostSnapshot(listResolved?.pricing ?? null, policy, pricingModel);
    const activePricing = snapshot.billing_mode === 'actual'
      ? (snapshot.actual_pricing ?? snapshot.list_pricing ?? null)
      : (snapshot.list_pricing ?? null);
    return { pricing: activePricing, snapshot };
  } catch (error) {
    console.warn('[CONSOLE_PRICING_DISPATCH_ERR]', { route_prefix: routePrefix, request_model: requestModel, error });
    return null;
  }
}

// Resolve the dual-track pricing snapshot effective at response time.
// If `saveConsoleRequest` already froze a dispatch-time pending snapshot (`finalized: false`),
// reuse its frozen unit prices and billing policy verbatim so in-flight price edits cannot
// alter the request's cost. Both numeric columns and `cost_snapshot_json` are persisted on save.
async function resolveRequestPricing(
  requestId: string,
  responseUsage: ResponseUsageForConsole,
): Promise<{
  pricing: ModelPricing | null;
  snapshot: RequestCostSnapshot;
  activeCostUsd: number;
  upstreamType: UpstreamTypeForConsole;
} | null> {
  const [request] = await db.select({
    routePrefix: consoleRequests.routePrefix,
    upstreamType: consoleRequests.upstreamType,
    requestModel: consoleRequests.requestModel,
    responseModel: consoleRequests.responseModel,
    costSnapshotJson: consoleRequests.costSnapshotJson,
    costPricingJson: consoleRequests.costPricingJson,
  }).from(consoleRequests)
    .where(eq(consoleRequests.requestId, requestId))
    .limit(1);

  if (!request) return null;

  const upstreamType: UpstreamTypeForConsole = request.upstreamType === 'openai' ? 'openai' : 'anthropic';
  const existingSnapshot = parseJson<RequestCostSnapshot>(request.costSnapshotJson ?? null);
  const hasPendingDispatchSnapshot =
    existingSnapshot != null &&
    existingSnapshot.finalized === false &&
    (existingSnapshot.billing_mode === 'list' || existingSnapshot.billing_mode === 'actual');

  let effectiveListPricing: ModelPricing | null = null;
  let pricingModel: string | null = null;
  let policy: EffectivePricingPolicy;

  if (hasPendingDispatchSnapshot && existingSnapshot) {
    policy = {
      billingMode: existingSnapshot.billing_mode,
      discountMultiplier:
        typeof existingSnapshot.discount_multiplier === 'number' &&
        Number.isFinite(existingSnapshot.discount_multiplier) &&
        existingSnapshot.discount_multiplier >= 0
          ? existingSnapshot.discount_multiplier
          : 1,
      preferUpstreamCost: existingSnapshot.prefer_upstream_cost === true,
      actualPricingOverride: existingSnapshot.actual_pricing_override ?? null,
    };

    if (existingSnapshot.list_pricing != null) {
      effectiveListPricing = existingSnapshot.list_pricing;
      pricingModel = existingSnapshot.pricing_model ?? request.requestModel;
    } else {
      // Request model had no price at dispatch (e.g. wildcard/auto route); fall back to response model.
      await Promise.all([
        ensureProviderConfigsLoaded(),
        ensurePricingLoadedSafely({ request_id: requestId }),
      ]);
      const models = getPricingModelCandidates(responseUsage.model, request.responseModel, request.requestModel);
      const overrides = await listModelMetadataOverrides();
      const listResolved = getEffectivePricing(request.routePrefix, models, overrides);
      effectiveListPricing = listResolved?.pricing ?? null;
      pricingModel = listResolved?.model ?? existingSnapshot.pricing_model ?? models[0] ?? null;
    }
  } else {
    await Promise.all([
      ensureProviderConfigsLoaded(),
      ensurePricingLoadedSafely({ request_id: requestId }),
    ]);
    const models = getPricingModelCandidates(responseUsage.model, request.responseModel, request.requestModel);
    const overrides = await listModelMetadataOverrides();
    const listResolved = getEffectivePricing(request.routePrefix, models, overrides);
    effectiveListPricing = listResolved?.pricing ?? null;
    pricingModel = listResolved?.model ?? models[0] ?? null;
    policy = resolveChannelPricingPolicy(request.routePrefix, pricingModel ?? undefined, overrides);
  }

  const snapshot = buildRequestCostSnapshot(
    responseUsage,
    effectiveListPricing,
    policy,
    upstreamType,
    { pricingModel },
  );
  const activePricing = snapshot.billing_mode === 'actual'
    ? (snapshot.actual_pricing ?? snapshot.list_pricing ?? null)
    : (snapshot.list_pricing ?? null);
  const activeCostUsd = snapshot.billing_mode === 'actual' ? snapshot.actual_cost : snapshot.list_cost;

  return {
    pricing: activePricing,
    snapshot,
    activeCostUsd,
    upstreamType,
  };
}

async function syncApiKeyQuotaCharge(
  requestId: string,
  activeCostUsd: number,
): Promise<void> {
  const chargedMicrousd = usdCostToChargeMicrousd(activeCostUsd);

  if (getDbDriver() === 'sqlite') {
    await syncApiKeyQuotaChargeSqlite(requestId, chargedMicrousd);
    return;
  }

  await db.execute(sql`
    WITH target AS (
      SELECT request_id, api_key_id, quota_charged_microusd
      FROM console_requests
      WHERE request_id = ${requestId}
      FOR UPDATE
    ),
    updated_request AS (
      UPDATE console_requests AS cr
      SET quota_charged_microusd = ${chargedMicrousd}::bigint
      FROM target
      WHERE cr.request_id = target.request_id
      RETURNING target.api_key_id AS api_key_id,
        (${chargedMicrousd}::bigint - target.quota_charged_microusd) AS delta
    )
    UPDATE console_api_keys AS k
    SET cost_used_microusd = GREATEST(0, k.cost_used_microusd + updated_request.delta)
    FROM updated_request
    WHERE k.id = updated_request.api_key_id
      AND updated_request.api_key_id IS NOT NULL
      AND updated_request.delta <> 0
  `);
}

// SQLite lacks `UPDATE ... FROM ... RETURNING` in a CTE, `FOR UPDATE` row locks
// and `GREATEST`. bun:sqlite serializes writes, and each statement below is
// individually atomic — the key increment is a single read-modify-write SQL
// statement, so concurrent charges against the same key still compose without
// lost updates. `delta` is derived from the request's own persisted charge, so
// re-running for the same request is idempotent.
async function syncApiKeyQuotaChargeSqlite(requestId: string, chargedMicrousd: number): Promise<void> {
  const rows = await db
    .select({ apiKeyId: consoleRequests.apiKeyId, quotaCharged: consoleRequests.quotaChargedMicrousd })
    .from(consoleRequests)
    .where(eq(consoleRequests.requestId, requestId));
  const row = rows[0];
  if (!row) return;

  await db
    .update(consoleRequests)
    .set({ quotaChargedMicrousd: chargedMicrousd })
    .where(eq(consoleRequests.requestId, requestId));

  const delta = chargedMicrousd - row.quotaCharged;
  if (row.apiKeyId && delta !== 0) {
    await db
      .update(consoleApiKeys)
      .set({ costUsedMicrousd: sql`MAX(0, ${consoleApiKeys.costUsedMicrousd} + ${delta})` })
      .where(eq(consoleApiKeys.id, row.apiKeyId));
  }
}

export async function saveConsoleRequest(record: ConsoleRequestSnapshotInput): Promise<void> {
  try {
    const totalStart = nowPerfMs();
    const phaseDurations: Record<string, number> = {};
    const upstreamType = record.upstream_type ?? 'anthropic';
    const sourceRequestType = (
      record.source_request_type && record.source_request_type !== 'unknown'
        ? record.source_request_type
        : detectRequestKindForProvider(
          record.original_payload,
          upstreamType,
          record.original_headers ? new Headers(record.original_headers) : undefined,
        )
    ) as DetectedRequestKind;

    const dispatchPricing = await captureDispatchPricingSnapshot(record.route_prefix, record.request_model);
    const dispatchCostPricingJson = serializeJson(dispatchPricing?.pricing ?? null);
    const dispatchCostSnapshotJson = serializeJson(dispatchPricing?.snapshot ?? null);

    const txStart = nowPerfMs();
    await db.insert(consoleRequests).values({
      requestId: record.request_id,
      createdAt: record.created_at,
      routePrefix: record.route_prefix,
      upstreamType,
      method: record.method,
      path: record.path,
      targetUrl: record.target_url,
      requestModel: record.request_model,
      apiKeyId: record.api_key_id ?? null,
      apiKeyName: record.api_key_name ?? null,
      originalPayload: record.original_payload,
      originalPayloadTruncated: record.original_payload_truncated ? 1 : 0,
      originalSummaryJson: serializeJson(record.original_summary),
      forwardedPayload: record.forwarded_payload,
      forwardedPayloadTruncated: record.forwarded_payload_truncated ? 1 : 0,
      forwardedSummaryJson: serializeJson(record.forwarded_summary),
      originalHeadersJson: serializeJson(record.original_headers),
      forwardHeadersJson: serializeJson(record.forward_headers),
      responseHeadersJson: null,
      costPricingJson: dispatchCostPricingJson,
      costSnapshotJson: dispatchCostSnapshotJson,
      failoverFrom: record.failover_from ?? null,
      failoverChainJson: serializeJson(record.failover_chain.length > 0 ? record.failover_chain : null),
      originalRoutePrefix: record.original_route_prefix ?? null,
      originalRequestModel: record.original_request_model ?? null,
      failoverReason: record.failover_reason ?? null,
      retryAttempt: record.retry_attempt ?? 0,
      sourceRequestType,
    }).onConflictDoUpdate({
      target: consoleRequests.requestId,
      set: {
        routePrefix: record.route_prefix,
        upstreamType,
        method: record.method,
        path: record.path,
        targetUrl: record.target_url,
        requestModel: record.request_model,
        originalPayload: record.original_payload,
        originalPayloadTruncated: record.original_payload_truncated ? 1 : 0,
        originalSummaryJson: serializeJson(record.original_summary),
        forwardedPayload: record.forwarded_payload,
        forwardedPayloadTruncated: record.forwarded_payload_truncated ? 1 : 0,
        forwardedSummaryJson: serializeJson(record.forwarded_summary),
        originalHeadersJson: serializeJson(record.original_headers),
        forwardHeadersJson: serializeJson(record.forward_headers),
        costPricingJson: dispatchCostPricingJson,
        costSnapshotJson: dispatchCostSnapshotJson,
        failoverFrom: record.failover_from ?? null,
        failoverChainJson: serializeJson(record.failover_chain.length > 0 ? record.failover_chain : null),
        originalRoutePrefix: record.original_route_prefix ?? null,
        originalRequestModel: record.original_request_model ?? null,
        failoverReason: record.failover_reason ?? null,
        retryAttempt: record.retry_attempt ?? 0,
        sourceRequestType,
      },
    });
    phaseDurations.db_tx_ms = elapsedPerfMs(txStart);

    const cleanupStart = nowPerfMs();
    await cleanupOldRows();
    phaseDurations.cleanup_ms = elapsedPerfMs(cleanupStart);

    const totalMs = elapsedPerfMs(totalStart);
    const slowestPhase = getMaxPerfPhase(phaseDurations);
    recordBackgroundPerfSample({
      kind: 'save_console_request',
      request_id: record.request_id,
      total_ms: totalMs,
    });
    if (shouldLogBackgroundPerf(totalMs)) {
      console.log(`[PERF_BG] save_console_request | request_id=${record.request_id} | total=${totalMs}ms`);
    }
  } catch (error) {
    console.warn('[CONSOLE_DB_WRITE_ERR]', { phase: 'request', request_id: record.request_id, error });
  }
}

export async function saveConsoleResponse(record: ConsoleResponseSnapshotInput): Promise<void> {
  try {
    const totalStart = nowPerfMs();
    const timing = record.response_timing ?? {};

    // Snapshot the pricing effective right now so the recorded cost is frozen against
    // later price edits (logs + usage read this column back via resolveRowPricing).
    const pricingResult = await resolveRequestPricing(record.request_id, record.response_usage);

    const txStart = nowPerfMs();
    await db.update(consoleRequests)
      .set({
        costPricingJson: serializeJson(pricingResult?.pricing ?? null),
        costSnapshotJson: serializeJson(pricingResult?.snapshot ?? null),
        costUsd: pricingResult ? pricingResult.activeCostUsd : 0,
        listCostUsd: pricingResult ? pricingResult.snapshot.list_cost : 0,
        actualCostUsd: pricingResult ? pricingResult.snapshot.actual_cost : 0,
        responseStatus: record.response_status,
        responseStatusText: record.response_status_text,
        responseHeadersJson: serializeJson(record.response_headers ?? null),
        responsePayload: record.response_payload,
        responsePayloadTruncated: record.response_payload_truncated ? 1 : 0,
        responsePayloadTruncationReason: record.response_payload_truncation_reason ?? null,
        responseBodyBytes: timing.response_body_bytes ?? 0,
        firstChunkAt: timing.first_chunk_at ?? null,
        firstTokenAt: timing.first_token_at ?? null,
        completedAt: timing.completed_at ?? null,
        hasStreamingContent: timing.has_streaming_content ? 1 : 0,
        responseModel: record.response_usage.model,
        stopReason: record.response_usage.stop_reason,
        inputTokens: record.response_usage.input_tokens,
        outputTokens: record.response_usage.output_tokens,
        totalTokens: record.response_usage.total_tokens,
        cacheCreationInputTokens: record.response_usage.cache_creation_input_tokens,
        cacheReadInputTokens: record.response_usage.cache_read_input_tokens,
        cachedInputTokens: record.response_usage.cached_input_tokens,
        reasoningOutputTokens: record.response_usage.reasoning_output_tokens,
        ephemeral5mInputTokens: record.response_usage.ephemeral_5m_input_tokens,
        ephemeral1hInputTokens: record.response_usage.ephemeral_1h_input_tokens,
        tokenUsageEstimated: record.response_usage.estimated ? 1 : 0,
      })
      .where(eq(consoleRequests.requestId, record.request_id));
    await syncApiKeyQuotaCharge(
      record.request_id,
      pricingResult?.activeCostUsd ?? 0,
    );
    await cleanupOldRows();
    const dbTxMs = elapsedPerfMs(txStart);
    const totalMs = elapsedPerfMs(totalStart);

    recordBackgroundPerfSample({
      kind: 'save_console_response',
      request_id: record.request_id,
      total_ms: totalMs,
    });
    if (shouldLogBackgroundPerf(totalMs)) {
      console.log(`[PERF_BG] save_console_response | request_id=${record.request_id} | total=${totalMs}ms`);
    }
  } catch (error) {
    console.warn('[CONSOLE_DB_WRITE_ERR]', { phase: 'response', request_id: record.request_id, error });
  }
}

export type RequestSortKey = 'created_at' | 'response_status' | 'tokens';
export type SortDirection = 'asc' | 'desc';

export async function listConsoleRequests(
  limit = 50,
  offset = 0,
  filters?: ConsoleQueryFilters,
  sortBy: RequestSortKey = 'created_at',
  sortOrder: SortDirection = 'desc',
): Promise<{ requests: ConsoleRequestListItem[]; total: number }> {
  const safeLimit = normalizeLimit(limit);
  const safeOffset = normalizeOffset(offset);

  // 构建排序
  const orderByColumn = (() => {
    switch (sortBy) {
      case 'response_status':
        return consoleRequests.responseStatus;
      case 'tokens':
        return consoleRequests.totalTokens;
      case 'created_at':
      default:
        return consoleRequests.createdAt;
    }
  })();

  const orderByExpr = sortOrder === 'asc' ? asc(orderByColumn) : desc(orderByColumn);

  // 查询数据
  const rows = await db.select({
    request_id: consoleRequests.requestId,
    created_at: consoleRequests.createdAt,
    route_prefix: consoleRequests.routePrefix,
    upstream_type: consoleRequests.upstreamType,
    path: consoleRequests.path,
    target_url: consoleRequests.targetUrl,
    request_model: consoleRequests.requestModel,
    api_key_id: consoleRequests.apiKeyId,
    api_key_name: consoleRequests.apiKeyName,
    source_request_type: consoleRequests.sourceRequestType,
    forwarded_summary_json: consoleRequests.forwardedSummaryJson,
    response_status: consoleRequests.responseStatus,
    response_status_text: consoleRequests.responseStatusText,
    response_payload_truncated: consoleRequests.responsePayloadTruncated,
    response_payload_truncation_reason: consoleRequests.responsePayloadTruncationReason,
    response_body_bytes: consoleRequests.responseBodyBytes,
    first_chunk_at: consoleRequests.firstChunkAt,
    first_token_at: consoleRequests.firstTokenAt,
    completed_at: consoleRequests.completedAt,
    has_streaming_content: consoleRequests.hasStreamingContent,
    response_model: consoleRequests.responseModel,
    stop_reason: consoleRequests.stopReason,
    input_tokens: consoleRequests.inputTokens,
    output_tokens: consoleRequests.outputTokens,
    total_tokens: consoleRequests.totalTokens,
    cache_creation_input_tokens: consoleRequests.cacheCreationInputTokens,
    cache_read_input_tokens: consoleRequests.cacheReadInputTokens,
    cached_input_tokens: consoleRequests.cachedInputTokens,
    reasoning_output_tokens: consoleRequests.reasoningOutputTokens,
    ephemeral_5m_input_tokens: consoleRequests.ephemeral5mInputTokens,
    ephemeral_1h_input_tokens: consoleRequests.ephemeral1hInputTokens,
    token_usage_estimated: consoleRequests.tokenUsageEstimated,
    cost_pricing_json: consoleRequests.costPricingJson,
    cost_snapshot_json: consoleRequests.costSnapshotJson,
    cost_usd: consoleRequests.costUsd,
    list_cost_usd: consoleRequests.listCostUsd,
    actual_cost_usd: consoleRequests.actualCostUsd,
    failover_from: consoleRequests.failoverFrom,
    failover_chain_json: consoleRequests.failoverChainJson,
    original_route_prefix: consoleRequests.originalRoutePrefix,
    original_request_model: consoleRequests.originalRequestModel,
    failover_reason: consoleRequests.failoverReason,
    retry_attempt: consoleRequests.retryAttempt,
  })
    .from(consoleRequests)
    .where(buildRequestWhere(filters))
    .orderBy(orderByExpr)
    .limit(safeLimit)
    .offset(safeOffset);

  // 查询总数
  const countResult = await db
    .select({ count: sql<number>`count(*)` })
    .from(consoleRequests)
    .where(buildRequestWhere(filters));

  const total = Number(countResult[0]?.count) || 0;

  const costMode = normalizeCostViewMode(filters?.cost_mode);
  const [overrides] = await Promise.all([
    listModelMetadataOverrides(),
    ensureProviderConfigsLoaded(),
    ensurePricingLoadedSafely({ scope: 'request_list' }),
  ]);

  return {
    requests: rows.map((row) => mapListRow(row, overrides, costMode)),
    total,
  };
}

export async function getConsoleRequest(
  requestId: string,
  options?: { costMode?: CostViewMode },
): Promise<ConsoleRequestDetailResult | null> {
  const row = await findRequest(requestId);
  if (!row) return null;

  const costMode = normalizeCostViewMode(options?.costMode);
  const record = await mapRow(row, costMode);
  const sourceRequestType = detectClientKindFromRow(row);

  return {
    record,
    previous: null,
    analysis: buildListAnalysis({
      upstream_type: record.upstream_type,
      response_usage: record.response_usage,
    }),
    source_request_type: sourceRequestType,
    client_label: getRequestClientLabel((row as any).api_key_name ?? null, sourceRequestType),
    api_key_id: (row as any).api_key_id ?? null,
    api_key_name: (row as any).api_key_name ?? null,
  };
}

export async function getConsoleOverview(filters?: { route?: string; model?: string; client?: DetectedRequestKind; created_after?: number; created_before?: number }): Promise<ConsoleOverview> {
  const usage = await buildUsageStats(filters);
  return usage.overview;
}

/**
 * Idempotently backfill and permanently freeze numeric cost columns (`cost_usd`,
 * `list_cost_usd`, `actual_cost_usd`) and `cost_snapshot_json` for completed historical
 * requests that predate dual-track persisted cost columns.
 *
 * - If a row already has a finalized `cost_snapshot_json`, its numeric columns are populated
 *   directly from that snapshot without consulting live pricing.
 * - Otherwise, its cost is frozen once from `cost_pricing_json` (when present) or current
 *   catalog/override pricing + current channel policy.
 */
export async function backfillMissingRequestCosts(batchSize = 500): Promise<{ updated: number }> {
  await consoleStoreReady;
  const safeBatchSize = Math.min(2000, Math.max(1, Math.trunc(batchSize)));
  await Promise.all([
    ensureProviderConfigsLoaded(),
    ensurePricingLoadedSafely({ scope: 'backfill_missing_request_costs' }),
  ]);
  const overrides = await listModelMetadataOverrides();

  let updated = 0;
  const seenIds = new Set<string>();

  while (true) {
    const candidates = await db.select({
      requestId: consoleRequests.requestId,
      routePrefix: consoleRequests.routePrefix,
      upstreamType: consoleRequests.upstreamType,
      requestModel: consoleRequests.requestModel,
      responseModel: consoleRequests.responseModel,
      inputTokens: consoleRequests.inputTokens,
      outputTokens: consoleRequests.outputTokens,
      cacheCreationInputTokens: consoleRequests.cacheCreationInputTokens,
      cacheReadInputTokens: consoleRequests.cacheReadInputTokens,
      cachedInputTokens: consoleRequests.cachedInputTokens,
      ephemeral5mInputTokens: consoleRequests.ephemeral5mInputTokens,
      ephemeral1hInputTokens: consoleRequests.ephemeral1hInputTokens,
      costPricingJson: consoleRequests.costPricingJson,
      costSnapshotJson: consoleRequests.costSnapshotJson,
      costUsd: consoleRequests.costUsd,
    })
      .from(consoleRequests)
      .where(and(
        isNotNull(consoleRequests.responseStatus),
        or(
          isNull(consoleRequests.costUsd),
          isNull(consoleRequests.costSnapshotJson),
        ),
      ))
      .limit(safeBatchSize);

    const pending = candidates.filter((row) => !seenIds.has(row.requestId));
    if (pending.length === 0) break;

    for (const row of pending) {
      seenIds.add(row.requestId);
      const upstreamType: UpstreamTypeForConsole = row.upstreamType === 'openai' ? 'openai' : 'anthropic';
      const existingFinalized = parseFinalizedSnapshot(row.costSnapshotJson);

      if (existingFinalized) {
        const activeCostUsd = existingFinalized.billing_mode === 'actual'
          ? existingFinalized.actual_cost
          : existingFinalized.list_cost;
        await db.update(consoleRequests)
          .set({
            costUsd: activeCostUsd,
            listCostUsd: existingFinalized.list_cost,
            actualCostUsd: existingFinalized.actual_cost,
          })
          .where(eq(consoleRequests.requestId, row.requestId));
        updated += 1;
        continue;
      }

      const models = getPricingModelCandidates(row.responseModel, row.requestModel);
      const resolved = resolveRowPricing(row.costPricingJson, row.routePrefix, models, overrides);
      const pricingModel = resolved?.model ?? models[0] ?? null;
      const policy = resolveChannelPricingPolicy(row.routePrefix, pricingModel ?? undefined, overrides);
      const usage = {
        input_tokens: normalizeNumber(row.inputTokens),
        output_tokens: normalizeNumber(row.outputTokens),
        cache_creation_input_tokens: normalizeNumber(row.cacheCreationInputTokens),
        cache_read_input_tokens: normalizeNumber(row.cacheReadInputTokens),
        cached_input_tokens: normalizeNumber(row.cachedInputTokens),
        ephemeral_5m_input_tokens: normalizeNumber(row.ephemeral5mInputTokens),
        ephemeral_1h_input_tokens: normalizeNumber(row.ephemeral1hInputTokens),
      };
      const snapshot = buildRequestCostSnapshot(
        usage,
        resolved?.pricing ?? null,
        policy,
        upstreamType,
        { pricingModel },
      );
      const activePricing = snapshot.billing_mode === 'actual'
        ? (snapshot.actual_pricing ?? snapshot.list_pricing ?? null)
        : (snapshot.list_pricing ?? null);
      const activeCostUsd = snapshot.billing_mode === 'actual' ? snapshot.actual_cost : snapshot.list_cost;

      await db.update(consoleRequests)
        .set({
          costPricingJson: serializeJson(activePricing),
          costSnapshotJson: serializeJson(snapshot),
          costUsd: activeCostUsd,
          listCostUsd: snapshot.list_cost,
          actualCostUsd: snapshot.actual_cost,
        })
        .where(eq(consoleRequests.requestId, row.requestId));
      updated += 1;
    }

    if (candidates.length < safeBatchSize) break;
  }

  return { updated };
}

export async function getConsoleGatewayStats(filters?: { route?: string; model?: string; client?: DetectedRequestKind; created_after?: number; created_before?: number }): Promise<ConsoleGatewayStats> {
  const usage = await buildUsageStats(filters);
  return usage.stats;
}

export async function getConsoleUsageStats(filters?: { route?: string; model?: string; client?: string; created_after?: number; created_before?: number }): Promise<ConsoleUsageStatsPayload> {
  return buildUsageStats(filters);
}

export async function clearConsoleRequests(): Promise<void> {
  try {
    assertConsoleClearAllowed();
    await db.delete(consoleRequests);
  } catch (error) {
    console.warn('[CONSOLE_DB_CLEAR_ERR]', error);
  }
}

export type ProviderHealthStatus = 'healthy' | 'degraded' | 'down' | 'no-data';

export async function getProviderHealthStatuses(): Promise<Record<string, ProviderHealthStatus>> {
  await consoleStoreReady;

  const oneHourAgo = Date.now() - 60 * 60 * 1000;

  const rows = await db.select({
    routePrefix: consoleRequests.routePrefix,
    total: count(),
    success: sql<number>`sum(CASE WHEN ${consoleRequests.responseStatus} >= 200 AND ${consoleRequests.responseStatus} < 400 THEN 1 ELSE 0 END)`,
  })
    .from(consoleRequests)
    .where(gte(consoleRequests.createdAt, oneHourAgo))
    .groupBy(consoleRequests.routePrefix);

  const result: Record<string, ProviderHealthStatus> = {};
  for (const row of rows) {
    const prefix = row.routePrefix;
    if (!prefix) continue;

    const total = Number(row.total);
    const success = Number(row.success);

    if (total === 0) {
      result[prefix] = 'no-data';
    } else if (success === total) {
      result[prefix] = 'healthy';
    } else if (success > 0) {
      result[prefix] = 'degraded';
    } else {
      result[prefix] = 'down';
    }
  }

  return result;
}

export interface ConsoleFilterOptions {
  routes: string[];
  models: string[];
  clients: { value: string; label: string }[];
}

export async function getConsoleFilterOptions(): Promise<ConsoleFilterOptions> {
  await consoleStoreReady;

  // 查询所有不同的 route_prefix
  const routeRows = await db
    .selectDistinct({ route: consoleRequests.routePrefix })
    .from(consoleRequests)
    .orderBy(consoleRequests.routePrefix);

  // 查询所有不同的 request_model (使用 model bucket)
  const modelRows = await db
    .selectDistinct({ model: getModelBucketExpression() })
    .from(consoleRequests)
    .orderBy(getModelBucketExpression());

  // 查询所有不同的 api_key_name（已使用 API Key 的请求）
  const keyNameRows = await db
    .selectDistinct({ apiKeyName: consoleRequests.apiKeyName })
    .from(consoleRequests)
    .where(isNotNull(consoleRequests.apiKeyName))
    .orderBy(consoleRequests.apiKeyName);

  // 检查是否存在匿名（无 API Key）请求
  const anonymousCount = await db
    .select({ count: sql<number>`count(*)` })
    .from(consoleRequests)
    .where(isNull(consoleRequests.apiKeyName));

  const hasAnonymous = Number(anonymousCount[0]?.count) > 0;

  const clients: ConsoleFilterOptions['clients'] = [];
  if (hasAnonymous) {
    clients.push({ value: '__anonymous__', label: '匿名' });
  }
  for (const row of keyNameRows) {
    if (row.apiKeyName) {
      clients.push({ value: row.apiKeyName, label: row.apiKeyName });
    }
  }

  return {
    routes: routeRows.map(row => row.route).filter(Boolean),
    models: modelRows.map(row => row.model).filter(Boolean),
    clients,
  };
}
