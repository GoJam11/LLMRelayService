import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import {
  getBuiltinProviderById,
  matchBuiltinProvider,
  resolveBuiltinProviderForConfig,
} from '../src/builtin-providers';
import {
  clearProviderQuotaCache,
  fetchProviderQuota,
  parseDeepSeekBalancePayload,
  parseVercelCreditsPayload,
} from '../src/provider-quota';
import {
  createProvider,
  deleteProvider,
  getProviderInfo,
  resetProviderConfigCache,
  updateProvider,
} from '../src/config';
import { upsertConsoleProviderEntry } from '../src/console-provider-store';
import { registerOpenApiRoutes } from '../src/openapi-routes';
import { registerMcpRoutes } from '../src/mcp-routes';

const TOKEN = 'test-builtin-quota-token';
const CH_VERCEL = 'test-vercel-builtin';
const CH_LEGACY = 'test-vercel-legacy';
const CH_LEGACY_DS = 'test-deepseek-legacy';
const CH_CUSTOM = 'test-custom-ch';

function buildApp(): Hono {
  const app = new Hono();
  registerOpenApiRoutes(app);
  registerMcpRoutes(app);
  return app;
}

const app = buildApp();
let prevGatewayKey: string | undefined;

beforeEach(() => {
  prevGatewayKey = process.env.GATEWAY_API_KEY;
  process.env.GATEWAY_API_KEY = TOKEN;
  clearProviderQuotaCache();
});

afterEach(async () => {
  for (const name of [CH_VERCEL, CH_LEGACY, CH_LEGACY_DS, CH_CUSTOM]) {
    try {
      await deleteProvider(name);
    } catch {
      // ignore
    }
  }
  clearProviderQuotaCache();
  resetProviderConfigCache();
  if (prevGatewayKey === undefined) {
    delete process.env.GATEWAY_API_KEY;
  } else {
    process.env.GATEWAY_API_KEY = prevGatewayKey;
  }
});

describe('builtin provider registry', () => {
  it('resolves vercel as built-in with quota capability', () => {
    const def = getBuiltinProviderById('vercel');
    expect(def).not.toBeNull();
    expect(def?.label).toBe('Vercel AI Gateway');
    expect(def?.type).toBe('openai');
    expect(def?.baseUrl).toBe('https://ai-gateway.vercel.sh/v1');
    expect(def?.capabilities.quota).toBe(true);

    expect(matchBuiltinProvider('openai', 'https://ai-gateway.vercel.sh/v1/')?.id).toBe('vercel');
    expect(
      resolveBuiltinProviderForConfig({
        builtinProvider: null,
        type: 'openai',
        targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
      })?.id,
    ).toBe('vercel');
  });
});

describe('parseVercelCreditsPayload', () => {
  const vercelDef = getBuiltinProviderById('vercel')!;

  it('parses live-like idle 5h window and active monthly Token Pass', () => {
    const snapshot = parseVercelCreditsPayload(
      'Vercel',
      vercelDef,
      {
        balance: '5',
        token_pass: {
          granted: '5',
          remaining: '4.8150750535',
          resets_at: '2027-01-23T08:00:00.000Z',
          window: {
            limit: '1',
            resets_at: null,
            started_at: null,
            used: '0',
          },
        },
        total_used: '0.2143786561',
      },
      1_700_000_000_000,
    );

    expect(snapshot.balance).toBe(5);
    expect(snapshot.totalUsed).toBeCloseTo(0.2143786561, 8);
    expect(snapshot.windows.length).toBe(2);

    const w5h = snapshot.windows.find((w) => w.period === '5h')!;
    expect(w5h.status).toBe('idle');
    expect(w5h.limit).toBe(1);
    expect(w5h.used).toBe(0);
    expect(w5h.remaining).toBe(1);
    expect(w5h.remainingPercent).toBe(100);
    expect(w5h.resetsAt).toBeNull();

    const wMonthly = snapshot.windows.find((w) => w.period === 'monthly')!;
    expect(wMonthly.status).toBe('active');
    expect(wMonthly.limit).toBe(5);
    expect(wMonthly.remaining).toBeCloseTo(4.8150750535, 8);
    expect(wMonthly.used).toBeCloseTo(0.1849249465, 8);
    expect(wMonthly.remainingPercent).toBe(96.3);
    expect(wMonthly.resetsAt).toBe('2027-01-23T08:00:00.000Z');
  });

  it('parses active and exhausted 5h windows', () => {
    const active = parseVercelCreditsPayload('Vercel', vercelDef, {
      balance: '10',
      total_used: '1.5',
      token_pass: {
        granted: '5',
        remaining: '0',
        resets_at: '2027-01-23T08:00:00.000Z',
        window: {
          limit: '1',
          used: '1',
          started_at: '2026-12-27T10:00:00.000Z',
          resets_at: '2026-12-27T15:00:00.000Z',
        },
      },
    });
    expect(active.windows[0]?.status).toBe('exhausted');
    expect(active.windows[0]?.remaining).toBe(0);
    expect(active.windows[1]?.status).toBe('exhausted');

    const running = parseVercelCreditsPayload('Vercel', vercelDef, {
      balance: '10',
      total_used: '0.4',
      token_pass: {
        granted: '5',
        remaining: '4.6',
        resets_at: '2027-01-23T08:00:00.000Z',
        window: {
          limit: '1',
          used: '0.4',
          started_at: '2026-12-27T10:00:00.000Z',
          resets_at: '2026-12-27T15:00:00.000Z',
        },
      },
    });
    expect(running.windows[0]?.status).toBe('active');
    expect(running.windows[0]?.remaining).toBeCloseTo(0.6, 6);
    expect(running.windows[0]?.remainingPercent).toBe(60);
  });

  it('handles Token Pass Plus (window: null) and pay-as-you-go (token_pass: null)', () => {
    const plus = parseVercelCreditsPayload('Vercel', vercelDef, {
      balance: '20',
      total_used: '3',
      token_pass: {
        granted: '50',
        remaining: '47',
        resets_at: '2027-01-23T08:00:00.000Z',
        window: null,
      },
    });
    expect(plus.windows.length).toBe(1);
    expect(plus.windows[0]?.period).toBe('monthly');

    const payg = parseVercelCreditsPayload('Vercel', vercelDef, {
      balance: '12.34',
      total_used: '5.66',
      token_pass: null,
    });
    expect(payg.windows.length).toBe(0);
    expect(payg.balance).toBeCloseTo(12.34, 4);
    expect(payg.totalUsed).toBeCloseTo(5.66, 4);
  });
});

describe('parseDeepSeekBalancePayload', () => {
  const dsOpenAiDef = getBuiltinProviderById('deepseek-openai')!;

  it('parses live-like CNY balance response', () => {
    const snapshot = parseDeepSeekBalancePayload(
      'Deepseek',
      dsOpenAiDef,
      {
        is_available: true,
        balance_infos: [
          {
            currency: 'CNY',
            total_balance: '3.60',
            granted_balance: '1.02',
            topped_up_balance: '2.57',
          },
        ],
      },
      1_700_000_000_000,
    );

    expect(snapshot.currency).toBe('CNY');
    expect(snapshot.balance).toBeCloseTo(3.6, 6);
    expect(snapshot.totalUsed).toBeNull();
    expect(snapshot.isAvailable).toBe(true);
    expect(snapshot.windows).toEqual([]);
    expect(snapshot.balanceBreakdown).toEqual([
      {
        currency: 'CNY',
        total: 3.6,
        granted: 1.02,
        toppedUp: 2.57,
      },
    ]);
  });

  it('picks first positive balance across multiple currencies and preserves breakdown', () => {
    const snapshot = parseDeepSeekBalancePayload('Deepseek', dsOpenAiDef, {
      is_available: true,
      balance_infos: [
        { currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' },
        { currency: 'USD', total_balance: '12.50', granted_balance: '2.50', topped_up_balance: '10.00' },
      ],
    });
    expect(snapshot.currency).toBe('USD');
    expect(snapshot.balance).toBeCloseTo(12.5, 6);
    expect(snapshot.balanceBreakdown?.length).toBe(2);
    expect(snapshot.balanceBreakdown?.[0]?.currency).toBe('CNY');
    expect(snapshot.balanceBreakdown?.[1]?.currency).toBe('USD');
  });

  it('handles unavailable zero-balance account', () => {
    const snapshot = parseDeepSeekBalancePayload('Deepseek', dsOpenAiDef, {
      is_available: false,
      balance_infos: [
        { currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' },
      ],
    });
    expect(snapshot.isAvailable).toBe(false);
    expect(snapshot.currency).toBe('CNY');
    expect(snapshot.balance).toBe(0);
  });
});

describe('fetchProviderQuota caching and error handling', () => {
  it('caches responses for 30s and bypasses cache on refresh: true', async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          balance: String(5 - calls * 0.1),
          total_used: String(calls * 0.1),
          token_pass: null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const first = await fetchProviderQuota(
      {
        channelName: 'vercel-cache-test',
        builtinProviderId: 'vercel',
        targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
        authHeader: 'authorization',
        authValue: 'Bearer vck_test',
      },
      { fetchImpl: mockFetch },
    );
    expect(first.cached).toBe(false);
    expect(calls).toBe(1);

    const second = await fetchProviderQuota(
      {
        channelName: 'vercel-cache-test',
        builtinProviderId: 'vercel',
        targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
        authHeader: 'authorization',
        authValue: 'Bearer vck_test',
      },
      { fetchImpl: mockFetch },
    );
    expect(second.cached).toBe(true);
    expect(calls).toBe(1);

    const refreshed = await fetchProviderQuota(
      {
        channelName: 'vercel-cache-test',
        builtinProviderId: 'vercel',
        targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
        authHeader: 'authorization',
        authValue: 'Bearer vck_test',
      },
      { refresh: true, fetchImpl: mockFetch },
    );
    expect(refreshed.cached).toBe(false);
    expect(calls).toBe(2);
  });

  it('surfaces helpful errors for 401 and 403 responses', async () => {
    const fetch403 = (async () =>
      new Response(JSON.stringify({ error: { message: 'Forbidden' } }), { status: 403 })) as typeof fetch;
    await expect(
      fetchProviderQuota(
        {
          channelName: 'vercel-403',
          builtinProviderId: 'vercel',
          targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
          authHeader: 'authorization',
          authValue: 'Bearer vck_scoped',
        },
        { refresh: true, fetchImpl: fetch403 },
      ),
    ).rejects.toThrow(/无权读取 Vercel 额度/);

    const fetch401 = (async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid key' } }), { status: 401 })) as typeof fetch;
    await expect(
      fetchProviderQuota(
        {
          channelName: 'vercel-401',
          builtinProviderId: 'vercel',
          targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
          authHeader: 'authorization',
          authValue: 'Bearer vck_bad',
        },
        { refresh: true, fetchImpl: fetch401 },
      ),
    ).rejects.toThrow(/无效或已过期/);
  });

  it('fetches DeepSeek balance via /user/balance using Bearer auth for both OpenAI and Anthropic presets', async () => {
    const captured: Array<{ url: string; auth: string | null; xApiKey: string | null }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      captured.push({
        url: String(input),
        auth: headers.get('authorization'),
        xApiKey: headers.get('x-api-key'),
      });
      return new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [
            { currency: 'CNY', total_balance: '3.60', granted_balance: '1.02', topped_up_balance: '2.57' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const openAiSnap = await fetchProviderQuota(
      {
        channelName: 'ds-openai-test',
        builtinProviderId: 'deepseek-openai',
        targetBaseUrl: 'https://api.deepseek.com/v1',
        authHeader: 'authorization',
        authValue: 'Bearer sk-ds-openai',
      },
      { refresh: true, fetchImpl: mockFetch },
    );
    expect(openAiSnap.currency).toBe('CNY');
    expect(openAiSnap.balance).toBeCloseTo(3.6, 6);
    expect(captured[0]).toEqual({
      url: 'https://api.deepseek.com/user/balance',
      auth: 'Bearer sk-ds-openai',
      xApiKey: null,
    });

    const anthropicSnap = await fetchProviderQuota(
      {
        channelName: 'ds-anthropic-test',
        builtinProviderId: 'deepseek-anthropic',
        targetBaseUrl: 'https://api.deepseek.com/anthropic',
        authHeader: 'x-api-key',
        authValue: 'sk-ds-anthropic',
      },
      { refresh: true, fetchImpl: mockFetch },
    );
    expect(anthropicSnap.builtinProvider).toBe('deepseek-anthropic');
    expect(anthropicSnap.balance).toBeCloseTo(3.6, 6);
    expect(captured[1]).toEqual({
      url: 'https://api.deepseek.com/user/balance',
      auth: 'Bearer sk-ds-anthropic',
      xApiKey: null,
    });
  });

  it('surfaces helpful errors for DeepSeek 401 and 403 responses', async () => {
    const fetch401 = (async () =>
      new Response(JSON.stringify({ error: { message: 'Authentication Fails' } }), { status: 401 })) as typeof fetch;
    await expect(
      fetchProviderQuota(
        {
          channelName: 'ds-401',
          builtinProviderId: 'deepseek-openai',
          targetBaseUrl: 'https://api.deepseek.com/v1',
          authHeader: 'authorization',
          authValue: 'Bearer sk-bad',
        },
        { refresh: true, fetchImpl: fetch401 },
      ),
    ).rejects.toThrow(/DeepSeek API Key 无效或已过期/);

    const fetch403 = (async () =>
      new Response(JSON.stringify({ error: { message: 'Forbidden' } }), { status: 403 })) as typeof fetch;
    await expect(
      fetchProviderQuota(
        {
          channelName: 'ds-403',
          builtinProviderId: 'deepseek-anthropic',
          targetBaseUrl: 'https://api.deepseek.com/anthropic',
          authHeader: 'x-api-key',
          authValue: 'sk-restricted',
        },
        { refresh: true, fetchImpl: fetch403 },
      ),
    ).rejects.toThrow(/无权读取 DeepSeek 余额/);
  });
});

describe('provider built-in/custom persistence and HTTP API', () => {
  it('creates built-in vercel without targetBaseUrl, locks URL/type, and allows switching to custom', async () => {
    const created = await createProvider({
      channelName: CH_VERCEL,
      builtinProvider: 'vercel',
      auth: { header: 'authorization', value: 'vck_test_123' },
    });
    expect(created.channelKind).toBe('builtin');
    expect(created.builtinProvider).toBe('vercel');
    expect(created.builtinProviderLabel).toBe('Vercel AI Gateway');
    expect(created.supportsQuota).toBe(true);
    expect(created.type).toBe('openai');
    expect(created.targetBaseUrl).toBe('https://ai-gateway.vercel.sh/v1');

    // Reject URL change while built-in
    await expect(
      updateProvider(CH_VERCEL, { targetBaseUrl: 'https://custom.example.com/v1' }),
    ).rejects.toThrow(/目标地址已锁定/);

    // Switch built-in → custom with new URL
    const switched = await updateProvider(CH_VERCEL, {
      builtinProvider: null,
      targetBaseUrl: 'https://custom.example.com/v1',
    });
    expect(switched.channelKind).toBe('custom');
    expect(switched.builtinProvider).toBeNull();
    expect(switched.supportsQuota).toBe(false);
    expect(switched.targetBaseUrl).toBe('https://custom.example.com/v1');
  });

  it('auto-recognizes legacy rows with null builtin_provider and Vercel URL', async () => {
    await upsertConsoleProviderEntry(CH_LEGACY, {
      type: 'openai',
      targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
      models: [{ model: 'deepseek/deepseek-v4.1-flash' }],
      priority: 0,
      enabled: true,
      routingVisibility: 'direct',
      auth: { header: 'authorization', value: 'Bearer vck_legacy' },
    });
    resetProviderConfigCache();
    const res = await app.request('/api/v1/providers', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const legacy = body.data.find((p: any) => p.channelName === CH_LEGACY);
    expect(legacy).toBeDefined();
    expect(legacy.channelKind).toBe('builtin');
    expect(legacy.builtinProvider).toBe('vercel');
    expect(legacy.supportsQuota).toBe(true);
  });

  it('serves /api/v1/builtin-providers and rejects quota lookup on custom channels', async () => {
    const builtinsRes = await app.request('/api/v1/builtin-providers', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(builtinsRes.status).toBe(200);
    const builtinsBody = await builtinsRes.json();
    expect(builtinsBody.data.some((b: any) => b.id === 'vercel' && b.capabilities.quota === true)).toBe(true);
    expect(builtinsBody.data.some((b: any) => b.id === 'deepseek-openai' && b.capabilities.quota === true)).toBe(true);
    expect(builtinsBody.data.some((b: any) => b.id === 'deepseek-anthropic' && b.capabilities.quota === true)).toBe(true);

    await upsertConsoleProviderEntry(CH_LEGACY_DS, {
      type: 'openai',
      targetBaseUrl: 'https://api.deepseek.com/v1',
      models: [{ model: 'deepseek-chat' }],
      priority: 0,
      enabled: true,
      routingVisibility: 'direct',
      auth: { header: 'authorization', value: 'Bearer sk-ds-legacy' },
    });
    resetProviderConfigCache();
    const providersAfterLegacyDs = await app.request('/api/v1/providers', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(providersAfterLegacyDs.status).toBe(200);
    const legacyDsBody = await providersAfterLegacyDs.json();
    const legacyDsInfo = legacyDsBody.data.find((p: any) => p.channelName === CH_LEGACY_DS);
    expect(legacyDsInfo?.channelKind).toBe('builtin');
    expect(legacyDsInfo?.builtinProvider).toBe('deepseek-openai');
    expect(legacyDsInfo?.supportsQuota).toBe(true);

    await createProvider({
      channelName: CH_CUSTOM,
      builtinProvider: null,
      type: 'openai',
      targetBaseUrl: 'https://my-proxy.example.com/v1',
      auth: { header: 'authorization', value: 'sk-custom' },
    });
    const info = getProviderInfo(CH_CUSTOM);
    expect(info?.channelKind).toBe('custom');
    expect(info?.supportsQuota).toBe(false);

    const quotaRes = await app.request(`/api/v1/providers/${CH_CUSTOM}/quota`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(quotaRes.status).toBe(400);
  });
});
