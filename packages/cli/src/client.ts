import {
  interpolatePath,
  MANAGEMENT_OPERATION_MAP,
  MANAGEMENT_OPERATIONS,
  type ManagementOperationId,
} from '../../../src/management-schema';
import { normalizeBaseUrl } from './config';

export { MANAGEMENT_OPERATIONS, MANAGEMENT_OPERATION_MAP, type ManagementOperationId };

export interface LrsClientOptions {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

export class LrsApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'LrsApiError';
  }
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  requireAuth?: boolean;
}

function appendQuery(url: string, query?: RequestOptions['query']): string {
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

export class LrsClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: LrsClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.token = options.token?.trim() ?? '';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private assertConfigured(requireAuth: boolean): void {
    if (!this.baseUrl) {
      throw new Error('Missing LRS URL. Run `lrs auth login --url <URL> --token <GATEWAY_API_KEY>` or pass --url / LRS_URL.');
    }
    if (requireAuth && !this.token) {
      throw new Error('Missing LRS token. Run `lrs auth login --url <URL> --token <GATEWAY_API_KEY>` or pass --token / LRS_API_KEY.');
    }
  }

  async rawRequest<T = unknown>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<T> {
    const requireAuth = options.requireAuth !== false;
    this.assertConfigured(requireAuth);

    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const fullPath = normalizedPath.startsWith('/api/v1') || normalizedPath === '/openapi.json' || normalizedPath === '/llms.txt'
      ? normalizedPath
      : `/api/v1${normalizedPath}`;
    const url = appendQuery(`${this.baseUrl}${fullPath}`, options.query);

    const headers: Record<string, string> = {};
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const upperMethod = method.toUpperCase();
    let serializedBody: string | undefined;
    if (options.body !== undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(options.body);
    }

    const res = await this.fetchImpl(url, {
      method: upperMethod,
      headers,
      body: serializedBody,
    });

    const contentType = res.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');
    const payload = isJson ? await res.json().catch(() => null) : await res.text().catch(() => '');

    if (!res.ok) {
      const errorMsg =
        payload && typeof payload === 'object' && 'error' in payload && typeof (payload as { error: unknown }).error === 'string'
          ? (payload as { error: string }).error
          : typeof payload === 'string' && payload.trim()
            ? payload.trim()
            : `HTTP ${res.status} ${res.statusText}`;
      throw new LrsApiError(res.status, errorMsg, payload);
    }

    return payload as T;
  }

  async callOperation<T = unknown>(
    id: ManagementOperationId,
    options: {
      params?: Record<string, unknown>;
      query?: RequestOptions['query'];
      body?: unknown;
    } = {},
  ): Promise<T> {
    const op = MANAGEMENT_OPERATION_MAP[id];
    const resolvedPath = interpolatePath(op.path, options.params);
    return this.rawRequest<T>(op.method, `/api/v1${resolvedPath}`, {
      query: options.query,
      body: options.body,
      requireAuth: op.auth,
    });
  }

  async fetchOpenApi(): Promise<Record<string, unknown>> {
    return this.rawRequest<Record<string, unknown>>('GET', '/openapi.json', { requireAuth: false });
  }

  async fetchLlmsTxt(): Promise<string> {
    return this.rawRequest<string>('GET', '/llms.txt', { requireAuth: false });
  }
}
