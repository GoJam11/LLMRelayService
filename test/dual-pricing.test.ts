import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import {
  buildRequestCostSnapshot,
  evaluateRowCost,
  resolveEffectivePricingPolicy,
  __setPricingCacheForTests,
  __resetPricingCacheForTests,
  type ModelPricing,
} from '../src/pricing';
import { openaiProvider } from '../src/providers/openai';
import { anthropicProvider } from '../src/providers/anthropic';
import {
  createProvider,
  deleteProvider,
  refreshRoutingConfigCache,
  updateProvider,
} from '../src/config';
import {
  backfillMissingRequestCosts,
  clearConsoleRequests,
  saveConsoleRequest,
  saveConsoleResponse,
  getConsoleUsageStats,
  getConsoleRequest,
  listConsoleRequests,
} from '../src/console-store';
import { createManagedApiKey, deleteManagedApiKey, getManagedApiKey } from '../src/api-keys';
import { upsertModelMetadataOverride, deleteModelMetadataOverride } from '../src/model-metadata-overrides';
import { registerOpenApiRoutes } from '../src/openapi-routes';
import { createDbClient } from '../src/db/client';
import { eq } from 'drizzle-orm';
import { consoleRequests } from '../src/db/schema';

const db = createDbClient();

const TOKEN = 'test-dual-pricing-token';
const CH_VERCEL = 'dp-vercel';
const CH_DISCOUNT = 'dp-discount';
const CH_OVERRIDE = 'dp-override';
const CH_LEGACY = 'dp-legacy';

const DS_PRICING: ModelPricing = {
  input: 0.15,
  output: 0.6,
  cache_read: 0.003,
};

let app: Hono;
let prevApiKey: string | undefined;

beforeAll(async () => {
  prevApiKey = process.env.GATEWAY_API_KEY;
  process.env.GATEWAY_API_KEY = TOKEN;

  app = new Hono();
  registerOpenApiRoutes(app);

  __setPricingCacheForTests(new Map([
    ['deepseek/deepseek-v4.1-flash', DS_PRICING],
    ['deepseek-flash', DS_PRICING],
    ['claude-sonnet-4.6', { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }],
  ]));

  await clearConsoleRequests();
});

beforeEach(async () => {
  await clearConsoleRequests();
  for (const ch of [CH_VERCEL, CH_DISCOUNT, CH_OVERRIDE, CH_LEGACY]) {
    try {
      await deleteProvider(ch);
    } catch {}
    await deleteModelMetadataOverride(ch, 'deepseek/deepseek-v4.1-flash').catch(() => {});
  }
  await refreshRoutingConfigCache();
});

afterAll(async () => {
  await clearConsoleRequests();
  for (const ch of [CH_VERCEL, CH_DISCOUNT, CH_OVERRIDE, CH_LEGACY]) {
    try {
      await deleteProvider(ch);
    } catch {}
    await deleteModelMetadataOverride(ch, 'deepseek/deepseek-v4.1-flash').catch(() => {});
  }
  __resetPricingCacheForTests();
  if (prevApiKey === undefined) delete process.env.GATEWAY_API_KEY;
  else process.env.GATEWAY_API_KEY = prevApiKey;
});

describe('upstream cost parsing', () => {
  it('parses Vercel OpenAI JSON usage.gateway_cost/cost and market_cost', () => {
    const body = JSON.stringify({
      id: 'gen_test',
      model: 'deepseek-flash',
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: 'OK',
          provider_metadata: {
            gateway: { cost: '0.00000129', marketCost: '0.0000129', gatewayCost: '0.00000129' },
          },
        },
        finish_reason: 'stop',
      }],
      usage: {
        prompt_tokens: 34,
        completion_tokens: 13,
        total_tokens: 47,
        cost: 0.00000129,
        market_cost: 0.0000129,
        gateway_cost: 0.00000129,
      },
    });
    const parsed = openaiProvider.parseUsage(body);
    expect(parsed.input_tokens).toBe(34);
    expect(parsed.output_tokens).toBe(13);
    expect(parsed.upstream_cost).toBeCloseTo(0.00000129, 10);
    expect(parsed.upstream_market_cost).toBeCloseTo(0.0000129, 10);
  });

  it('falls back to provider_metadata.gateway in OpenAI SSE streams', () => {
    const sse = [
      'data: {"id":"gen_sse","model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"OK"}}]}',
      'data: {"id":"gen_sse","model":"deepseek-flash","choices":[{"index":0,"delta":{"provider_metadata":{"gateway":{"gatewayCost":"0.0000025","marketCost":"0.000025"}}},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}',
      'data: [DONE]',
    ].join('\n\n');
    const parsed = openaiProvider.parseUsage(sse);
    expect(parsed.upstream_cost).toBeCloseTo(0.0000025, 10);
    expect(parsed.upstream_market_cost).toBeCloseTo(0.000025, 10);
  });

  it('parses Anthropic usage.cost and market_cost on non-streaming and streaming responses', () => {
    const nonStream = JSON.stringify({
      model: 'claude-sonnet-4.6',
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50, cost: 0.0001, market_cost: 0.001 },
    });
    const p1 = anthropicProvider.parseUsage(nonStream);
    expect(p1.upstream_cost).toBeCloseTo(0.0001, 10);
    expect(p1.upstream_market_cost).toBeCloseTo(0.001, 10);

    const stream = [
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4.6","usage":{"input_tokens":100}}}',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":50,"gateway_cost":0.0002,"market_cost":0.002}}',
    ].join('\n\n');
    const p2 = anthropicProvider.parseUsage(stream);
    expect(p2.upstream_cost).toBeCloseTo(0.0002, 10);
    expect(p2.upstream_market_cost).toBeCloseTo(0.002, 10);
  });
});

describe('dual pricing policy and snapshot calculations', () => {
  it('prefers upstream reported cost for Vercel actual mode and preserves list cost', () => {
    const policy = resolveEffectivePricingPolicy(
      { billingMode: 'actual', discountMultiplier: 1, preferUpstreamCost: true },
      null,
      { preferUpstreamCost: true },
    );
    const snapshot = buildRequestCostSnapshot(
      {
        input_tokens: 34,
        output_tokens: 13,
        upstream_cost: 0.00000129,
        upstream_market_cost: 0.0000129,
      },
      DS_PRICING,
      policy,
      'openai',
    );
    expect(snapshot.billing_mode).toBe('actual');
    expect(snapshot.actual_source).toBe('upstream');
    expect(snapshot.list_cost).toBeCloseTo(0.0000129, 9);
    expect(snapshot.actual_cost).toBeCloseTo(0.00000129, 9);

    const evalConfigured = evaluateRowCost(
      { input_tokens: 34, output_tokens: 13 },
      'openai',
      'configured',
      snapshot,
      DS_PRICING,
      policy,
    );
    expect(evalConfigured.cost).toBeCloseTo(0.00000129, 9);
    expect(evalConfigured.billing_mode).toBe('actual');

    const evalList = evaluateRowCost(
      { input_tokens: 34, output_tokens: 13 },
      'openai',
      'list',
      snapshot,
      DS_PRICING,
      policy,
    );
    expect(evalList.cost).toBeCloseTo(0.0000129, 9);
    expect(evalList.billing_mode).toBe('list');
  });

  it('supports multiplier (0.5x and 0x subscription) and model-level overrides', () => {
    // 0.5x discount multiplier
    const halfPolicy = resolveEffectivePricingPolicy({ billingMode: 'actual', discountMultiplier: 0.5 });
    const halfSnap = buildRequestCostSnapshot(
      { input_tokens: 1_000_000, output_tokens: 0 },
      { input: 2, output: 10 },
      halfPolicy,
      'openai',
    );
    expect(halfSnap.actual_source).toBe('multiplier');
    expect(halfSnap.list_cost).toBeCloseTo(2, 6);
    expect(halfSnap.actual_cost).toBeCloseTo(1, 6);

    // 0x subscription/free
    const freePolicy = resolveEffectivePricingPolicy({ billingMode: 'actual', discountMultiplier: 0 });
    const freeSnap = buildRequestCostSnapshot(
      { input_tokens: 1_000_000, output_tokens: 0 },
      { input: 2, output: 10 },
      freePolicy,
      'openai',
    );
    expect(freeSnap.list_cost).toBeCloseTo(2, 6);
    expect(freeSnap.actual_cost).toBe(0);

    // Model-level list override beats channel actual
    const listOverridePolicy = resolveEffectivePricingPolicy(
      { billingMode: 'actual', discountMultiplier: 0.5 },
      { billingMode: 'list' },
    );
    expect(listOverridePolicy.billingMode).toBe('list');

    // Model-level multiplier override beats channel multiplier
    const multOverridePolicy = resolveEffectivePricingPolicy(
      { billingMode: 'actual', discountMultiplier: 0.5 },
      { discountMultiplier: 0.2 },
    );
    expect(multOverridePolicy.discountMultiplier).toBe(0.2);

    // Model-level explicit actualPricing beats multiplier
    const explicitActualPolicy = resolveEffectivePricingPolicy(
      { billingMode: 'actual', discountMultiplier: 0.5 },
      { actualPricing: { input: 0.25, output: 1 } },
    );
    const explicitSnap = buildRequestCostSnapshot(
      { input_tokens: 1_000_000, output_tokens: 0 },
      { input: 2, output: 10 },
      explicitActualPolicy,
      'openai',
    );
    expect(explicitSnap.actual_source).toBe('model_actual_override');
    expect(explicitSnap.list_cost).toBeCloseTo(2, 6);
    expect(explicitSnap.actual_cost).toBeCloseTo(0.25, 6);
  });
});

describe('dual pricing persistence, quota charge, and HTTP API', () => {
  it('charges API key with actual_cost for Vercel actual mode and supports cost_mode switching', async () => {
    const vercel = await createProvider({
      channelName: CH_VERCEL,
      builtinProvider: 'vercel',
      pricingConfig: { billingMode: 'actual', discountMultiplier: 1, preferUpstreamCost: true },
      models: ['deepseek/deepseek-v4.1-flash'],
      auth: { header: 'authorization', value: 'vck_test' },
    });
    expect(vercel.pricingConfig.billingMode).toBe('actual');
    expect(vercel.pricingConfig.preferUpstreamCost).toBe(true);

    const key = await createManagedApiKey('dp-test-key');
    try {
      const reqId = 'dp-req-1';
      await saveConsoleRequest({
        request_id: reqId,
        created_at: Date.now(),
        route_prefix: CH_VERCEL,
        upstream_type: 'openai',
        method: 'POST',
        path: '/v1/chat/completions',
        target_url: 'https://ai-gateway.vercel.sh/v1/chat/completions',
        request_model: 'deepseek/deepseek-v4.1-flash',
        api_key_id: key.record.id,
        api_key_name: key.record.name,
        original_payload: '{}',
        original_payload_truncated: false,
        original_summary: null,
        forwarded_payload: '{}',
        forwarded_payload_truncated: false,
        forwarded_summary: null,
        original_headers: {},
        forward_headers: {},
        failover_from: null,
        failover_chain: [],
      });

      await saveConsoleResponse({
        request_id: reqId,
        response_status: 200,
        response_status_text: 'OK',
        response_payload: '{}',
        response_payload_truncated: false,
        response_usage: {
          model: 'deepseek-flash',
          stop_reason: 'stop',
          input_tokens: 1_000_000,
          output_tokens: 1_000_000,
          total_tokens: 2_000_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          cached_input_tokens: 0,
          reasoning_output_tokens: 0,
          ephemeral_5m_input_tokens: 0,
          ephemeral_1h_input_tokens: 0,
          upstream_cost: 0.075,
          upstream_market_cost: 0.75,
        },
        response_timing: {
          response_body_bytes: 100,
          first_chunk_at: Date.now(),
          first_token_at: Date.now(),
          completed_at: Date.now(),
          has_streaming_content: false,
        },
      });

      // Charged actual cost ($0.075 = 75_000 microusd), NOT list cost ($0.75)
      const reloadedKey = await getManagedApiKey(key.record.id);
      expect(reloadedKey?.cost_used).toBeCloseTo(0.075, 5);

      const statsCfg = await getConsoleUsageStats({ cost_mode: 'configured' });
      expect(statsCfg.overview.cost_mode).toBe('configured');
      expect(statsCfg.overview.total_cost).toBeCloseTo(0.075, 5);
      expect(statsCfg.overview.total_list_cost).toBeCloseTo(0.75, 5);
      expect(statsCfg.overview.total_actual_cost).toBeCloseTo(0.075, 5);

      const resList = await app.request('/api/v1/stats?cost_mode=list', {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(resList.status).toBe(200);
      const bodyList = await resList.json();
      expect(bodyList.data.overview.total_cost).toBeCloseTo(0.75, 5);

      const resActual = await app.request('/api/v1/stats?cost_mode=actual', {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(resActual.status).toBe(200);
      const bodyActual = await resActual.json();
      expect(bodyActual.data.overview.total_cost).toBeCloseTo(0.075, 5);

      const detailList = await getConsoleRequest(reqId, { costMode: 'list' });
      expect(detailList?.record.response_usage.cost).toBeCloseTo(0.75, 5);
      expect(detailList?.record.response_usage.cost_billing_mode).toBe('list');
      expect(detailList?.record.response_usage.cost_list).toBeCloseTo(0.75, 5);
      expect(detailList?.record.response_usage.cost_actual).toBeCloseTo(0.075, 5);

      // Update channel to list mode after request completes — frozen snapshot stays actual
      await updateProvider(CH_VERCEL, { pricingConfig: { billingMode: 'list' } });
      const afterEditCfg = await getConsoleRequest(reqId, { costMode: 'configured' });
      expect(afterEditCfg?.record.response_usage.cost).toBeCloseTo(0.075, 5);
    } finally {
      await deleteManagedApiKey(key.record.id);
    }
  });

  it('reconstructs dual costs for legacy rows without cost_snapshot_json and preserves partial model overrides', async () => {
    await createProvider({
      channelName: CH_LEGACY,
      builtinProvider: null,
      type: 'openai',
      targetBaseUrl: 'https://legacy.example.com/v1',
      pricingConfig: { billingMode: 'actual', discountMultiplier: 0.4 },
      models: ['deepseek/deepseek-v4.1-flash'],
      auth: { header: 'authorization', value: 'sk-legacy' },
    });

    await upsertModelMetadataOverride(CH_LEGACY, 'deepseek/deepseek-v4.1-flash', {
      context: 64000,
    });
    // Partial update must preserve context
    const patched = await upsertModelMetadataOverride(CH_LEGACY, 'deepseek/deepseek-v4.1-flash', {
      discountMultiplier: 0.2,
    });
    expect(patched?.context).toBe(64000);
    expect(patched?.discountMultiplier).toBe(0.2);

    const legacyReqId = 'dp-legacy-1';
    await db.insert(consoleRequests).values({
      requestId: legacyReqId,
      createdAt: Date.now(),
      routePrefix: CH_LEGACY,
      upstreamType: 'openai',
      method: 'POST',
      path: '/v1/chat/completions',
      targetUrl: 'https://legacy.example.com/v1/chat/completions',
      requestModel: 'deepseek/deepseek-v4.1-flash',
      responseStatus: 200,
      inputTokens: 1_000_000,
      outputTokens: 0,
      totalTokens: 1_000_000,
      costPricingJson: JSON.stringify({ input: 1, output: 2 }),
      costSnapshotJson: null,
    });

    const cfgView = await getConsoleRequest(legacyReqId, { costMode: 'configured' });
    expect(cfgView?.record.response_usage.cost_list).toBeCloseTo(1, 5);
    expect(cfgView?.record.response_usage.cost_actual).toBeCloseTo(0.2, 5);
    expect(cfgView?.record.response_usage.cost).toBeCloseTo(0.2, 5);

    const listView = await getConsoleRequest(legacyReqId, { costMode: 'list' });
    expect(listView?.record.response_usage.cost).toBeCloseTo(1, 5);
  });

  it('freezes pricing at request dispatch so in-flight price/channel edits do not affect the request', async () => {
    await createProvider({
      channelName: CH_DISCOUNT,
      builtinProvider: null,
      type: 'openai',
      targetBaseUrl: 'https://discount.example.com/v1',
      pricingConfig: { billingMode: 'actual', discountMultiplier: 0.5 },
      models: ['deepseek/deepseek-v4.1-flash'],
      auth: { header: 'authorization', value: 'sk-discount' },
    });
    await upsertModelMetadataOverride(CH_DISCOUNT, 'deepseek/deepseek-v4.1-flash', {
      pricing: { input: 2, output: 4 },
    });

    const reqId = 'dp-inflight-1';
    await saveConsoleRequest({
      request_id: reqId,
      created_at: Date.now(),
      route_prefix: CH_DISCOUNT,
      upstream_type: 'openai',
      method: 'POST',
      path: '/v1/chat/completions',
      target_url: 'https://discount.example.com/v1/chat/completions',
      request_model: 'deepseek/deepseek-v4.1-flash',
      api_key_id: null,
      api_key_name: null,
      original_payload: '{}',
      original_payload_truncated: false,
      original_summary: null,
      forwarded_payload: '{}',
      forwarded_payload_truncated: false,
      forwarded_summary: null,
      original_headers: {},
      forward_headers: {},
      failover_from: null,
      failover_chain: [],
    });

    // Mutate BOTH model override price AND channel billing mode/discount while request is in flight!
    await upsertModelMetadataOverride(CH_DISCOUNT, 'deepseek/deepseek-v4.1-flash', {
      pricing: { input: 20, output: 40 },
    });
    await updateProvider(CH_DISCOUNT, {
      pricingConfig: { billingMode: 'list', discountMultiplier: 0.9 },
    });

    await saveConsoleResponse({
      request_id: reqId,
      response_status: 200,
      response_status_text: 'OK',
      response_payload: '{}',
      response_payload_truncated: false,
      response_usage: {
        model: 'deepseek/deepseek-v4.1-flash',
        stop_reason: 'stop',
        input_tokens: 1_000_000,
        output_tokens: 0,
        total_tokens: 1_000_000,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        cached_input_tokens: 0,
        reasoning_output_tokens: 0,
        ephemeral_5m_input_tokens: 0,
        ephemeral_1h_input_tokens: 0,
      },
      response_timing: {
        response_body_bytes: 50,
        first_chunk_at: Date.now(),
        first_token_at: Date.now(),
        completed_at: Date.now(),
        has_streaming_content: false,
      },
    });

    // Must reflect dispatch-time values: list=$2, actual=$1 (0.5x), billingMode='actual'
    const [row] = await db.select({
      costUsd: consoleRequests.costUsd,
      listCostUsd: consoleRequests.listCostUsd,
      actualCostUsd: consoleRequests.actualCostUsd,
      costSnapshotJson: consoleRequests.costSnapshotJson,
    }).from(consoleRequests).where(eq(consoleRequests.requestId, reqId)).limit(1);

    expect(row?.costUsd).toBeCloseTo(1, 6);
    expect(row?.listCostUsd).toBeCloseTo(2, 6);
    expect(row?.actualCostUsd).toBeCloseTo(1, 6);
    expect(row?.costSnapshotJson).toBeTruthy();

    // Mutate price again AFTER completion — stats, list, and detail remain frozen!
    await upsertModelMetadataOverride(CH_DISCOUNT, 'deepseek/deepseek-v4.1-flash', {
      pricing: { input: 99, output: 199 },
    });

    const listRes = await listConsoleRequests(10, 0, { cost_mode: 'configured' });
    const item = listRes.requests.find((r) => r.request_id === reqId);
    expect(item?.response_usage.cost).toBeCloseTo(1, 6);
    expect(item?.response_usage.cost_list).toBeCloseTo(2, 6);
    expect(item?.response_usage.cost_actual).toBeCloseTo(1, 6);

    const listStats = await getConsoleUsageStats({ cost_mode: 'list' });
    expect(listStats.overview.total_cost).toBeCloseTo(2, 6);

    const actualStats = await getConsoleUsageStats({ cost_mode: 'actual' });
    expect(actualStats.overview.total_cost).toBeCloseTo(1, 6);

    const detailCfg = await getConsoleRequest(reqId, { costMode: 'configured' });
    expect(detailCfg?.record.response_usage.cost).toBeCloseTo(1, 6);
  });

  it('backfills legacy completed rows into persisted numeric columns and freezes them against later price edits', async () => {
    await createProvider({
      channelName: CH_OVERRIDE,
      builtinProvider: null,
      type: 'openai',
      targetBaseUrl: 'https://override.example.com/v1',
      pricingConfig: { billingMode: 'actual', discountMultiplier: 0.25 },
      models: ['deepseek/deepseek-v4.1-flash'],
      auth: { header: 'authorization', value: 'sk-override' },
    });
    await upsertModelMetadataOverride(CH_OVERRIDE, 'deepseek/deepseek-v4.1-flash', {
      pricing: { input: 4, output: 8 },
    });

    const reqId = 'dp-backfill-1';
    await db.insert(consoleRequests).values({
      requestId: reqId,
      createdAt: Date.now(),
      routePrefix: CH_OVERRIDE,
      upstreamType: 'openai',
      method: 'POST',
      path: '/v1/chat/completions',
      targetUrl: 'https://override.example.com/v1/chat/completions',
      requestModel: 'deepseek/deepseek-v4.1-flash',
      responseStatus: 200,
      inputTokens: 1_000_000,
      outputTokens: 0,
      totalTokens: 1_000_000,
      costPricingJson: null,
      costSnapshotJson: null,
      costUsd: null,
      listCostUsd: null,
      actualCostUsd: null,
    });

    const result = await backfillMissingRequestCosts();
    expect(result.updated).toBe(1);

    // Calling again is idempotent
    const secondRun = await backfillMissingRequestCosts();
    expect(secondRun.updated).toBe(0);

    const [row] = await db.select({
      costUsd: consoleRequests.costUsd,
      listCostUsd: consoleRequests.listCostUsd,
      actualCostUsd: consoleRequests.actualCostUsd,
    }).from(consoleRequests).where(eq(consoleRequests.requestId, reqId)).limit(1);

    expect(row?.listCostUsd).toBeCloseTo(4, 6);
    expect(row?.actualCostUsd).toBeCloseTo(1, 6);
    expect(row?.costUsd).toBeCloseTo(1, 6);

    // Change price dramatically — backfilled historical row MUST stay frozen!
    await upsertModelMetadataOverride(CH_OVERRIDE, 'deepseek/deepseek-v4.1-flash', {
      pricing: { input: 50, output: 100 },
    });

    const detailCfg = await getConsoleRequest(reqId, { costMode: 'configured' });
    expect(detailCfg?.record.response_usage.cost).toBeCloseTo(1, 6);
    expect(detailCfg?.record.response_usage.cost_list).toBeCloseTo(4, 6);
    expect(detailCfg?.record.response_usage.cost_actual).toBeCloseTo(1, 6);
  });
});
