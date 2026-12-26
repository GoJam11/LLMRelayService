import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import {
  buildLlmsTxt,
  buildOpenApiDocument,
  MANAGEMENT_OPERATIONS,
  type ManagementOperation,
} from './management-schema';
import { executeManagementOperation, SERVICE_VERSION } from './management-handlers';

function getGatewayKey(): string {
  return process.env.GATEWAY_API_KEY ?? '';
}

export function isAdminGatewayKeyConfigured(): boolean {
  return getGatewayKey().length > 0;
}

export function extractAdminToken(c: Context, options: { allowXApiKey?: boolean } = {}): string | null {
  const auth = c.req.header('authorization');
  if (auth) {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) return match[1].trim();
  }
  if (options.allowXApiKey) {
    const xApiKey = c.req.header('x-api-key')?.trim();
    if (xApiKey) return xApiKey;
  }
  return null;
}

export function isAdminTokenValid(c: Context, options: { allowXApiKey?: boolean } = {}): boolean {
  if (!isAdminGatewayKeyConfigured()) return false;
  const token = extractAdminToken(c, options);
  return token !== null && token === getGatewayKey();
}

export function resolveRequestOrigin(c: Context): string {
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = c.req.header('x-forwarded-host')?.split(',')[0]?.trim();
  if (forwardedProto && forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  try {
    return new URL(c.req.url).origin;
  } catch {
    return 'http://localhost:3300';
  }
}

function bearerAuthMiddleware() {
  return async (c: Context, next: Next) => {
    if (!isAdminGatewayKeyConfigured()) {
      return c.json({ error: 'GATEWAY_API_KEY not configured' }, 503);
    }
    if (!isAdminTokenValid(c)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    await next();
  };
}

function bindOperationRoute(router: Hono, op: ManagementOperation): void {
  router.on(op.method, op.path, async (c: Context) => {
    const params = c.req.param() as Record<string, string>;
    const query = c.req.query();
    let body: unknown = undefined;

    if (op.method !== 'GET' && op.method !== 'DELETE') {
      body = await c.req.json().catch(() => ({}));
    }

    const result = await executeManagementOperation(op.id, {
      params,
      query,
      body,
      source: 'http',
      origin: resolveRequestOrigin(c),
    });

    return c.json(result.body, result.status);
  });
}

function handleOpenApiJson(c: Context): Response {
  const origin = resolveRequestOrigin(c);
  const spec = buildOpenApiDocument({ origin, version: SERVICE_VERSION });
  return c.json(spec, 200, { 'Cache-Control': 'no-store' });
}

function handleLlmsTxt(c: Context): Response {
  const origin = resolveRequestOrigin(c);
  const markdown = buildLlmsTxt({ origin, version: SERVICE_VERSION });
  return c.text(markdown, 200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
}

export function registerOpenApiRoutes(app: Hono<any>): void {
  // Public AI & OpenAPI discovery endpoints at root (before auth & SPA fallback).
  app.get('/openapi.json', handleOpenApiJson);
  app.get('/llms.txt', handleLlmsTxt);

  const v1 = new Hono();

  // Public discovery aliases under /api/v1.
  v1.get('/openapi.json', handleOpenApiJson);
  v1.get('/llms.txt', handleLlmsTxt);

  // Public operations from SSOT (e.g. GET /api/v1/health).
  for (const op of MANAGEMENT_OPERATIONS) {
    if (!op.auth) {
      bindOperationRoute(v1, op);
    }
  }

  // All remaining /api/v1/* endpoints require Bearer GATEWAY_API_KEY auth.
  v1.use('*', bearerAuthMiddleware());

  for (const op of MANAGEMENT_OPERATIONS) {
    if (op.auth) {
      bindOperationRoute(v1, op);
    }
  }

  // /api/v1 是纯管理面，未注册路径直接返回 404 JSON，避免掉进全局 SPA / 网关代理兜底。
  v1.all('*', (c) => c.json({ error: `No such endpoint: ${c.req.method} ${new URL(c.req.url).pathname}` }, 404));

  app.route('/api/v1', v1);
}
