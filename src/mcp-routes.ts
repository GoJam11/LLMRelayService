/**
 * Stateless Remote MCP server over Streamable HTTP (`/mcp`).
 *
 * Exposes all LRS management operations as MCP tools derived directly from
 * `src/management-schema.ts` (Single Source of Truth), plus curated read-only
 * resources and operator prompts.
 */

import type { Context, Hono } from 'hono';
import {
  buildMcpToolDefinitions,
  buildOpenApiDocument,
  MANAGEMENT_OPERATION_MAP,
  type ManagementOperationId,
} from './management-schema';
import {
  executeManagementOperation,
  executeManagementOperationFromFlatArgs,
  SERVICE_VERSION,
} from './management-handlers';
import {
  isAdminGatewayKeyConfigured,
  isAdminTokenValid,
  resolveRequestOrigin,
} from './openapi-routes';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

const MCP_INSTRUCTIONS = [
  'You are connected to an LLM Relay Service (LRS) instance.',
  'Always inspect current state (get_system_info, list_providers, list_aliases) before making mutations.',
  'Prefer disabling (toggle_provider / toggle_alias with enabled=false) over deleting resources unless explicitly requested.',
  'After creating or updating a provider, call test_provider to verify upstream reachability.',
  'Provider auth secrets are redacted by default in get_provider; pass includeAuth="true" only when explicitly required.',
  'When reading request audit details via get_request, pass maxPayloadChars (e.g. 4000) to avoid huge payloads.',
].join('\n');

const MCP_RESOURCES = [
  {
    uri: 'lrs://system',
    name: 'LRS System Overview',
    description: 'Live version, resource counts, failover status, and discovery endpoints.',
    mimeType: 'application/json',
  },
  {
    uri: 'lrs://providers',
    name: 'LRS Provider Channels',
    description: 'Configured upstream provider channels and 1h health status (secrets omitted).',
    mimeType: 'application/json',
  },
  {
    uri: 'lrs://aliases',
    name: 'LRS Model Aliases',
    description: 'Virtual model aliases and their ordered multi-target failover chains.',
    mimeType: 'application/json',
  },
  {
    uri: 'lrs://openapi',
    name: 'LRS OpenAPI 3.1 Specification',
    description: 'Full OpenAPI 3.1.0 schema generated from src/management-schema.ts.',
    mimeType: 'application/json',
  },
] as const;

const MCP_PROMPTS = [
  {
    name: 'diagnose_errors',
    description: 'Inspect recent failed requests, stats, and provider health to diagnose gateway issues.',
    arguments: [
      {
        name: 'range',
        description: 'Time range to inspect (e.g. 1h, 24h, 7d). Defaults to 24h.',
        required: false,
      },
    ],
  },
  {
    name: 'add_and_verify_provider',
    description: 'Safely add a new upstream provider channel and verify it with a connectivity probe.',
    arguments: [
      {
        name: 'channelName',
        description: 'Target channel identifier.',
        required: true,
      },
      {
        name: 'type',
        description: 'Upstream protocol: openai or anthropic.',
        required: true,
      },
    ],
  },
  {
    name: 'cost_and_quota_audit',
    description: 'Review spending by model/channel and check managed API key quotas for risk of overage.',
    arguments: [
      {
        name: 'range',
        description: 'Time range to inspect (e.g. 24h, 7d, 30d, this_month). Defaults to 7d.',
        required: false,
      },
    ],
  },
] as const;

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function jsonRpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === 'string' && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

async function handleRpcCall(
  msg: JsonRpcRequest,
  origin: string,
): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    const id = isPlainObject(msg) && (typeof msg.id === 'string' || typeof msg.id === 'number' || msg.id === null)
      ? msg.id
      : null;
    return jsonRpcError(id, -32600, 'Invalid Request');
  }

  // Notifications omit `id` and expect no response body.
  const isNotification = msg.id === undefined;
  const id = isNotification ? null : (msg.id as string | number | null);
  const params = isPlainObject(msg.params) ? msg.params : {};

  if (isNotification) {
    return null;
  }

  switch (msg.method) {
    case 'initialize': {
      const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: 'llm-relay-service',
          version: SERVICE_VERSION,
        },
        instructions: MCP_INSTRUCTIONS,
      });
    }

    case 'ping':
      return jsonRpcResult(id, {});

    case 'tools/list':
      return jsonRpcResult(id, {
        tools: buildMcpToolDefinitions(),
      });

    case 'tools/call': {
      const toolName = params.name;
      if (typeof toolName !== 'string' || !Object.prototype.hasOwnProperty.call(MANAGEMENT_OPERATION_MAP, toolName)) {
        return jsonRpcError(id, -32602, `Unknown tool: ${String(toolName)}`);
      }
      const args = params.arguments === undefined ? {} : params.arguments;
      if (!isPlainObject(args)) {
        return jsonRpcError(id, -32602, 'Tool arguments must be a JSON object');
      }

      const execResult = await executeManagementOperationFromFlatArgs(
        toolName as ManagementOperationId,
        args,
        'mcp',
        origin,
      );

      const content = [
        {
          type: 'text',
          text: JSON.stringify(execResult.body, null, 2),
        },
      ];

      return jsonRpcResult(id, {
        content,
        ...(isPlainObject(execResult.body) ? { structuredContent: execResult.body } : {}),
        isError: execResult.status >= 400,
      });
    }

    case 'resources/list':
      return jsonRpcResult(id, { resources: MCP_RESOURCES });

    case 'resources/read': {
      const uri = typeof params.uri === 'string' ? params.uri : '';
      let payload: unknown;

      if (uri === 'lrs://system') {
        payload = (await executeManagementOperation('get_system_info', { source: 'mcp', origin })).body;
      } else if (uri === 'lrs://providers') {
        payload = (await executeManagementOperation('list_providers', { source: 'mcp', origin })).body;
      } else if (uri === 'lrs://aliases') {
        payload = (await executeManagementOperation('list_aliases', { source: 'mcp', origin })).body;
      } else if (uri === 'lrs://openapi') {
        payload = buildOpenApiDocument({ origin, version: SERVICE_VERSION });
      } else {
        return jsonRpcError(id, -32002, `Resource not found: ${uri}`);
      }

      return jsonRpcResult(id, {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      });
    }

    case 'prompts/list':
      return jsonRpcResult(id, { prompts: MCP_PROMPTS });

    case 'prompts/get': {
      const promptName = typeof params.name === 'string' ? params.name : '';
      const promptArgs = isPlainObject(params.arguments) ? params.arguments : {};

      if (promptName === 'diagnose_errors') {
        const range = typeof promptArgs.range === 'string' && promptArgs.range.trim() ? promptArgs.range.trim() : '24h';
        return jsonRpcResult(id, {
          description: 'Diagnose recent LRS request failures and provider health.',
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Please diagnose errors on this LRS instance over the past "${range}". Start by calling list_providers, get_stats (range="${range}"), and list_requests (range="${range}", status="error", limit=20). For any failing request IDs, call get_request with maxPayloadChars=2000 and summarize root causes and recommended fixes.`,
              },
            },
          ],
        });
      }

      if (promptName === 'add_and_verify_provider') {
        const channelName = String(promptArgs.channelName ?? '').trim();
        const type = String(promptArgs.type ?? '').trim();
        if (!channelName || !type) {
          return jsonRpcError(id, -32602, 'channelName and type arguments are required');
        }
        return jsonRpcResult(id, {
          description: 'Add and verify a new upstream provider channel.',
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Please inspect existing channels via list_providers first. Then add a "${type}" provider channel named "${channelName}" using create_provider (ask me for targetBaseUrl, models, and secret credential if missing — never echo secrets back). After creating it, call test_provider to verify connectivity and report latency and status.`,
              },
            },
          ],
        });
      }

      if (promptName === 'cost_and_quota_audit') {
        const range = typeof promptArgs.range === 'string' && promptArgs.range.trim() ? promptArgs.range.trim() : '7d';
        return jsonRpcResult(id, {
          description: 'Audit LRS spending and managed API key quotas.',
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Please audit spending on this LRS instance for range "${range}". Call get_stats (range="${range}"), list_api_keys, and list_models. Highlight top cost drivers, cache hit efficiency, and any managed API keys near or missing a USD cost quota.`,
              },
            },
          ],
        });
      }

      return jsonRpcError(id, -32602, `Unknown prompt: ${promptName}`);
    }

    default:
      return jsonRpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

function unauthorizedMcpResponse(c: Context): Response {
  return c.json(
    jsonRpcError(null, -32001, 'Unauthorized: provide GATEWAY_API_KEY via Authorization: Bearer or x-api-key'),
    401,
    { 'WWW-Authenticate': 'Bearer realm="LRS MCP"' },
  );
}

export function registerMcpRoutes(app: Hono<any>): void {
  app.on(['POST', 'GET', 'DELETE'], '/mcp', async (c) => {
    if (!isAdminGatewayKeyConfigured()) {
      return c.json(
        jsonRpcError(null, -32000, 'GATEWAY_API_KEY not configured on server'),
        503,
      );
    }
    if (!isAdminTokenValid(c, { allowXApiKey: true })) {
      return unauthorizedMcpResponse(c);
    }

    if (c.req.method === 'DELETE') {
      return c.body(null, 204);
    }

    if (c.req.method === 'GET') {
      return c.json(
        { error: 'Stateless Streamable HTTP MCP server: send JSON-RPC requests via POST /mcp.' },
        405,
        { Allow: 'POST, DELETE, OPTIONS' },
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(jsonRpcError(null, -32700, 'Parse error: invalid JSON'), 400);
    }

    const origin = resolveRequestOrigin(c);

    if (Array.isArray(rawBody)) {
      if (rawBody.length === 0) {
        return c.json(jsonRpcError(null, -32600, 'Invalid Request: empty batch'), 400);
      }
      const responses: JsonRpcResponse[] = [];
      for (const entry of rawBody) {
        const res = await handleRpcCall(entry as JsonRpcRequest, origin);
        if (res !== null) responses.push(res);
      }
      if (responses.length === 0) {
        return c.body(null, 202);
      }
      return c.json(responses, 200, { 'MCP-Protocol-Version': DEFAULT_PROTOCOL_VERSION });
    }

    const response = await handleRpcCall(rawBody as JsonRpcRequest, origin);
    if (response === null) {
      return c.body(null, 202);
    }

    const requestedVersion =
      isPlainObject(rawBody) && rawBody.method === 'initialize' && isPlainObject(rawBody.params)
        ? negotiateProtocolVersion(rawBody.params.protocolVersion)
        : (c.req.header('mcp-protocol-version') || DEFAULT_PROTOCOL_VERSION);

    return c.json(response, 200, { 'MCP-Protocol-Version': requestedVersion });
  });
}
