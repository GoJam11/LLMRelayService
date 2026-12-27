import { loadCatalogFromDb, saveCatalogToDb, type ModelPricing } from './catalog-db';
import { fetchModelsDevData } from './model-catalog';

export type { ModelPricing } from './catalog-db';

export type PricingUsageUpstreamType = 'anthropic' | 'openai';

/** 渠道/模型配置的计费方式：正价（API 正价）或 实际价（渠道实际折扣/实报）。 */
export type PricingBillingMode = 'list' | 'actual';

/** 模型级计费方式覆盖，支持 inherit 继承所属渠道默认值。 */
export type ModelPricingBillingMode = 'inherit' | PricingBillingMode;

/** 看板/API 统计视角：按渠道配置 / 全正价 / 全实际价。 */
export type CostViewMode = 'configured' | 'list' | 'actual';

/** 渠道实际成本的来源。 */
export type ActualCostSource = 'upstream' | 'model_actual_override' | 'multiplier' | 'list_fallback';

/** 渠道级计费配置（持久化于 console_providers.pricing_config_json）。 */
export interface ProviderPricingConfig {
  billingMode?: PricingBillingMode;
  discountMultiplier?: number;
  preferUpstreamCost?: boolean;
}

/** 渠道/模型级计费覆盖（持久化于 model_metadata_overrides.pricing_config_json）。 */
export interface ModelPricingOverrideConfig {
  billingMode?: ModelPricingBillingMode;
  discountMultiplier?: number;
  actualPricing?: ModelPricing;
}

export interface EffectivePricingPolicy {
  billingMode: PricingBillingMode;
  discountMultiplier: number;
  preferUpstreamCost: boolean;
  actualPricingOverride: ModelPricing | null;
}

export interface RequestCostSnapshot {
  /**
   * `false` while the request is in flight (captured at dispatch time by `saveConsoleRequest`).
   * `true` (or omitted on older snapshots) once `saveConsoleResponse` freezes final costs.
   */
  finalized?: boolean;
  /** The model ID whose pricing applied at request time, so reads never consult live tables for labels. */
  pricing_model?: string | null;
  billing_mode: PricingBillingMode;
  prefer_upstream_cost?: boolean;
  actual_pricing_override?: ModelPricing | null;
  list_pricing?: ModelPricing | null;
  actual_pricing?: ModelPricing | null;
  discount_multiplier?: number | null;
  upstream_market_cost?: number | null;
  upstream_actual_cost?: number | null;
  list_cost: number;
  actual_cost: number;
  actual_source: ActualCostSource;
}

/**
 * Freeze pricing policy and unit prices when a request is dispatched, so any edits made
 * to model prices, discount multipliers, or billing mode while the request is in flight
 * (or after it completes) cannot alter this request's billed cost.
 */
export function buildPendingRequestCostSnapshot(
  listPricing: ModelPricing | null | undefined,
  policy: EffectivePricingPolicy,
  pricingModel?: string | null,
): RequestCostSnapshot {
  const normalizedListPricing = listPricing ?? null;
  const dual = computeDualPricingForModel(normalizedListPricing, policy);
  return {
    finalized: false,
    pricing_model: pricingModel ?? null,
    billing_mode: policy.billingMode,
    prefer_upstream_cost: policy.preferUpstreamCost,
    actual_pricing_override: policy.actualPricingOverride,
    list_pricing: normalizedListPricing,
    actual_pricing: dual.actualPricing,
    discount_multiplier: policy.discountMultiplier,
    upstream_market_cost: null,
    upstream_actual_cost: null,
    list_cost: 0,
    actual_cost: 0,
    actual_source: dual.actualSource,
  };
}

export interface EvaluatedRowCost {
  cost: number;
  list_cost: number;
  actual_cost: number;
  billing_mode: PricingBillingMode;
  configured_billing_mode: PricingBillingMode;
  actual_source: ActualCostSource;
  discount_multiplier: number | null;
  pricing: ModelPricing | null;
  breakdown: CostBreakdown;
}

export function normalizeCostViewMode(value: unknown): CostViewMode {
  if (value === 'list' || value === 'actual' || value === 'configured') {
    return value;
  }
  return 'configured';
}

export function scaleModelPricing(pricing: ModelPricing, multiplier: number): ModelPricing {
  const safeMultiplier = Number.isFinite(multiplier) && multiplier >= 0 ? multiplier : 1;
  return {
    input: pricing.input * safeMultiplier,
    output: pricing.output * safeMultiplier,
    ...(pricing.cache_read != null ? { cache_read: pricing.cache_read * safeMultiplier } : {}),
    ...(pricing.cache_write != null ? { cache_write: pricing.cache_write * safeMultiplier } : {}),
  };
}

export function resolveEffectivePricingPolicy(
  channelConfig?: ProviderPricingConfig | null,
  modelOverride?: ModelPricingOverrideConfig | null,
  defaults?: { preferUpstreamCost?: boolean },
): EffectivePricingPolicy {
  const billingMode: PricingBillingMode =
    modelOverride?.billingMode === 'list' || modelOverride?.billingMode === 'actual'
      ? modelOverride.billingMode
      : (channelConfig?.billingMode === 'actual' ? 'actual' : 'list');
  const rawMultiplier = modelOverride?.discountMultiplier ?? channelConfig?.discountMultiplier ?? 1;
  const discountMultiplier = Number.isFinite(rawMultiplier) && rawMultiplier >= 0 ? rawMultiplier : 1;
  const preferUpstreamCost = channelConfig?.preferUpstreamCost ?? defaults?.preferUpstreamCost ?? false;
  const actualPricingOverride = modelOverride?.actualPricing ?? null;

  return {
    billingMode,
    discountMultiplier,
    preferUpstreamCost,
    actualPricingOverride,
  };
}

export function computeDualPricingForModel(
  listPricing: ModelPricing | null,
  policy: EffectivePricingPolicy,
): {
  listPricing: ModelPricing | null;
  actualPricing: ModelPricing | null;
  effectivePricing: ModelPricing | null;
  effectiveBillingMode: PricingBillingMode;
  effectiveDiscountMultiplier: number;
  actualSource: ActualCostSource;
} {
  let actualPricing: ModelPricing | null = listPricing;
  let actualSource: ActualCostSource = 'list_fallback';

  if (policy.actualPricingOverride) {
    actualPricing = policy.actualPricingOverride;
    actualSource = 'model_actual_override';
  } else if (listPricing && policy.discountMultiplier !== 1) {
    actualPricing = scaleModelPricing(listPricing, policy.discountMultiplier);
    actualSource = 'multiplier';
  } else if (policy.preferUpstreamCost) {
    actualSource = 'upstream';
  }

  const effectivePricing = policy.billingMode === 'actual'
    ? (actualPricing ?? listPricing)
    : listPricing;

  return {
    listPricing,
    actualPricing,
    effectivePricing,
    effectiveBillingMode: policy.billingMode,
    effectiveDiscountMultiplier: policy.discountMultiplier,
    actualSource,
  };
}

export function buildRequestCostSnapshot(
  usage: PricingUsage,
  listPricing: ModelPricing | null | undefined,
  policy: EffectivePricingPolicy,
  upstreamType: PricingUsageUpstreamType,
  options?: { pricingModel?: string | null },
): RequestCostSnapshot {
  const normalizedListPricing = listPricing ?? null;
  const listBreakdown = calculateCostWithPricing(usage, normalizedListPricing, upstreamType);
  const upstreamMarketCost =
    typeof usage.upstream_market_cost === 'number' && Number.isFinite(usage.upstream_market_cost) && usage.upstream_market_cost >= 0
      ? usage.upstream_market_cost
      : null;
  const upstreamActualCost =
    typeof usage.upstream_cost === 'number' && Number.isFinite(usage.upstream_cost) && usage.upstream_cost >= 0
      ? usage.upstream_cost
      : null;

  const listCost = normalizedListPricing ? listBreakdown.total_cost : (upstreamMarketCost ?? 0);

  let actualPricing: ModelPricing | null = normalizedListPricing;
  let actualCost = listCost;
  let actualSource: ActualCostSource = 'list_fallback';
  let effectiveMultiplier: number | null = policy.discountMultiplier;

  if (policy.preferUpstreamCost && upstreamActualCost != null) {
    actualCost = upstreamActualCost;
    actualSource = 'upstream';
    if (normalizedListPricing && listCost > 0) {
      const derivedRatio = upstreamActualCost / listCost;
      actualPricing = scaleModelPricing(normalizedListPricing, derivedRatio);
      effectiveMultiplier = Number(derivedRatio.toFixed(6));
    } else if (policy.actualPricingOverride) {
      actualPricing = policy.actualPricingOverride;
    } else if (normalizedListPricing) {
      actualPricing = scaleModelPricing(normalizedListPricing, policy.discountMultiplier);
    } else {
      actualPricing = null;
    }
  } else if (policy.actualPricingOverride) {
    actualPricing = policy.actualPricingOverride;
    actualCost = calculateCostWithPricing(usage, actualPricing, upstreamType).total_cost;
    actualSource = 'model_actual_override';
    effectiveMultiplier = listCost > 0 ? Number((actualCost / listCost).toFixed(6)) : null;
  } else if (normalizedListPricing && policy.discountMultiplier !== 1) {
    actualPricing = scaleModelPricing(normalizedListPricing, policy.discountMultiplier);
    actualCost = calculateCostWithPricing(usage, actualPricing, upstreamType).total_cost;
    actualSource = 'multiplier';
    effectiveMultiplier = policy.discountMultiplier;
  } else if (!normalizedListPricing && upstreamActualCost != null) {
    actualPricing = null;
    actualCost = upstreamActualCost;
    actualSource = 'upstream';
    effectiveMultiplier = upstreamMarketCost && upstreamMarketCost > 0
      ? Number((upstreamActualCost / upstreamMarketCost).toFixed(6))
      : null;
  } else {
    actualPricing = normalizedListPricing;
    actualCost = listCost;
    actualSource = 'list_fallback';
    effectiveMultiplier = 1;
  }

  return {
    finalized: true,
    ...(options?.pricingModel !== undefined ? { pricing_model: options.pricingModel } : {}),
    billing_mode: policy.billingMode,
    prefer_upstream_cost: policy.preferUpstreamCost,
    ...(policy.actualPricingOverride ? { actual_pricing_override: policy.actualPricingOverride } : {}),
    list_pricing: normalizedListPricing,
    actual_pricing: actualPricing,
    discount_multiplier: effectiveMultiplier,
    upstream_market_cost: upstreamMarketCost,
    upstream_actual_cost: upstreamActualCost,
    list_cost: listCost,
    actual_cost: actualCost,
    actual_source: actualSource,
  };
}

export function evaluateRowCost(
  usage: PricingUsage,
  upstreamType: PricingUsageUpstreamType,
  viewMode: CostViewMode,
  snapshot: RequestCostSnapshot | null,
  fallbackListPricing: ModelPricing | null | undefined,
  fallbackPolicy: EffectivePricingPolicy,
): EvaluatedRowCost {
  const snap = snapshot ?? buildRequestCostSnapshot(usage, fallbackListPricing, fallbackPolicy, upstreamType);
  const effectiveMode: PricingBillingMode = viewMode === 'configured' ? snap.billing_mode : viewMode;
  const targetCost = effectiveMode === 'actual' ? snap.actual_cost : snap.list_cost;
  const selectedPricing = effectiveMode === 'actual'
    ? (snap.actual_pricing ?? snap.list_pricing ?? null)
    : (snap.list_pricing ?? null);

  let breakdown = calculateCostWithPricing(usage, selectedPricing, upstreamType);
  if (Math.abs(breakdown.total_cost - targetCost) > 1e-12) {
    if (breakdown.total_cost > 0 && targetCost >= 0) {
      const ratio = targetCost / breakdown.total_cost;
      breakdown = {
        ...breakdown,
        input_cost: breakdown.input_cost * ratio,
        output_cost: breakdown.output_cost * ratio,
        cache_read_cost: breakdown.cache_read_cost * ratio,
        cache_write_cost: breakdown.cache_write_cost * ratio,
        total_cost: targetCost,
      };
    } else {
      breakdown = {
        ...breakdown,
        total_cost: targetCost,
      };
    }
  }

  return {
    cost: targetCost,
    list_cost: snap.list_cost,
    actual_cost: snap.actual_cost,
    billing_mode: effectiveMode,
    configured_billing_mode: snap.billing_mode,
    actual_source: snap.actual_source,
    discount_multiplier: snap.discount_multiplier ?? null,
    pricing: selectedPricing,
    breakdown,
  };
}

interface PricingUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cached_input_tokens?: number;
  /** Anthropic 缓存写入按 TTL 分档计费，上游会在 `cache_creation` 里拆出 5m / 1h。 */
  ephemeral_5m_input_tokens?: number;
  ephemeral_1h_input_tokens?: number;
  /** 上游响应直接上报的实际计费金额（USD），如 Vercel AI Gateway 的 `gateway_cost` / `cost`。 */
  upstream_cost?: number;
  /** 上游响应直接上报的 API 正价参考金额（USD），如 Vercel AI Gateway 的 `market_cost`。 */
  upstream_market_cost?: number;
}

/**
 * 缓存价格缺失时的兜底比例（相对 input 单价）。
 *
 * models.dev 上很多条目只填了 input/output，没有 cache_read/cache_write；如果直接按 0 计费，
 * 缓存命中率高的会话（cache_read 几万 token、input 只有个位数）算出来的成本会趋近 0。
 * Anthropic 官方定价长期稳定为：cache read = 0.1x input，5m cache write = 1.25x input，
 * 1h cache write = 2x input；OpenAI 的 cached input 同样是 0.1x input，且不额外收缓存写入费。
 */
const ANTHROPIC_CACHE_READ_RATIO = 0.1;
const ANTHROPIC_CACHE_WRITE_5M_RATIO = 1.25;
const ANTHROPIC_CACHE_WRITE_1H_RATIO = 2;
const OPENAI_CACHE_READ_RATIO = 0.1;

export interface EffectiveCachePricing {
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
  /** 是否使用了按 input 单价推导的兜底价格（上游没给缓存价）。 */
  derived: boolean;
}

/**
 * 解析出实际用于计费的缓存单价：优先用上游/自定义价格，缺失时按官方比例从 input 单价推导。
 */
export function resolveEffectiveCachePricing(
  pricing: ModelPricing,
  upstreamType: PricingUsageUpstreamType,
): EffectiveCachePricing {
  const readRatio = upstreamType === 'openai' ? OPENAI_CACHE_READ_RATIO : ANTHROPIC_CACHE_READ_RATIO;
  const cacheRead = pricing.cache_read ?? pricing.input * readRatio;

  if (upstreamType === 'openai') {
    // OpenAI 不对缓存写入单独收费，命中前的 prompt 按普通 input 计价。
    const cacheWrite = pricing.cache_write ?? 0;
    return {
      cache_read: cacheRead,
      cache_write_5m: cacheWrite,
      cache_write_1h: cacheWrite,
      derived: pricing.cache_read == null,
    };
  }

  const cacheWrite5m = pricing.cache_write ?? pricing.input * ANTHROPIC_CACHE_WRITE_5M_RATIO;
  // 有 5m 价格时按官方比例换算 1h（2x input / 1.25x input），避免 1h 缓存被低估 1.6 倍。
  const cacheWrite1h = pricing.cache_write != null
    ? pricing.cache_write * (ANTHROPIC_CACHE_WRITE_1H_RATIO / ANTHROPIC_CACHE_WRITE_5M_RATIO)
    : pricing.input * ANTHROPIC_CACHE_WRITE_1H_RATIO;

  return {
    cache_read: cacheRead,
    cache_write_5m: cacheWrite5m,
    cache_write_1h: cacheWrite1h,
    derived: pricing.cache_read == null || pricing.cache_write == null,
  };
}

let pricingCache: Map<string, ModelPricing> | null = null;
let cacheTimestamp = 0;
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

async function fetchModelsDevPricing(): Promise<Map<string, ModelPricing>> {
  const now = Date.now();
  if (pricingCache && now - cacheTimestamp < CACHE_TTL) {
    return pricingCache;
  }

  // Try loading from DB first
  if (!pricingCache) {
    const { pricingMap, fetchedAt } = await loadCatalogFromDb();
    if (pricingMap.size > 0 && now - fetchedAt < CACHE_TTL) {
      pricingCache = pricingMap;
      cacheTimestamp = fetchedAt;
      return pricingCache;
    }
  }

  // Fetch from network (shared with model-catalog to avoid double request)
  const result = await fetchModelsDevData();
  if (result) {
    pricingCache = result.pricingMap;
    cacheTimestamp = now;
    // DB persistence is handled by model-catalog side
    saveCatalogToDb(result.contextMap, result.pricingMap, result.reasoningMap, now).catch(() => {});
    console.log(`[pricing] Loaded ${result.pricingMap.size} model prices from Models.dev`);
  }

  return pricingCache || new Map();
}

export function getModelPricing(modelId: string): ModelPricing | null {
  if (!pricingCache) return null;
  return pricingCache.get(modelId) || null;
}

export function calculateCostWithPricing(
  usage: PricingUsage,
  pricing: ModelPricing | null | undefined,
  upstreamType?: PricingUsageUpstreamType,
): CostBreakdown {
  const {
    upstream_type,
    uncached_input_tokens,
    cache_read_tokens,
    cache_write_tokens,
    cache_write_5m_tokens,
    cache_write_1h_tokens,
  } = getCostTokenBuckets(usage, upstreamType);
  const outputTokens = usage.output_tokens ?? 0;

  if (!pricing) {
    return {
      upstream_type,
      uncached_input_tokens,
      cache_read_tokens,
      cache_write_tokens,
      cache_write_5m_tokens,
      cache_write_1h_tokens,
      input_cost: 0,
      output_cost: 0,
      cache_read_cost: 0,
      cache_write_cost: 0,
      total_cost: 0,
      cache_read_price: 0,
      cache_write_5m_price: 0,
      cache_write_1h_price: 0,
      cache_pricing_derived: false,
    };
  }

  const cachePricing = resolveEffectiveCachePricing(pricing, upstream_type);
  const inputCost = (uncached_input_tokens / 1_000_000) * pricing.input;
  const outputCost = (outputTokens / 1_000_000) * pricing.output;
  const cacheReadCost = (cache_read_tokens / 1_000_000) * cachePricing.cache_read;
  const cacheWriteCost = (cache_write_5m_tokens / 1_000_000) * cachePricing.cache_write_5m
    + (cache_write_1h_tokens / 1_000_000) * cachePricing.cache_write_1h;

  return {
    upstream_type,
    uncached_input_tokens,
    cache_read_tokens,
    cache_write_tokens,
    cache_write_5m_tokens,
    cache_write_1h_tokens,
    input_cost: inputCost,
    output_cost: outputCost,
    cache_read_cost: cacheReadCost,
    cache_write_cost: cacheWriteCost,
    total_cost: inputCost + outputCost + cacheReadCost + cacheWriteCost,
    cache_read_price: cachePricing.cache_read,
    cache_write_5m_price: cachePricing.cache_write_5m,
    cache_write_1h_price: cachePricing.cache_write_1h,
    cache_pricing_derived: cachePricing.derived,
  };
}

export async function ensurePricingLoaded(): Promise<void> {
  await fetchModelsDevPricing();
}

export function __setPricingCacheForTests(pricing: Map<string, ModelPricing> | null): void {
  pricingCache = pricing;
  cacheTimestamp = Date.now();
}

export function __resetPricingCacheForTests(): void {
  pricingCache = null;
  cacheTimestamp = 0;
}

export interface CostBreakdown {
  upstream_type: PricingUsageUpstreamType;
  uncached_input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  /** cache_write_tokens 按 TTL 的拆分，未上报拆分时全部计入 5m 档。 */
  cache_write_5m_tokens: number;
  cache_write_1h_tokens: number;
  input_cost: number;
  output_cost: number;
  cache_read_cost: number;
  cache_write_cost: number;
  total_cost: number;
  /** 实际用于计费的缓存单价（USD / 1M tokens），可能是上游价格或按 input 推导的兜底价。 */
  cache_read_price: number;
  cache_write_5m_price: number;
  cache_write_1h_price: number;
  /** 缓存单价来自按 input 推导的兜底值，而非上游/自定义价格。 */
  cache_pricing_derived: boolean;
}

function inferPricingUsageUpstreamType(usage: PricingUsage): PricingUsageUpstreamType {
  if ((usage.cache_creation_input_tokens ?? 0) > 0) return 'anthropic';
  if ((usage.cache_read_input_tokens ?? 0) > 0) return 'anthropic';
  if ((usage.cached_input_tokens ?? 0) > 0) return 'openai';
  return 'anthropic';
}

function getCostTokenBuckets(
  usage: PricingUsage,
  upstreamType?: PricingUsageUpstreamType,
): {
  upstream_type: PricingUsageUpstreamType;
  uncached_input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cache_write_5m_tokens: number;
  cache_write_1h_tokens: number;
} {
  const resolvedUpstreamType = upstreamType ?? inferPricingUsageUpstreamType(usage);
  const inputTokens = usage.input_tokens ?? 0;

  if (resolvedUpstreamType === 'openai') {
    const cachedInputTokens = usage.cached_input_tokens ?? 0;
    return {
      upstream_type: resolvedUpstreamType,
      uncached_input_tokens: Math.max(inputTokens - cachedInputTokens, 0),
      cache_read_tokens: cachedInputTokens,
      cache_write_tokens: 0,
      cache_write_5m_tokens: 0,
      cache_write_1h_tokens: 0,
    };
  }

  const ephemeral5m = usage.ephemeral_5m_input_tokens ?? 0;
  const ephemeral1h = usage.ephemeral_1h_input_tokens ?? 0;
  // cache_creation_input_tokens 是总量；ephemeral_* 是它的 TTL 拆分。取两者较大值兜底，
  // 避免上游只给拆分不给总量（或反之）时漏计。
  const cacheWriteTokens = Math.max(usage.cache_creation_input_tokens ?? 0, ephemeral5m + ephemeral1h);
  const cacheWrite1hTokens = Math.min(ephemeral1h, cacheWriteTokens);

  return {
    upstream_type: resolvedUpstreamType,
    uncached_input_tokens: inputTokens,
    cache_read_tokens: usage.cache_read_input_tokens ?? 0,
    cache_write_tokens: cacheWriteTokens,
    // 未上报 TTL 拆分时默认全部按 5m 档计费（Anthropic 默认 ttl 就是 5m）。
    cache_write_5m_tokens: cacheWriteTokens - cacheWrite1hTokens,
    cache_write_1h_tokens: cacheWrite1hTokens,
  };
}

export function calculateCost(
  usage: PricingUsage,
  modelId: string,
  upstreamType?: PricingUsageUpstreamType,
): CostBreakdown {
  return calculateCostWithPricing(usage, getModelPricing(modelId), upstreamType);
}


