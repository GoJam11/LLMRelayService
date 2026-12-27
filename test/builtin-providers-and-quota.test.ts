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
  parseCommandCodeQuotaPayload,
  parseDeepSeekBalancePayload,
  parseVercelCreditsPayload,
} from '../src/provider-quota';
import {
  createProvider,
  deleteProvider,
  getModels,
  getProviderInfo,
  resetProviderConfigCache,
  resolveRoute,
  resolveRoutesByModel,
  updateProvider,
} from '../src/config';
import { upsertConsoleProviderEntry } from '../src/console-provider-store';
import { registerOpenApiRoutes } from '../src/openapi-routes';
import { registerMcpRoutes } from '../src/mcp-routes';

const TOKEN = 'test-builtin-quota-token';
const CH_VERCEL = 'test-vercel-builtin';
const CH_LEGACY = 'test-vercel-legacy';
const CH_LEGACY_DS = 'test-deepseek-legacy';
const CH_LEGACY_CC = 'test-commandcode-legacy';
const CH_MULTI = 'test-multiprotocol-custom';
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
  for (const name of [CH_VERCEL, CH_LEGACY, CH_LEGACY_DS, CH_LEGACY_CC, CH_MULTI, CH_CUSTOM]) {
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

describe('parseCommandCodeQuotaPayload', () => {
  const ccDef = getBuiltinProviderById('commandcode')!;

  it('parses live-like credits and individual-go-v1 subscription responses', () => {
    const snapshot = parseCommandCodeQuotaPayload(
      'commandcode',
      ccDef,
      {
        credits: {
          belowThreshold: false,
          creditThreshold: 0,
          monthlyCredits: 5.4044428659,
          purchasedCredits: 0,
          freeCredits: 0,
        },
        windowLimits: {
          limited: true,
          exceeded: null,
          fiveHour: { used: 0, cap: 3, exceeded: false, resetAt: 0 },
          weekly: { used: 0.207787495, cap: 6, exceeded: false, resetAt: 1798878113774 },
        },
      },
      {
        success: true,
        data: {
          planId: 'individual-go-v1',
          status: 'active',
          currentPeriodEnd: '2027-01-18T16:14:53.000Z',
        },
      },
      1_700_000_000_000,
    );

    expect(snapshot.currency).toBe('USD');
    expect(snapshot.planName).toBe('Go');
    expect(snapshot.balance).toBeCloseTo(5.404443, 5);
    expect(snapshot.totalUsed).toBeNull();
    expect(snapshot.windows.length).toBe(3);

    const w5h = snapshot.windows.find((w) => w.period === '5h')!;
    expect(w5h.status).toBe('idle');
    expect(w5h.limit).toBe(3);
    expect(w5h.remaining).toBe(3);
    expect(w5h.resetsAt).toBeNull();

    const wWeekly = snapshot.windows.find((w) => w.period === 'weekly')!;
    expect(wWeekly.status).toBe('active');
    expect(wWeekly.limit).toBe(6);
    expect(wWeekly.remaining).toBeCloseTo(5.792212505, 6);
    expect(wWeekly.resetsAt).toBe(new Date(1798878113774).toISOString());

    const wMonthly = snapshot.windows.find((w) => w.period === 'monthly')!;
    expect(wMonthly.status).toBe('active');
    expect(wMonthly.limit).toBe(10);
    expect(wMonthly.remaining).toBeCloseTo(5.4044428659, 6);
    expect(wMonthly.used).toBeCloseTo(4.5955571341, 6);
    expect(wMonthly.resetsAt).toBe('2027-01-18T16:14:53.000Z');
  });

  it('parses nested windowLimits with string numbers and epoch-second resetAt', () => {
    const snapshot = parseCommandCodeQuotaPayload(
      'commandcode',
      ccDef,
      {
        credits: {
          monthlyCredits: 7.25,
          purchasedCredits: 2,
          windowLimits: {
            fiveHour: { cap: '4', used: '1', resetAt: '1780200000' },
            weekly: { cap: 20, used: 4, resetAt: 1780300000000 },
          },
        },
      },
      null,
    );

    expect(snapshot.balance).toBeCloseTo(9.25, 6);
    expect(snapshot.planName).toBeUndefined();
    const w5h = snapshot.windows.find((w) => w.period === '5h')!;
    expect(w5h.limit).toBe(4);
    expect(w5h.used).toBe(1);
    expect(w5h.remaining).toBe(3);
    expect(w5h.resetsAt).toBe(new Date(1780200000 * 1000).toISOString());
    const wMonthly = snapshot.windows.find((w) => w.period === 'monthly')!;
    expect(wMonthly.limit).toBeNull();
    expect(wMonthly.remaining).toBeCloseTo(7.25, 6);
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
    expect(anthropicSnap.builtinProvider).toBe('deepseek');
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
    expect(fetch403).toBeDefined();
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

  it('fetches CommandCode quota from /alpha/billing/credits + subscriptions and tolerates subscription failure', async () => {
    const urls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer user_cc_test');
      if (url.endsWith('/alpha/billing/credits')) {
        return new Response(
          JSON.stringify({
            credits: { monthlyCredits: 5.4, purchasedCredits: 1, freeCredits: 0 },
            windowLimits: {
              fiveHour: { used: 0.5, cap: 3, exceeded: false, resetAt: 1798878113774 },
              weekly: { used: 1, cap: 6, exceeded: false, resetAt: 1798878113774 },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('server error', { status: 500 });
    }) as typeof fetch;

    const snap = await fetchProviderQuota(
      {
        channelName: 'cc-test',
        builtinProviderId: 'commandcode',
        targetBaseUrl: 'https://api.commandcode.ai/provider',
        authHeader: 'authorization',
        authValue: 'Bearer user_cc_test',
      },
      { refresh: true, fetchImpl: mockFetch },
    );

    expect(urls.some((u) => u === 'https://api.commandcode.ai/alpha/billing/credits')).toBe(true);
    expect(urls.some((u) => u === 'https://api.commandcode.ai/alpha/billing/subscriptions')).toBe(true);
    expect(snap.balance).toBeCloseTo(6.4, 5);
    expect(snap.windows.some((w) => w.period === '5h')).toBe(true);
    expect(snap.windows.some((w) => w.period === 'weekly')).toBe(true);
    expect(snap.planName).toBeUndefined();

    const failFetch = (async () =>
      new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 })) as typeof fetch;
    await expect(
      fetchProviderQuota(
        {
          channelName: 'cc-401',
          builtinProviderId: 'commandcode',
          targetBaseUrl: 'https://api.commandcode.ai/provider/v1',
          authHeader: 'authorization',
          authValue: 'user_bad',
        },
        { refresh: true, fetchImpl: failFetch },
      ),
    ).rejects.toThrow(/CommandCode API Key 无效或无权读取额度/);
  });
});

describe('provider built-in/custom persistence and HTTP API', () => {
  it('creates built-in vercel without targetBaseUrl, allows custom proxy URLs and reset, and allows switching to custom', async () => {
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

    // Built-in adapter allows custom mirror/proxy URL while preserving adapter identity & capabilities
    const proxied = await updateProvider(CH_VERCEL, {
      targetBaseUrl: 'https://vercel-proxy.example.com/v1',
    });
    expect(proxied.channelKind).toBe('builtin');
    expect(proxied.builtinProvider).toBe('vercel');
    expect(proxied.supportsQuota).toBe(true);
    expect(proxied.targetBaseUrl).toBe('https://vercel-proxy.example.com/v1');

    // Reset back to default built-in URL
    const reset = await updateProvider(CH_VERCEL, {
      targetBaseUrl: 'https://ai-gateway.vercel.sh/v1',
    });
    expect(reset.channelKind).toBe('builtin');
    expect(reset.builtinProvider).toBe('vercel');
    expect(reset.targetBaseUrl).toBe('https://ai-gateway.vercel.sh/v1');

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
    expect(builtinsBody.data.some((b: any) => b.id === 'commandcode' && b.capabilities.quota === true && b.endpoints.length === 2)).toBe(true);
    expect(builtinsBody.data.some((b: any) => b.id === 'deepseek' && b.capabilities.quota === true && b.endpoints.length === 2)).toBe(true);
    expect(builtinsBody.data.some((b: any) => b.id === 'cliproxyapi' && b.capabilities.claudeCodeCompat === true && b.endpoints.length === 2)).toBe(true);

    await upsertConsoleProviderEntry(CH_LEGACY_DS, {
      type: 'openai',
      targetBaseUrl: 'https://api.deepseek.com/v1',
      models: [{ model: 'deepseek-chat' }],
      priority: 0,
      enabled: true,
      routingVisibility: 'direct',
      auth: { header: 'authorization', value: 'Bearer sk-ds-legacy' },
    });
    await upsertConsoleProviderEntry(CH_LEGACY_CC, {
      type: 'anthropic',
      targetBaseUrl: 'https://api.commandcode.ai/provider',
      models: [{ model: 'claude-sonnet-5-5' }],
      priority: 0,
      enabled: true,
      routingVisibility: 'direct',
      auth: { header: 'authorization', value: 'Bearer user_cc_legacy' },
    });
    resetProviderConfigCache();
    const providersAfterLegacyDs = await app.request('/api/v1/providers', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(providersAfterLegacyDs.status).toBe(200);
    const legacyDsBody = await providersAfterLegacyDs.json();
    const legacyDsInfo = legacyDsBody.data.find((p: any) => p.channelName === CH_LEGACY_DS);
    expect(legacyDsInfo?.channelKind).toBe('builtin');
    expect(legacyDsInfo?.builtinProvider).toBe('deepseek');
    expect(legacyDsInfo?.supportsQuota).toBe(true);

    const legacyCcInfo = legacyDsBody.data.find((p: any) => p.channelName === CH_LEGACY_CC);
    expect(legacyCcInfo?.channelKind).toBe('builtin');
    expect(legacyCcInfo?.builtinProvider).toBe('commandcode');
    expect(legacyCcInfo?.supportsQuota).toBe(true);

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

  it('supports multi-protocol custom providers with distinct ports, auth headers, and model protocol scoping', async () => {
    const created = await createProvider({
      channelName: CH_MULTI,
      builtinProvider: null,
      endpoints: [
        { type: 'openai', targetBaseUrl: 'http://127.0.0.1:8000/v1', authHeader: 'authorization' },
        { type: 'anthropic', targetBaseUrl: 'http://127.0.0.1:8001', authHeader: 'x-api-key' },
      ],
      models: [
        { model: 'shared-model' },
        { model: 'openai-only-model', protocols: ['openai'] },
      ],
      auth: { header: 'authorization', value: 'sk-multi-secret' },
    });

    expect(created.endpoints).toEqual([
      { type: 'openai', targetBaseUrl: 'http://127.0.0.1:8000/v1', authHeader: 'authorization' },
      { type: 'anthropic', targetBaseUrl: 'http://127.0.0.1:8001', authHeader: 'x-api-key' },
    ]);

    // Reload from DB to verify endpoints_json persistence
    resetProviderConfigCache();
    const listRes = await app.request('/api/v1/providers', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    const reloaded = listBody.data.find((p: any) => p.channelName === CH_MULTI);
    expect(reloaded?.endpoints?.length).toBe(2);

    const openaiRoute = resolveRoutesByModel('/v1/chat/completions', '', 'shared-model').find((r) => r.channelName === CH_MULTI);
    expect(openaiRoute?.type).toBe('openai');
    expect(openaiRoute?.targetUrl).toBe('http://127.0.0.1:8000/v1/chat/completions');
    expect(openaiRoute?.auth).toEqual({ header: 'authorization', value: 'Bearer sk-multi-secret' });

    const anthropicRoute = resolveRoutesByModel('/v1/messages', '', 'shared-model').find((r) => r.channelName === CH_MULTI);
    expect(anthropicRoute?.type).toBe('anthropic');
    expect(anthropicRoute?.targetUrl).toBe('http://127.0.0.1:8001/v1/messages');
    expect(anthropicRoute?.auth).toEqual({ header: 'x-api-key', value: 'sk-multi-secret' });

    const explicitOpenAi = resolveRoute(`/providers/${CH_MULTI}/v1/chat/completions`, '');
    expect(explicitOpenAi?.targetUrl).toBe('http://127.0.0.1:8000/v1/chat/completions');
    const explicitAnthropic = resolveRoute(`/providers/${CH_MULTI}/v1/messages`, '');
    expect(explicitAnthropic?.targetUrl).toBe('http://127.0.0.1:8001/v1/messages');

    // Scoped model only exposed on OpenAI
    const allModels = getModels().filter((m) => m.channelName === CH_MULTI);
    expect(allModels.some((m) => m.id === 'shared-model' && m.type === 'openai')).toBe(true);
    expect(allModels.some((m) => m.id === 'shared-model' && m.type === 'anthropic')).toBe(true);
    expect(allModels.some((m) => m.id === 'openai-only-model' && m.type === 'openai')).toBe(true);
    expect(allModels.some((m) => m.id === 'openai-only-model' && m.type === 'anthropic')).toBe(false);
  });

  it('creates unified built-in commandcode with both OpenAI and Anthropic endpoints', async () => {
    const legacyAliasInfo = getBuiltinProviderById('deepseek-openai');
    expect(legacyAliasInfo?.id).toBe('deepseek');

    const cc = await createProvider({
      channelName: 'test-cc-unified',
      builtinProvider: 'commandcode',
      auth: { header: 'authorization', value: 'user_test_cc' },
    });
    try {
      expect(cc.builtinProvider).toBe('commandcode');
      expect(cc.supportsQuota).toBe(true);
      expect(cc.endpoints).toEqual([
        { type: 'openai', targetBaseUrl: 'https://api.commandcode.ai/provider/v1', authHeader: 'authorization' },
        { type: 'anthropic', targetBaseUrl: 'https://api.commandcode.ai/provider', authHeader: 'authorization' },
      ]);
    } finally {
      await deleteProvider('test-cc-unified');
    }
  });

  it('supports cliproxyapi adapter with custom URLs and scopes claudeCodeCompat strictly to it', async () => {
    await expect(
      createProvider({
        channelName: 'test-cpa-empty',
        builtinProvider: 'cliproxyapi',
        auth: { header: 'authorization', value: 'sk-cpa' },
      }),
    ).rejects.toThrow(/targetBaseUrl|endpoints/);

    const createdCpa = await createProvider({
      channelName: 'test-cpa-adapter',
      builtinProvider: 'cliproxyapi',
      endpoints: [
        { type: 'openai', targetBaseUrl: 'https://cpa.example.com/v1', authHeader: 'authorization' },
        { type: 'anthropic', targetBaseUrl: 'https://cpa.example.com', authHeader: 'x-api-key' },
      ],
      claudeCodeCompat: true,
      auth: { header: 'authorization', value: 'sk-cpa' },
    });
    const createdCustom = await createProvider({
      channelName: 'test-custom-no-compat',
      builtinProvider: null,
      type: 'anthropic',
      targetBaseUrl: 'https://custom-anth.example.com',
      claudeCodeCompat: true,
      auth: { header: 'x-api-key', value: 'sk-anth' },
    });
    const createdBuiltinAnthropic = await createProvider({
      channelName: 'test-anth-no-compat',
      builtinProvider: 'anthropic',
      claudeCodeCompat: true,
      auth: { header: 'x-api-key', value: 'sk-anth-official' },
    });
    const boundFromCustom = await createProvider({
      channelName: 'test-cpa-bind',
      builtinProvider: null,
      endpoints: [
        { type: 'openai', targetBaseUrl: 'https://bind-cpa.example.com/v1', authHeader: 'authorization' },
        { type: 'anthropic', targetBaseUrl: 'https://bind-cpa.example.com', authHeader: 'x-api-key' },
      ],
      auth: { header: 'authorization', value: 'sk-cpa-bind' },
    });

    try {
      expect(createdCpa.channelKind).toBe('builtin');
      expect(createdCpa.builtinProvider).toBe('cliproxyapi');
      expect(createdCpa.supportsQuota).toBe(false);
      expect(createdCpa.claudeCodeCompat).toBe(true);

      // Non-CPA channels ignore/clear claudeCodeCompat
      expect(createdCustom.claudeCodeCompat).toBe(false);
      expect(createdBuiltinAnthropic.claudeCodeCompat).toBe(false);
      expect(boundFromCustom.claudeCodeCompat).toBe(false);

      // Binding existing custom dual-protocol channel to cliproxyapi preserves custom URLs
      const rebound = await updateProvider('test-cpa-bind', {
        builtinProvider: 'cliproxyapi',
        claudeCodeCompat: true,
      });
      expect(rebound.channelKind).toBe('builtin');
      expect(rebound.builtinProvider).toBe('cliproxyapi');
      expect(rebound.claudeCodeCompat).toBe(true);
      expect(rebound.endpoints).toEqual([
        { type: 'openai', targetBaseUrl: 'https://bind-cpa.example.com/v1', authHeader: 'authorization' },
        { type: 'anthropic', targetBaseUrl: 'https://bind-cpa.example.com', authHeader: 'x-api-key' },
      ]);
    } finally {
      await deleteProvider('test-cpa-adapter');
      await deleteProvider('test-custom-no-compat');
      await deleteProvider('test-anth-no-compat');
      await deleteProvider('test-cpa-bind');
    }
  });
});
