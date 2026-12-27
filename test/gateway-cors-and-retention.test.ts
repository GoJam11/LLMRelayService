import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { inArray } from 'drizzle-orm';
import {
  clearGatewayCorsSettingsCache,
  CODE_DEFAULT_GATEWAY_CORS,
  getGatewayCorsDefaults,
  getGatewayCorsSettings,
  normalizeGatewayCorsSettings,
  updateGatewayCorsSettings,
} from '../src/gateway-cors';
import {
  BYTES_PER_GB,
  clearRequestDetailStorageSettingsCache,
  CODE_DEFAULT_REQUEST_DETAIL_STORAGE,
  getCachedMaxDebugRecords,
  getRequestDetailStorageDefaults,
  getRequestDetailStorageSettings,
  normalizeRequestDetailStorageSettings,
  updateRequestDetailStorageSettings,
} from '../src/gateway-request-detail-storage';
import {
  applyCorsHeaders,
  createCorsPreflightResponse,
  resolveAllowOriginHeader,
} from '../src/cors';
import { pruneOldRequestRecords } from '../src/console-store';
import { createDbClient } from '../src/db/client';
import { consoleRequests } from '../src/db/schema';
import { registerOpenApiRoutes } from '../src/openapi-routes';

const TOKEN = 'test-cors-retention-token';

function buildApp(): Hono {
  const app = new Hono();
  registerOpenApiRoutes(app);
  return app;
}

const app = buildApp();
let prevGatewayKey: string | undefined;

beforeEach(() => {
  prevGatewayKey = process.env.GATEWAY_API_KEY;
  process.env.GATEWAY_API_KEY = TOKEN;
  delete process.env.CORS_ENABLED;
  delete process.env.CORS_ALLOW_ORIGIN;
  delete process.env.DEBUG_DB_MAX_RECORDS;
  clearGatewayCorsSettingsCache();
  clearRequestDetailStorageSettingsCache();
});

afterEach(() => {
  delete process.env.CORS_ENABLED;
  delete process.env.CORS_ALLOW_ORIGIN;
  delete process.env.DEBUG_DB_MAX_RECORDS;
  clearGatewayCorsSettingsCache();
  clearRequestDetailStorageSettingsCache();
  if (prevGatewayKey === undefined) {
    delete process.env.GATEWAY_API_KEY;
  } else {
    process.env.GATEWAY_API_KEY = prevGatewayKey;
  }
});

describe('gateway record retention settings', () => {
  it('defaults to 50000 and reads DEBUG_DB_MAX_RECORDS env fallback', () => {
    expect(CODE_DEFAULT_REQUEST_DETAIL_STORAGE.maxRecords).toBe(50_000);
    expect(getRequestDetailStorageDefaults().maxRecords).toBe(50_000);

    process.env.DEBUG_DB_MAX_RECORDS = '12345';
    expect(getRequestDetailStorageDefaults().maxRecords).toBe(12_345);

    process.env.DEBUG_DB_MAX_RECORDS = '0';
    expect(getRequestDetailStorageDefaults().maxRecords).toBe(0);
  });

  it('validates maxRecords range and allows 0 (unlimited)', () => {
    expect(normalizeRequestDetailStorageSettings({ maxRecords: 0 }).maxRecords).toBe(0);
    expect(normalizeRequestDetailStorageSettings({ maxRecords: 200 }).maxRecords).toBe(200);
    expect(() => normalizeRequestDetailStorageSettings({ maxRecords: 50 })).toThrow('maxRecords');
    expect(() => normalizeRequestDetailStorageSettings({ maxRecords: -1 })).toThrow('maxRecords');
  });

  it('merges partial updates without overwriting maxDetailBytes or maxRecords', async () => {
    const initial = await updateRequestDetailStorageSettings({
      maxDetailBytes: 5 * BYTES_PER_GB,
      maxRecords: 1000,
    });
    expect(initial.maxDetailBytes).toBe(5 * BYTES_PER_GB);
    expect(initial.maxRecords).toBe(1000);
    expect(getCachedMaxDebugRecords()).toBe(1000);

    const updatedOnlyRecords = await updateRequestDetailStorageSettings({ maxRecords: 2000 });
    expect(updatedOnlyRecords.maxDetailBytes).toBe(5 * BYTES_PER_GB);
    expect(updatedOnlyRecords.maxRecords).toBe(2000);

    const updatedOnlyBytes = await updateRequestDetailStorageSettings({
      maxDetailBytes: 8 * BYTES_PER_GB,
    });
    expect(updatedOnlyBytes.maxDetailBytes).toBe(8 * BYTES_PER_GB);
    expect(updatedOnlyBytes.maxRecords).toBe(2000);

    clearRequestDetailStorageSettingsCache();
    const reloaded = await getRequestDetailStorageSettings();
    expect(reloaded.maxDetailBytes).toBe(8 * BYTES_PER_GB);
    expect(reloaded.maxRecords).toBe(2000);

    await updateRequestDetailStorageSettings({
      maxDetailBytes: 10 * BYTES_PER_GB,
      maxRecords: 50_000,
    });
  });

  it('deletes oldest rows beyond maxRecords and skips when 0', async () => {
    const db = createDbClient();
    const ids = ['ret-1', 'ret-2', 'ret-3', 'ret-4'];
    const base = Date.now() - 20_000;

    try {
      for (let i = 0; i < ids.length; i += 1) {
        await db.insert(consoleRequests).values({
          requestId: ids[i]!,
          createdAt: base + i * 1000,
          routePrefix: 'test-channel',
          upstreamType: 'openai',
          method: 'POST',
          path: '/v1/chat/completions',
          targetUrl: 'https://example.com/v1/chat/completions',
          requestModel: 'gpt-4o-mini',
        });
      }

      const noop = await pruneOldRequestRecords({ maxRecordsOverride: 0 });
      expect(noop.deletedRows).toBe(0);

      const pruned = await pruneOldRequestRecords({ maxRecordsOverride: 2 });
      expect(pruned.deletedRows).toBe(2);

      const remaining = await db
        .select({ requestId: consoleRequests.requestId })
        .from(consoleRequests)
        .where(inArray(consoleRequests.requestId, ids));
      expect(remaining.map((r) => r.requestId).sort()).toEqual(['ret-3', 'ret-4']);
    } finally {
      await db.delete(consoleRequests).where(inArray(consoleRequests.requestId, ids));
    }
  });
});

describe('gateway CORS settings and runtime enforcement', () => {
  it('defaults to enabled=true, allowOrigin="*" and respects env fallbacks', () => {
    expect(CODE_DEFAULT_GATEWAY_CORS).toEqual({ enabled: true, allowOrigin: '*' });
    expect(getGatewayCorsDefaults()).toEqual({ enabled: true, allowOrigin: '*' });

    process.env.CORS_ENABLED = 'false';
    process.env.CORS_ALLOW_ORIGIN = 'https://app.example.com';
    expect(getGatewayCorsDefaults()).toEqual({
      enabled: false,
      allowOrigin: 'https://app.example.com',
    });
  });

  it('validates and normalizes allowOrigin values', () => {
    expect(normalizeGatewayCorsSettings({ enabled: true, allowOrigin: ' * ' })).toEqual({
      enabled: true,
      allowOrigin: '*',
    });
    expect(
      normalizeGatewayCorsSettings({
        enabled: true,
        allowOrigin: 'https://a.example.com/, http://localhost:3000, https://A.example.com',
      }),
    ).toEqual({
      enabled: true,
      allowOrigin: 'https://a.example.com, http://localhost:3000',
    });
    expect(() => normalizeGatewayCorsSettings({ enabled: true, allowOrigin: '' })).toThrow();
    expect(() =>
      normalizeGatewayCorsSettings({ enabled: true, allowOrigin: '*, https://a.example.com' }),
    ).toThrow();
    expect(() =>
      normalizeGatewayCorsSettings({ enabled: true, allowOrigin: 'https://a.example.com/path' }),
    ).toThrow();
    expect(() => normalizeGatewayCorsSettings({ enabled: true, allowOrigin: 'not-a-url' })).toThrow();
  });

  it('resolves allowlist origins and disabled CORS headers accurately', async () => {
    expect(resolveAllowOriginHeader('*')).toEqual({
      allowed: true,
      headerValue: '*',
      varyOrigin: false,
    });

    await updateGatewayCorsSettings({
      enabled: true,
      allowOrigin: 'https://one.example.com, https://two.example.com',
    });

    const allowedHeaders = new Headers();
    applyCorsHeaders(
      allowedHeaders,
      new Request('https://gw.example.com/v1/models', {
        headers: { origin: 'https://two.example.com' },
      }),
    );
    expect(allowedHeaders.get('Access-Control-Allow-Origin')).toBe('https://two.example.com');
    expect(allowedHeaders.get('Vary')).toContain('Origin');

    const blockedHeaders = new Headers();
    applyCorsHeaders(
      blockedHeaders,
      new Request('https://gw.example.com/v1/models', {
        headers: { origin: 'https://evil.example.com' },
      }),
    );
    expect(blockedHeaders.get('Access-Control-Allow-Origin')).toBeNull();
    expect(blockedHeaders.get('Vary')).toContain('Origin');

    await updateGatewayCorsSettings({ enabled: false });
    const disabledHeaders = new Headers();
    applyCorsHeaders(
      disabledHeaders,
      new Request('https://gw.example.com/v1/models', {
        headers: { origin: 'https://one.example.com' },
      }),
    );
    expect(disabledHeaders.get('Access-Control-Allow-Origin')).toBeNull();
    const preflight = createCorsPreflightResponse(new Request('https://gw.example.com/v1/models'));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // restore defaults
    await updateGatewayCorsSettings({ enabled: true, allowOrigin: '*' });
  });

  it('serves GET/PATCH /api/v1/settings/cors and /api/v1/settings/storage', async () => {
    const patchCors = await app.request('/api/v1/settings/cors', {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ enabled: true, allowOrigin: 'https://console.example.com' }),
    });
    expect(patchCors.status).toBe(200);
    expect((await patchCors.json()).data.allowOrigin).toBe('https://console.example.com');

    const getCors = await app.request('/api/v1/settings/cors', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(getCors.status).toBe(200);
    expect((await getCors.json()).data.allowOrigin).toBe('https://console.example.com');

    const patchStorage = await app.request('/api/v1/settings/storage', {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ maxRecords: 20000 }),
    });
    expect(patchStorage.status).toBe(200);
    expect((await patchStorage.json()).data.maxRecords).toBe(20000);

    const pruneRes = await app.request('/api/v1/settings/storage/prune', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(pruneRes.status).toBe(200);
    const pruneBody = await pruneRes.json();
    expect(typeof pruneBody.data.deletedRecords).toBe('number');
    expect(typeof pruneBody.data.prunedRows).toBe('number');

    await updateGatewayCorsSettings({ enabled: true, allowOrigin: '*' });
    await updateRequestDetailStorageSettings({ maxDetailBytes: 10 * BYTES_PER_GB, maxRecords: 50_000 });
  });
});
