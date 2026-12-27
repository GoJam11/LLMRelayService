import { getCachedGatewayCorsSettings } from './gateway-cors';

const DEFAULT_CORS_ALLOW_HEADERS = [
  'Content-Type',
  'Accept',
  'Authorization',
  'X-API-Key',
  'Anthropic-Version',
  'Anthropic-Beta',
  'Anthropic-Dangerous-Direct-Browser-Access',
  'OpenAI-Beta',
  'OpenAI-Organization',
  'OpenAI-Project',
  'X-Request-ID',
  'Mcp-Session-Id',
  'MCP-Protocol-Version',
  'Last-Event-ID',
].join(', ');

const CORS_BASE_HEADERS = {
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

function getAllowedRequestHeaders(request?: Request): string {
  return request?.headers.get('access-control-request-headers')?.trim() || DEFAULT_CORS_ALLOW_HEADERS;
}

function appendVaryOrigin(headers: Headers): void {
  const existing = headers.get('Vary');
  if (!existing) {
    headers.set('Vary', 'Origin');
    return;
  }
  const parts = existing.split(',').map((item) => item.trim().toLowerCase());
  if (!parts.includes('origin')) {
    headers.set('Vary', `${existing}, Origin`);
  }
}

export function resolveAllowOriginHeader(
  allowOriginSetting: string,
  request?: Request,
): { allowed: boolean; headerValue: string | null; varyOrigin: boolean } {
  const trimmed = allowOriginSetting.trim();
  if (!trimmed || trimmed === '*') {
    return { allowed: true, headerValue: '*', varyOrigin: false };
  }

  const allowedOrigins = trimmed
    .split(/[,\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);

  if (allowedOrigins.length === 0) {
    return { allowed: false, headerValue: null, varyOrigin: true };
  }

  const requestOrigin = request?.headers.get('origin')?.trim();
  if (!requestOrigin) {
    if (allowedOrigins.length === 1) {
      return { allowed: true, headerValue: allowedOrigins[0]!, varyOrigin: true };
    }
    return { allowed: false, headerValue: null, varyOrigin: true };
  }

  const lowerReq = requestOrigin.toLowerCase();
  const matched = allowedOrigins.some((candidate) => candidate.toLowerCase() === lowerReq);
  return matched
    ? { allowed: true, headerValue: requestOrigin, varyOrigin: true }
    : { allowed: false, headerValue: null, varyOrigin: true };
}

export function applyCorsHeaders(headers: Headers, request?: Request): void {
  const cors = getCachedGatewayCorsSettings();
  if (!cors.enabled) {
    return;
  }

  const resolved = resolveAllowOriginHeader(cors.allowOrigin, request);
  if (resolved.varyOrigin) {
    appendVaryOrigin(headers);
  }
  if (!resolved.allowed || !resolved.headerValue) {
    return;
  }

  headers.set('Access-Control-Allow-Origin', resolved.headerValue);
  Object.entries(CORS_BASE_HEADERS).forEach(([key, value]) => headers.set(key, value));
  headers.set('Access-Control-Allow-Headers', getAllowedRequestHeaders(request));
}

export function withCorsHeaders(response: Response, request?: Request): Response {
  const headers = new Headers(response.headers);
  applyCorsHeaders(headers, request);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function createCorsPreflightResponse(request?: Request): Response {
  const cors = getCachedGatewayCorsSettings();
  if (!cors.enabled) {
    return new Response(null, { status: 204 });
  }
  const headers = new Headers();
  applyCorsHeaders(headers, request);
  return new Response(null, { status: 200, headers });
}
