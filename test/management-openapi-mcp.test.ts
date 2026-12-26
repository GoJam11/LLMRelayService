import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { deleteProvider, resetProviderConfigCache } from '../src/config';
import { deleteManagedApiKey, listManagedApiKeys } from '../src/api-keys';
import { deleteModelAlias, listModelAliases } from '../src/console-model-alias-store';
import {
  buildLlmsTxt,
  buildMcpToolDefinitions,
  buildOpenApiDocument,
  MANAGEMENT_OPERATIONS,
} from '../src/management-schema';
import { MANAGEMENT_HANDLERS } from '../src/management-handlers';
import { registerOpenApiRoutes } from '../src/openapi-routes';
import { registerMcpRoutes } from '../src/mcp-routes';

const TOKEN = 'test-agent-native-token';
const TEST_CHANNEL = 'mcp-test-channel';
const TEST_ALIAS = 'mcp-test-alias';
const TEST_KEY_NAME = 'mcp-test-key';

function buildApp(): Hono {
  const app = new Hono();
  registerOpenApiRoutes(app);
  registerMcpRoutes(app);
  app.all('*', (c) => c.html('<!doctype html><title>SPA</title>'));
  return app;
}

const app = buildApp();

function containsRefKey(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsRefKey);
  for (const [k, v] of Object.entries(value)) {
    if (k === '$ref') return true;
    if (containsRefKey(v)) return true;
  }
  return false;
}

function mcpRequest(body: unknown, opts: { token?: string | null; header?: 'authorization' | 'x-api-key' } = {}) {
  const token = opts.token === undefined ? TOKEN : opts.token;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) {
    if (opts.header === 'x-api-key') {
      headers['x-api-key'] = token;
    } else {
      headers.authorization = `Bearer ${token}`;
    }
  }
  return app.request('/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

let previousGatewayKey: string | undefined;

beforeEach(() => {
  previousGatewayKey = process.env.GATEWAY_API_KEY;
  process.env.GATEWAY_API_KEY = TOKEN;
});

afterEach(async () => {
  try {
    await deleteProvider(TEST_CHANNEL);
  } catch {
    // ignore if missing
  }
  try {
    const aliases = await listModelAliases();
    for (const a of aliases.filter((x) => x.alias === TEST_ALIAS)) {
      await deleteModelAlias(a.id);
    }
  } catch {
    // ignore
  }
  try {
    const keys = await listManagedApiKeys();
    for (const k of keys.filter((x) => x.name === TEST_KEY_NAME)) {
      await deleteManagedApiKey(k.id);
    }
  } catch {
    // ignore
  }
  resetProviderConfigCache();
  if (previousGatewayKey === undefined) {
    delete process.env.GATEWAY_API_KEY;
  } else {
    process.env.GATEWAY_API_KEY = previousGatewayKey;
  }
});

describe('SSOT management schema invariants', () => {
  it('defines unique operation IDs with a handler for every operation', () => {
    const ids = new Set<string>();
    for (const op of MANAGEMENT_OPERATIONS) {
      expect(ids.has(op.id)).toBe(false);
      ids.add(op.id);
      expect(typeof MANAGEMENT_HANDLERS[op.id]).toBe('function');
    }
    expect(Object.keys(MANAGEMENT_HANDLERS).length).toBe(MANAGEMENT_OPERATIONS.length);
  });

  it('declares pathParams for every :param placeholder in route paths', () => {
    for (const op of MANAGEMENT_OPERATIONS) {
      const placeholders = [...op.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]);
      const declared = new Set(('pathParams' in op ? op.pathParams ?? [] : []).map((p) => p.name));
      for (const placeholder of placeholders) {
        expect(declared.has(placeholder!)).toBe(true);
      }
    }
  });

  it('generates valid OpenAPI 3.1.0 spec and llms.txt covering all operations', () => {
    const spec = buildOpenApiDocument({ origin: 'https://lrs.example.com', version: '1.2.3' }) as any;
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.version).toBe('1.2.3');
    expect(spec.servers[0].url).toBe('https://lrs.example.com');
    expect(spec['x-lrs-discovery'].mcpUrl).toBe('https://lrs.example.com/mcp');

    const opIdsInSpec = new Set<string>();
    for (const methods of Object.values(spec.paths) as Array<Record<string, any>>) {
      for (const op of Object.values(methods)) {
        opIdsInSpec.add(op.operationId);
      }
    }
    expect(opIdsInSpec.size).toBe(MANAGEMENT_OPERATIONS.length);

    const llms = buildLlmsTxt({ origin: 'https://lrs.example.com', version: '1.2.3' });
    for (const op of MANAGEMENT_OPERATIONS) {
      expect(llms).toContain(op.id);
    }
  });

  it('generates self-contained MCP tool definitions with zero unresolved $ref', () => {
    const tools = buildMcpToolDefinitions();
    expect(tools.length).toBe(MANAGEMENT_OPERATIONS.length);
    for (const tool of tools) {
      expect(containsRefKey(tool.inputSchema)).toBe(false);
      expect(tool.inputSchema.type).toBe('object');
      expect(typeof tool.annotations.readOnlyHint).toBe('boolean');
      expect(typeof tool.annotations.destructiveHint).toBe('boolean');
      expect(typeof tool.annotations.idempotentHint).toBe('boolean');
    }
  });
});

describe('public discovery and new management endpoints', () => {
  it('serves /openapi.json, /api/v1/openapi.json, /llms.txt, /api/v1/llms.txt without auth', async () => {
    const r1 = await app.request('/openapi.json');
    expect(r1.status).toBe(200);
    expect(r1.headers.get('content-type')).toContain('application/json');
    const spec1 = await r1.json();
    expect(spec1.openapi).toBe('3.1.0');

    const r2 = await app.request('/api/v1/openapi.json');
    expect(r2.status).toBe(200);
    const spec2 = await r2.json();
    expect(Object.keys(spec2.paths).length).toBe(Object.keys(spec1.paths).length);

    const r3 = await app.request('/llms.txt');
    expect(r3.status).toBe(200);
    expect(r3.headers.get('content-type')).toContain('text/plain');
    expect(await r3.text()).toContain('LLM Relay Service');

    const r4 = await app.request('/api/v1/llms.txt');
    expect(r4.status).toBe(200);
    expect(await r4.text()).toContain('/openapi.json');
  });

  it('exposes /api/v1/system and /api/v1/filters with auth', async () => {
    const unauth = await app.request('/api/v1/system');
    expect(unauth.status).toBe(401);

    const sys = await app.request('/api/v1/system', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(sys.status).toBe(200);
    const sysBody = await sys.json();
    expect(sysBody.data.status).toBe('ok');
    expect(typeof sysBody.data.counts.providers).toBe('number');
    expect(sysBody.data.endpoints.mcp).toContain('/mcp');

    const filters = await app.request('/api/v1/filters', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(filters.status).toBe(200);
    const filtersBody = await filters.json();
    expect(Array.isArray(filtersBody.data.routes)).toBe(true);
    expect(Array.isArray(filtersBody.data.models)).toBe(true);
    expect(Array.isArray(filtersBody.data.clients)).toBe(true);
  });
});

describe('Remote MCP server (/mcp)', () => {
  it('enforces Bearer / x-api-key auth and 503 when GATEWAY_API_KEY is unset', async () => {
    const noAuth = await mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null });
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get('www-authenticate')).toContain('Bearer');

    const badAuth = await mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'wrong' });
    expect(badAuth.status).toBe(401);

    const xApiKey = await mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { header: 'x-api-key' });
    expect(xApiKey.status).toBe(200);
    expect((await xApiKey.json()).result).toEqual({});

    delete process.env.GATEWAY_API_KEY;
    const unconfigured = await mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: TOKEN });
    expect(unconfigured.status).toBe(503);
  });

  it('handles GET (405), DELETE (204), notifications (202), initialize, batch, resources, and prompts', async () => {
    const getRes = await app.request('/mcp', {
      method: 'GET',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('allow')).toContain('POST');

    const delRes = await app.request('/mcp', {
      method: 'DELETE',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(delRes.status).toBe(204);

    const notif = await mcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif.status).toBe(202);

    const init = await mcpRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    expect(init.status).toBe(200);
    const initBody = await init.json();
    expect(initBody.result.protocolVersion).toBe('2025-06-18');
    expect(initBody.result.capabilities.tools).toBeDefined();

    const batch = await mcpRequest([
      { jsonrpc: '2.0', id: 'a', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
    ]);
    expect(batch.status).toBe(200);
    const batchBody = await batch.json();
    expect(batchBody.length).toBe(2);
    expect(batchBody[1].result.tools.length).toBe(MANAGEMENT_OPERATIONS.length);

    const resList = await mcpRequest({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
    expect((await resList.json()).result.resources.some((r: any) => r.uri === 'lrs://openapi')).toBe(true);

    const resRead = await mcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: 'lrs://openapi' },
    });
    const resReadBody = await resRead.json();
    expect(JSON.parse(resReadBody.result.contents[0].text).openapi).toBe('3.1.0');

    const promptList = await mcpRequest({ jsonrpc: '2.0', id: 4, method: 'prompts/list' });
    expect((await promptList.json()).result.prompts.length).toBe(3);

    const promptGet = await mcpRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'prompts/get',
      params: { name: 'diagnose_errors', arguments: { range: '1h' } },
    });
    expect((await promptGet.json()).result.messages[0].content.text).toContain('1h');
  });

  it('executes full provider/alias/key round-trip and redacts auth.value by default on MCP', async () => {
    const createRes = await mcpRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'create_provider',
        arguments: {
          channelName: TEST_CHANNEL,
          type: 'openai',
          targetBaseUrl: 'https://example.com/v1',
          models: ['mcp-model'],
          auth: { header: 'authorization', value: 'Bearer super-secret-value' },
        },
      },
    });
    const createBody = await createRes.json();
    expect(createBody.result.isError).toBe(false);
    expect(createBody.result.structuredContent.data.channelName).toBe(TEST_CHANNEL);

    const redactedRes = await mcpRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'get_provider', arguments: { channelName: TEST_CHANNEL } },
    });
    const redactedBody = await redactedRes.json();
    expect(redactedBody.result.isError).toBe(false);
    expect(redactedBody.result.structuredContent.data.auth.value).toBeUndefined();
    expect(redactedBody.result.structuredContent.data.auth.configured).toBe(true);

    const revealedRes = await mcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_provider', arguments: { channelName: TEST_CHANNEL, includeAuth: 'true' } },
    });
    const revealedBody = await revealedRes.json();
    expect(revealedBody.result.structuredContent.data.auth.value).toBe('super-secret-value');

    const aliasRes = await mcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'create_alias',
        arguments: {
          alias: TEST_ALIAS,
          targets: [{ provider: TEST_CHANNEL, model: 'mcp-model' }],
        },
      },
    });
    const aliasId = (await aliasRes.json()).result.structuredContent.data.id;
    expect(typeof aliasId).toBe('number');

    const keyRes = await mcpRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'create_api_key', arguments: { name: TEST_KEY_NAME, cost_quota: 5 } },
    });
    const keyBody = await keyRes.json();
    expect(keyBody.result.isError).toBe(false);
    expect(keyBody.result.structuredContent.data.record.cost_quota).toBe(5);

    const errRes = await mcpRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'get_provider', arguments: { channelName: 'nonexistent-channel' } },
    });
    const errBody = await errRes.json();
    expect(errBody.result.isError).toBe(true);
    expect(errBody.result.structuredContent.error).toContain('not found');
  });
});
