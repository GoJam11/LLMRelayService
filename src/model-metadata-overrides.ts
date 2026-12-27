import { and, eq } from 'drizzle-orm';
import { createDbClient } from './db/client';
import { modelMetadataOverrides } from './db/schema';
import type { ModelPricing } from './catalog-db';
import type { ModelPricingBillingMode } from './pricing';

const db = createDbClient();
const storeReady = Promise.resolve();

export interface ModelMetadataOverride {
  channelName: string;
  modelId: string;
  context?: number;
  pricing?: ModelPricing;
  billingMode?: ModelPricingBillingMode;
  discountMultiplier?: number;
  actualPricing?: ModelPricing;
  createdAt: number;
  updatedAt: number;
}

export interface ModelMetadataOverrideInput {
  context?: number | null;
  pricing?: Partial<ModelPricing> | null;
  billingMode?: ModelPricingBillingMode | null;
  discountMultiplier?: number | null;
  actualPricing?: Partial<ModelPricing> | null;
}

interface StoredModelPricingConfig {
  billingMode?: ModelPricingBillingMode;
  discountMultiplier?: number;
  actualPricing?: ModelPricing;
}

function parsePricing(value: string | null): ModelPricing | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<ModelPricing>;
    const input = normalizeOptionalPrice(parsed.input, 'pricing.input');
    const output = normalizeOptionalPrice(parsed.output, 'pricing.output');
    if (input == null || output == null) return undefined;
    const cacheRead = normalizeOptionalPrice(parsed.cache_read, 'pricing.cache_read');
    const cacheWrite = normalizeOptionalPrice(parsed.cache_write, 'pricing.cache_write');
    return {
      input,
      output,
      ...(cacheRead != null ? { cache_read: cacheRead } : {}),
      ...(cacheWrite != null ? { cache_write: cacheWrite } : {}),
    };
  } catch {
    return undefined;
  }
}

function parseStoredPricingConfig(value: string | null | undefined): StoredModelPricingConfig {
  if (!value || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: StoredModelPricingConfig = {};
    if (parsed.billingMode === 'list' || parsed.billingMode === 'actual') {
      result.billingMode = parsed.billingMode;
    }
    if (typeof parsed.discountMultiplier === 'number' && Number.isFinite(parsed.discountMultiplier) && parsed.discountMultiplier >= 0) {
      result.discountMultiplier = parsed.discountMultiplier;
    }
    if (parsed.actualPricing && typeof parsed.actualPricing === 'object' && !Array.isArray(parsed.actualPricing)) {
      const actual = parsePricing(JSON.stringify(parsed.actualPricing));
      if (actual) result.actualPricing = actual;
    }
    return result;
  } catch {
    return {};
  }
}

function serializeStoredPricingConfig(config: StoredModelPricingConfig): string | null {
  const payload: StoredModelPricingConfig = {};
  if (config.billingMode === 'list' || config.billingMode === 'actual') {
    payload.billingMode = config.billingMode;
  }
  if (typeof config.discountMultiplier === 'number' && Number.isFinite(config.discountMultiplier) && config.discountMultiplier >= 0) {
    payload.discountMultiplier = config.discountMultiplier;
  }
  if (config.actualPricing) {
    payload.actualPricing = config.actualPricing;
  }
  return Object.keys(payload).length > 0 ? JSON.stringify(payload) : null;
}

function rowToOverride(row: typeof modelMetadataOverrides.$inferSelect): ModelMetadataOverride {
  const pricing = parsePricing(row.pricingJson);
  const pricingConfig = parseStoredPricingConfig(row.pricingConfigJson);
  return {
    channelName: row.channelName,
    modelId: row.modelId,
    ...(row.contextWindow != null ? { context: row.contextWindow } : {}),
    ...(pricing ? { pricing } : {}),
    ...(pricingConfig.billingMode ? { billingMode: pricingConfig.billingMode } : {}),
    ...(pricingConfig.discountMultiplier != null ? { discountMultiplier: pricingConfig.discountMultiplier } : {}),
    ...(pricingConfig.actualPricing ? { actualPricing: pricingConfig.actualPricing } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normalizeRequiredString(value: string, fieldName: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`${fieldName} 不能为空`);
  }
  return normalized;
}

function normalizeOptionalContext(value: unknown): number | undefined {
  if (value == null || value === '') return undefined;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error('context 必须是正整数');
  }
  return Math.trunc(numeric);
}

function normalizeOptionalPrice(value: unknown, fieldName: string): number | undefined {
  if (value == null || value === '') return undefined;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new Error(`${fieldName} 必须是非负数字`);
  }
  return numeric;
}

function normalizeDiscountMultiplier(value: unknown): number | undefined {
  if (value == null || value === '') return undefined;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) {
    throw new Error('discountMultiplier 必须是 0 到 100 之间的数字');
  }
  return numeric;
}

function normalizeBillingMode(value: unknown): ModelPricingBillingMode | undefined {
  if (value == null || value === '' || value === 'inherit') return undefined;
  if (value === 'list' || value === 'actual') return value;
  throw new Error('billingMode 必须是 inherit、list 或 actual');
}

function normalizePricing(value: Partial<ModelPricing> | null | undefined, label = '自定义价格'): ModelPricing | undefined {
  if (value == null) return undefined;
  const input = normalizeOptionalPrice(value.input, 'pricing.input');
  const output = normalizeOptionalPrice(value.output, 'pricing.output');
  const cacheRead = normalizeOptionalPrice(value.cache_read, 'pricing.cache_read');
  const cacheWrite = normalizeOptionalPrice(value.cache_write, 'pricing.cache_write');

  if (input == null && output == null && cacheRead == null && cacheWrite == null) {
    return undefined;
  }
  if (input == null || output == null) {
    throw new Error(`${label}必须同时填写 input 和 output`);
  }

  return {
    input,
    output,
    ...(cacheRead != null ? { cache_read: cacheRead } : {}),
    ...(cacheWrite != null ? { cache_write: cacheWrite } : {}),
  };
}

export function getModelOverrideKey(channelName: string, modelId: string): string {
  return `${channelName}\u0000${modelId}`;
}

export async function listModelMetadataOverrides(): Promise<Map<string, ModelMetadataOverride>> {
  await storeReady;
  const rows = await db.select().from(modelMetadataOverrides);
  return new Map(rows.map((row) => {
    const override = rowToOverride(row);
    return [getModelOverrideKey(override.channelName, override.modelId), override];
  }));
}

export async function getModelMetadataOverride(
  channelName: string,
  modelId: string,
): Promise<ModelMetadataOverride | null> {
  await storeReady;
  const normalizedChannelName = normalizeRequiredString(channelName, 'channelName');
  const normalizedModelId = normalizeRequiredString(modelId, 'modelId');
  const [row] = await db.select().from(modelMetadataOverrides)
    .where(and(
      eq(modelMetadataOverrides.channelName, normalizedChannelName),
      eq(modelMetadataOverrides.modelId, normalizedModelId),
    ))
    .limit(1);
  return row ? rowToOverride(row) : null;
}

export async function upsertModelMetadataOverride(
  channelName: string,
  modelId: string,
  input: ModelMetadataOverrideInput,
): Promise<ModelMetadataOverride | null> {
  await storeReady;
  const normalizedChannelName = normalizeRequiredString(channelName, 'channelName');
  const normalizedModelId = normalizeRequiredString(modelId, 'modelId');
  const existing = await getModelMetadataOverride(normalizedChannelName, normalizedModelId);

  const hasContext = Object.prototype.hasOwnProperty.call(input, 'context');
  const hasPricing = Object.prototype.hasOwnProperty.call(input, 'pricing');
  const hasBillingMode = Object.prototype.hasOwnProperty.call(input, 'billingMode');
  const hasDiscountMultiplier = Object.prototype.hasOwnProperty.call(input, 'discountMultiplier');
  const hasActualPricing = Object.prototype.hasOwnProperty.call(input, 'actualPricing');

  const context = hasContext ? normalizeOptionalContext(input.context) : existing?.context;
  const pricing = hasPricing ? normalizePricing(input.pricing, '自定义价格') : existing?.pricing;
  const billingMode = hasBillingMode ? normalizeBillingMode(input.billingMode) : existing?.billingMode;
  const discountMultiplier = hasDiscountMultiplier
    ? normalizeDiscountMultiplier(input.discountMultiplier)
    : existing?.discountMultiplier;
  const actualPricing = hasActualPricing
    ? normalizePricing(input.actualPricing, '渠道实际单价')
    : existing?.actualPricing;

  const pricingConfigJson = serializeStoredPricingConfig({
    billingMode,
    discountMultiplier,
    actualPricing,
  });

  if (context == null && pricing == null && pricingConfigJson == null) {
    await deleteModelMetadataOverride(normalizedChannelName, normalizedModelId);
    return null;
  }

  const now = Date.now();
  const [row] = await db.insert(modelMetadataOverrides)
    .values({
      channelName: normalizedChannelName,
      modelId: normalizedModelId,
      contextWindow: context ?? null,
      pricingJson: pricing ? JSON.stringify(pricing) : null,
      pricingConfigJson,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [modelMetadataOverrides.channelName, modelMetadataOverrides.modelId],
      set: {
        contextWindow: context ?? null,
        pricingJson: pricing ? JSON.stringify(pricing) : null,
        pricingConfigJson,
        updatedAt: now,
      },
    })
    .returning();

  return row ? rowToOverride(row) : null;
}

export async function deleteModelMetadataOverride(channelName: string, modelId: string): Promise<boolean> {
  await storeReady;
  const normalizedChannelName = normalizeRequiredString(channelName, 'channelName');
  const normalizedModelId = normalizeRequiredString(modelId, 'modelId');
  const rows = await db.delete(modelMetadataOverrides)
    .where(and(
      eq(modelMetadataOverrides.channelName, normalizedChannelName),
      eq(modelMetadataOverrides.modelId, normalizedModelId),
    ))
    .returning({ id: modelMetadataOverrides.id });
  return rows.length > 0;
}