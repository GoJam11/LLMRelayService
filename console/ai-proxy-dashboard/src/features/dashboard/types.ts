export type ConsoleSession = {
  authenticated: boolean
  enabled: boolean
}

export type ConsoleSummary = {
  model?: string
  metadata_user_id?: string
  system_len?: number
  first_user_len?: number
  message_roles?: string[]
}

export type ConsoleResponseTiming = {
  first_chunk_latency_ms?: number | null
  first_token_latency_ms?: number | null
  duration_ms?: number | null
  generation_duration_ms?: number | null
  response_body_bytes?: number | null
  has_streaming_content?: boolean
}

export type ConsoleModelPricing = {
  input: number
  output: number
  cache_read?: number
  cache_write?: number
}

export type PricingBillingMode = "list" | "actual"
export type ModelPricingBillingMode = "inherit" | PricingBillingMode
export type CostViewMode = "configured" | "list" | "actual"
export type ActualCostSource = "upstream" | "model_actual_override" | "multiplier" | "list_fallback"

export type ProviderPricingConfig = {
  billingMode?: PricingBillingMode
  discountMultiplier?: number
  preferUpstreamCost?: boolean
}

export type ModelMetadataOverride = {
  context?: number
  pricing?: ConsoleModelPricing
  billingMode?: ModelPricingBillingMode
  discountMultiplier?: number
  actualPricing?: ConsoleModelPricing
  updatedAt: number
}

export type ParameterMergeMode = "default" | "override"

export type UpdateModelMetadataPayload = {
  context?: number | null
  pricing?: Partial<ConsoleModelPricing> | null
  billingMode?: ModelPricingBillingMode | null
  discountMultiplier?: number | null
  actualPricing?: Partial<ConsoleModelPricing> | null
  protocols?: Array<"openai" | "anthropic"> | null
  defaultParams?: Record<string, unknown> | null
  paramMode?: ParameterMergeMode | null
}

export type ConsoleCostBreakdown = {
  upstream_type: "anthropic" | "openai"
  uncached_input_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cache_write_5m_tokens?: number
  cache_write_1h_tokens?: number
  input_cost: number
  output_cost: number
  cache_read_cost: number
  cache_write_cost: number
  total_cost: number
  /** 实际计费用的缓存单价；上游未提供缓存价时是按 input 推导的兜底价。 */
  cache_read_price?: number
  cache_write_5m_price?: number
  cache_write_1h_price?: number
  cache_pricing_derived?: boolean
}

export type ConsoleResponseUsage = {
  model?: string
  stop_reason?: string
  input_tokens?: number
  uncached_input_tokens?: number
  output_tokens?: number
  total_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
  cached_input_tokens?: number
  reasoning_output_tokens?: number
  total_input_tokens?: number
  total_output_tokens?: number
  total_cache_creation_tokens?: number
  total_cache_read_tokens?: number
  cost?: number
  cost_breakdown?: ConsoleCostBreakdown
  cost_pricing?: ConsoleModelPricing
  /** 实际取价用的模型 ID，响应模型没有价格时会回退到请求模型。 */
  cost_pricing_model?: string
  cost_billing_mode?: PricingBillingMode
  cost_configured_mode?: PricingBillingMode
  cost_actual_source?: ActualCostSource
  cost_list?: number
  cost_actual?: number
  cost_discount_multiplier?: number | null
  estimated?: boolean
}

export type ConsoleAnalysis = {
  cache_state: string
  summary: string
}

export type ConsoleRequestListItem = {
  request_id: string
  created_at: number
  route_prefix: string
  upstream_type: string
  source_request_type?: string | null
  client_label?: string
  api_key_id?: string | null
  api_key_name?: string | null
  path: string
  target_url: string
  request_model: string
  response_status: number | null
  response_status_text: string
  response_payload_truncated: boolean
  response_payload_truncation_reason: string | null
  response_timing: ConsoleResponseTiming
  response_usage: ConsoleResponseUsage
  forwarded_summary: ConsoleSummary | null
  analysis: ConsoleAnalysis
  failover_from: string | null
  failover_chain: string[]
  original_route_prefix: string | null
  original_request_model: string | null
  failover_reason: string | null
  retry_attempt: number
}

export type RequestDetailPreviewMeta = {
  is_preview: boolean
  omitted_base64_count: number
  omitted_base64_bytes: number
  original_payload_bytes: number
  forwarded_payload_bytes: number
  response_payload_bytes: number
  any_payload_omitted: boolean
}

export type ConsoleRequestDetail = {
  record: any
  previous: any
  analysis: ConsoleAnalysis
  source_request_type?: string | null
  client_label?: string
  api_key_id?: string | null
  api_key_name?: string | null
  preview_meta?: RequestDetailPreviewMeta
}

export type ConsoleStatsBucket = {
  key: string
  label: string
  requests: number
  errors: number
  cache_hits: number
  cache_creates: number
  total_input_tokens?: number
  total_output_tokens?: number
  total_cache_creation_tokens?: number
  total_cache_read_tokens?: number
  total_cached_input_tokens?: number
  total_reasoning_output_tokens?: number
  total_tokens: number
  total_cost: number
  total_list_cost?: number
  total_actual_cost?: number
  total_cost_savings?: number
  avg_first_chunk_ms?: number | null
  avg_first_token_ms: number | null
  avg_duration_ms?: number | null
  last_seen_at: number
}

export type ConsoleStats = {
  routes: ConsoleStatsBucket[]
  models: ConsoleStatsBucket[]
  clients: ConsoleStatsBucket[]
}

export type ConsoleUsageFilterOption = {
  value: string
  label: string
}

export type ConsoleUsageFilters = {
  routes: ConsoleUsageFilterOption[]
  models: ConsoleUsageFilterOption[]
  clients: ConsoleUsageFilterOption[]
}

export type ConsoleUsageOverview = {
  total: number
  cache_hits: number
  cache_creates: number
  cache_misses: number
  errors: number
  failovers: number
  hit_rate: number
  total_input_tokens: number
  total_output_tokens: number
  total_cache_creation_tokens: number
  total_cache_read_tokens: number
  total_cached_input_tokens: number
  total_reasoning_output_tokens: number
  total_tokens: number
  total_cost: number
  total_list_cost?: number
  total_actual_cost?: number
  cost_mode?: CostViewMode
  total_cost_savings?: number
  estimated_savings?: number
  total_input_cost: number
  total_output_cost: number
  total_cache_read_cost: number
  total_cache_write_cost: number
  avg_first_chunk_ms: number | null
  avg_first_token_ms: number | null
  avg_duration_ms: number | null
  avg_generation_ms: number | null
  storage_backend: "postgresql"
  retention_max_records: number
}

export type ConsoleUsageTimeSeriesPoint = {
  bucket_start: number
  bucket_label: string
  requests: number
  total_tokens: number
  total_cost: number
  cost_savings?: number
  cache_hits?: number
  errors: number
}

export type DateRangePreset =
  | "1h"
  | "24h"
  | "72h"
  | "7d"
  | "30d"
  | "today"
  | "yesterday"
  | "this_month"
  | "all"
  | "custom"

export type DateRangeValue = {
  preset: DateRangePreset
  from?: number
  to?: number
}

export type ConsoleUsageStatsPayload = {
  overview: ConsoleUsageOverview
  stats: ConsoleStats
  filters: ConsoleUsageFilters
  timeseries: ConsoleUsageTimeSeriesPoint[]
}

export type ConsoleDashboardPayload = {
  overview: any
  stats: ConsoleStats
  requests: ConsoleRequestListItem[]
}

export type ConsoleRequestListPayload = {
  requests: ConsoleRequestListItem[]
  total?: number
  offset?: number
}

export type RequestSortKey =
  | "created_at"
  | "response_status"
  | "tokens"

export type SortDirection = "asc" | "desc"

export type ProviderModelInfo = {
  model: string
  context?: number
  protocols?: Array<"openai" | "anthropic">
  defaultParams?: Record<string, unknown>
  paramMode?: ParameterMergeMode
  [key: string]: unknown
}

export type ProviderProtocolEndpoint = {
  type: "anthropic" | "openai"
  targetBaseUrl: string
  authHeader?: "x-api-key" | "authorization"
}

export type BuiltinProviderEndpoint = {
  type: "anthropic" | "openai"
  baseUrl: string
  matchBaseUrls?: string[]
  defaultAuthHeader: "x-api-key" | "authorization"
}

export type ProviderAuthInfo = {
  header: "x-api-key" | "authorization"
  configured: boolean
  value?: string
}

export type OpenAiResponsesMode = "native" | "chat_compat" | "disabled"
export type RoutingVisibility = "direct" | "explicit_only"
export type ProviderChannelKind = "builtin" | "custom"

export type BuiltinProviderDefinition = {
  id: string
  label: string
  type: "anthropic" | "openai"
  baseUrl: string
  matchBaseUrls?: string[]
  suggestedName: string
  defaultAuthHeader: "x-api-key" | "authorization"
  defaultAutoSyncModels?: boolean
  iconText: string
  iconBg: string
  iconFg: string
  capabilities: {
    quota: boolean
    claudeCodeCompat?: boolean
    upstreamCostReporting?: boolean
  }
  endpoints: BuiltinProviderEndpoint[]
}

export type ProviderQuotaWindow = {
  id: string
  period: "5h" | "daily" | "weekly" | "monthly" | "balance" | "other"
  label: string
  unit: "usd" | "tokens" | "requests" | "credits"
  limit: number | null
  used: number | null
  remaining: number | null
  remainingPercent: number | null
  usedPercent: number | null
  startedAt: string | null
  resetsAt: string | null
  status: "active" | "idle" | "exhausted" | "available"
}

export type ProviderBalanceBreakdownItem = {
  currency: string
  total: number
  granted: number | null
  toppedUp: number | null
}

export type ProviderQuotaSnapshot = {
  channelName: string
  builtinProvider: string
  builtinProviderLabel: string
  currency: string
  balance: number | null
  totalUsed: number | null
  planName?: string
  isAvailable?: boolean
  balanceBreakdown?: ProviderBalanceBreakdownItem[]
  windows: ProviderQuotaWindow[]
  fetchedAt: number
  cached: boolean
  raw?: unknown
}

export type ProviderInfo = {
  channelName: string
  type: "anthropic" | "openai"
  targetBaseUrl: string
  endpoints?: ProviderProtocolEndpoint[]
  systemPrompt: string | null
  priority: number
  enabled: boolean
  routingVisibility: RoutingVisibility
  models: ProviderModelInfo[]
  auth: ProviderAuthInfo | null
  responsesMode?: OpenAiResponsesMode
  extraFields: Record<string, unknown> | null
  pricingConfig?: {
    billingMode: PricingBillingMode
    discountMultiplier: number
    preferUpstreamCost: boolean
  }
  providerUuid: string
  channelKind?: ProviderChannelKind
  builtinProvider?: string | null
  builtinProviderLabel?: string | null
  supportsQuota?: boolean
  autoSyncModels?: boolean
  claudeCodeCompat?: boolean
  healthStatus?: "healthy" | "degraded" | "down" | "no-data"
}

export type ConsoleProvidersPayload = {
  providers: ProviderInfo[]
}

export type ProviderMutationPayload = {
  channelName?: string
  builtinProvider?: string | null
  type?: "anthropic" | "openai"
  targetBaseUrl?: string
  endpoints?: ProviderProtocolEndpoint[] | null
  systemPrompt?: string | null
  models?: Array<string | ProviderModelInfo> | null
  priority?: number
  routingVisibility?: RoutingVisibility | null
  auth?: {
    header?: "x-api-key" | "authorization"
    value?: string
  } | null
  responsesMode?: OpenAiResponsesMode | null
  extraFields?: Record<string, unknown> | null
  pricingConfig?: ProviderPricingConfig | null
  autoSyncModels?: boolean
  claudeCodeCompat?: boolean
  enabled?: boolean
}

export type ManagedApiKey = {
  id: string
  name: string
  prefix: string
  created_at: number
  last_used_at: number | null
  allowed_models: string[]
  cost_quota: number | null
  cost_used: number
  cost_remaining: number | null
  quota_exhausted: boolean
}

export type ConsoleKeysPayload = {
  keys: ManagedApiKey[]
}

export type ConsoleCreateKeyPayload = {
  key: string
  record: ManagedApiKey
}

export type ManagedApiKeyDetail = ManagedApiKey & {
  key: string
}

export type TestProviderResult = {
  status: "ok" | "error"
  statusCode: number
  message: string
  latencyMs?: number
  model?: string
  rawResponse?: unknown
}

export type GatewayModel = {
  id: string
  channelName: string
  type: "anthropic" | "openai"
  protocols?: Array<"openai" | "anthropic">
  channelProtocols?: Array<"openai" | "anthropic">
  explicitProtocols?: Array<"openai" | "anthropic">
  defaultParams?: Record<string, unknown>
  paramMode?: ParameterMergeMode
  context?: number
  pricing?: ConsoleModelPricing
  listPricing?: ConsoleModelPricing
  actualPricing?: ConsoleModelPricing
  effectiveBillingMode?: PricingBillingMode
  channelBillingMode?: PricingBillingMode
  effectiveDiscountMultiplier?: number
  channelDiscountMultiplier?: number
  preferUpstreamCost?: boolean
  actualSource?: ActualCostSource
  override?: ModelMetadataOverride
}

export type ConsoleModelsPayload = {
  items?: GatewayModel[]
  openai: GatewayModel[]
  anthropic: GatewayModel[]
}

export type ModelAliasTarget = {
  provider: string
  model: string
  params?: Record<string, unknown>
  paramMode?: ParameterMergeMode
}

export type ModelAlias = {
  id: number
  alias: string
  provider: string
  model: string
  targets: ModelAliasTarget[]
  description: string | null
  visible: boolean
  enabled: boolean
  returnRealModel: boolean
  createdAt: number
  updatedAt: number
}

export type ModelAliasesPayload = {
  aliases: ModelAlias[]
}

export type ModelAliasMutationPayload = {
  alias?: string
  provider?: string
  model?: string
  targets?: ModelAliasTarget[]
  description?: string | null
  visible?: boolean
  enabled?: boolean
  returnRealModel?: boolean
}

export type TimeoutLimit = {
  minMs: number
  maxMs: number
  allowZero?: boolean
}

export type GatewayTimeoutSettings = {
  defaultFirstByteTimeoutMs: number
  streamFirstByteTimeoutMs: number
  imageFirstByteTimeoutMs: number
  responseIdleTimeoutMs: number
}

export type GatewaySettingsRuntimeInfo = {
  retentionMaxRecords: number
  corsAllowOrigin: string
  corsEnabled: boolean
}

export type GatewayTimeoutSettingsPayload = GatewayTimeoutSettings & {
  ok: boolean
  defaults: GatewayTimeoutSettings
  limits: {
    firstByte: TimeoutLimit
    responseIdle: TimeoutLimit
  }
  updatedAt: number | null
  runtime?: GatewaySettingsRuntimeInfo
}

export type ModelFallbackMode = "disabled" | "same_model" | "any_model"

export type CustomModelFallbackRule = {
  model: string
  fallbacks: string[]
}

export type GatewayFailoverPolicy = {
  enabled: boolean
  retryAttempts: number
  modelFallbackMode: ModelFallbackMode
  maxFallbackAttempts: number
  customModelFallbacks: CustomModelFallbackRule[]
  retryOnTimeout: boolean
  retryOnNetworkError: boolean
  retryOnStatusCodes: number[]
  retryOnStatusRanges: Array<"5xx">
}

export type GatewayFailoverPolicyPayload = GatewayFailoverPolicy & {
  ok: boolean
  defaults: GatewayFailoverPolicy
  limits: {
    retryAttempts: { min: number; max: number }
    maxFallbackAttempts: { min: number; max: number }
    customModelFallbackRules: { min: number; max: number }
    customModelFallbacksPerRule: { min: number; max: number }
  }
  updatedAt: number | null
}

export type RequestDetailStorageLimit = {
  minBytes: number
  minPositiveBytes: number
  maxBytes: number
  allowZero: true
  minRecords: number
  minPositiveRecords: number
  maxRecords: number
  allowZeroRecords: true
}

export type RequestDetailStorageUsage = {
  currentDetailBytes: number
  rowsWithDetails: number
  totalRows: number
  tableTotalBytes: number | null
}

export type RequestDetailStorageSettings = {
  maxDetailBytes: number
  maxRecords: number
}

export type RequestDetailStorageSettingsPayload = RequestDetailStorageSettings & {
  ok: boolean
  defaults: RequestDetailStorageSettings
  limits: RequestDetailStorageLimit
  updatedAt: number | null
  usage?: RequestDetailStorageUsage
}

export type RequestDetailPrunePayload = {
  ok: boolean
  prunedRows: number
  deletedRecords: number
  freedBytes: number
  remainingBytes: number
  usage: RequestDetailStorageUsage
}

export type GatewayCorsSettings = {
  enabled: boolean
  allowOrigin: string
}

export type GatewayCorsSettingsPayload = GatewayCorsSettings & {
  ok: boolean
  defaults: GatewayCorsSettings
  updatedAt: number | null
}
