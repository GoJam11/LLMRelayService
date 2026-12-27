/**
 * Unified runtime handlers for all LRS management operations.
 *
 * TypeScript enforces compile-time exhaustiveness via `Record<ManagementOperationId, ManagementHandler>`,
 * so every operation declared in `src/management-schema.ts` MUST have a matching implementation here.
 * Both HTTP `/api/v1/*` (`src/openapi-routes.ts`) and Remote MCP `/mcp` (`src/mcp-routes.ts`)
 * execute through this single layer.
 */

import pkg from '../package.json';
import {
  createProvider,
  deleteProvider,
  ensureProviderConfigsLoaded,
  getProviderInfo,
  getProviders,
  refreshRoutingConfigCache,
  toggleProvider,
  updateProvider,
} from './config';
import {
  getConsoleFilterOptions,
  getConsoleRequest,
  getConsoleUsageStats,
  getMaxDebugRecords,
  getProviderHealthStatuses,
  getRequestDetailStorageUsage,
  listConsoleRequests,
  pruneOldRequestDetails,
  pruneOldRequestRecords,
  type ConsoleRequestDetailResult,
  type RequestSortKey,
  type SortDirection,
} from './console-store';
import {
  createManagedApiKey,
  deleteManagedApiKey,
  getManagedApiKey,
  listManagedApiKeys,
  renameManagedApiKey,
  setApiKeyAllowedModels,
  setApiKeyCostQuota,
} from './api-keys';
import { parseApiKeyCostQuotaLimit } from './api-key-quota';
import {
  createModelAlias,
  deleteModelAlias,
  listModelAliases,
  toggleModelAlias,
  updateModelAlias,
} from './console-model-alias-store';
import {
  getProviderQuotaForChannel,
  listChannelModelsWithMetadata,
  listUpstreamModelsForChannel,
  previewUpstreamModels,
  setChannelModelMetadata,
  testProviderConnectivity,
  type AdminResult,
  type UpstreamModelsPreviewInput,
} from './provider-admin';
import { listBuiltinProviders } from './builtin-providers';
import { normalizeCostViewMode } from './pricing';
import { getGatewayTimeoutSettings, updateGatewayTimeoutSettings } from './gateway-timeouts';
import { getGatewayFailoverPolicy, updateGatewayFailoverPolicy } from './gateway-failover';
import {
  getRequestDetailStorageSettings,
  updateRequestDetailStorageSettings,
} from './gateway-request-detail-storage';
import {
  getGatewayCorsSettings,
  updateGatewayCorsSettings,
} from './gateway-cors';
import {
  MANAGEMENT_OPERATION_MAP,
  splitFlatArgsForOperation,
  type ManagementOperationId,
} from './management-schema';

export type ManagementSource = 'http' | 'mcp';

export interface ManagementExecutionInput {
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: unknown;
  source: ManagementSource;
  origin?: string;
}

export interface ManagementExecutionResult {
  status: 200 | 201 | 400 | 403 | 404 | 502;
  body: Record<string, unknown>;
}

export type ManagementHandler = (
  input: ManagementExecutionInput,
) => Promise<ManagementExecutionResult>;

export const SERVICE_VERSION = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';

function resolveMutationStatus(error: unknown): 400 | 403 | 404 {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('禁止在线修改') || message.includes('read-only')) {
    return 403;
  }
  if (message.includes('不存在') || /does not exist/i.test(message)) {
    return 404;
  }
  return 400;
}

function fromAdminResult(result: AdminResult): ManagementExecutionResult {
  if (result.status >= 400) {
    return { status: result.status, body: (result.body ?? { error: 'Request failed' }) as Record<string, unknown> };
  }
  return { status: 200, body: { data: result.body } };
}

function parseTimestamp(val: string | undefined): number | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (Number.isFinite(num) && num > 0) {
    return num < 10_000_000_000 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return undefined;
}

function parseFilters(query: Record<string, string | undefined>) {
  const route = query.route || undefined;
  const model = query.model || undefined;
  const client = query.client || undefined;
  const apiKeyName = query.api_key_name || undefined;
  const search = query.search || undefined;
  const status = query.status as 'success' | 'error' | undefined;
  const cacheState = query.cache_state as
    | 'hit'
    | 'create'
    | 'miss'
    | 'bypass'
    | 'error'
    | undefined;
  const sortBy = query.sort_by as RequestSortKey | undefined;
  const sortOrder = query.sort_order as SortDirection | undefined;
  const costMode = query.cost_mode ? normalizeCostViewMode(query.cost_mode) : undefined;

  const range = query.range || undefined;
  const rawFrom = query.from || query.start_time || undefined;
  const rawTo = query.to || query.end_time || undefined;

  let created_after = parseTimestamp(rawFrom);
  let created_before = parseTimestamp(rawTo);

  if (range && created_after == null) {
    const now = new Date();
    switch (range) {
      case '1h':
        created_after = now.getTime() - 60 * 60 * 1000;
        break;
      case '24h':
        created_after = now.getTime() - 24 * 60 * 60 * 1000;
        break;
      case '72h':
        created_after = now.getTime() - 72 * 60 * 60 * 1000;
        break;
      case '7d':
        created_after = now.getTime() - 7 * 24 * 60 * 60 * 1000;
        break;
      case '30d':
        created_after = now.getTime() - 30 * 24 * 60 * 60 * 1000;
        break;
      case 'today': {
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        created_after = start;
        break;
      }
      case 'yesterday': {
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 1;
        created_after = start;
        created_before = end;
        break;
      }
      case 'this_month': {
        const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        created_after = start;
        break;
      }
    }
  }

  return {
    route,
    model,
    client,
    api_key_name: apiKeyName,
    created_after,
    created_before,
    search,
    status,
    cache_state: cacheState,
    sort_by: sortBy,
    sort_order: sortOrder,
    cost_mode: costMode,
  };
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseNumericId(raw: string | undefined): number | null {
  if (!raw) return null;
  const id = Number.parseInt(raw, 10);
  return Number.isFinite(id) ? id : null;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function truncateRequestDetailPayloads(
  detail: ConsoleRequestDetailResult,
  maxChars: number,
): ConsoleRequestDetailResult {
  const nextRecord = { ...detail.record };

  if (typeof nextRecord.original_payload === 'string' && nextRecord.original_payload.length > maxChars) {
    nextRecord.original_payload = `${nextRecord.original_payload.slice(0, maxChars)}... [truncated]`;
    nextRecord.original_payload_truncated = true;
  }
  if (typeof nextRecord.forwarded_payload === 'string' && nextRecord.forwarded_payload.length > maxChars) {
    nextRecord.forwarded_payload = `${nextRecord.forwarded_payload.slice(0, maxChars)}... [truncated]`;
    nextRecord.forwarded_payload_truncated = true;
  }
  if (typeof nextRecord.response_payload === 'string' && nextRecord.response_payload.length > maxChars) {
    nextRecord.response_payload = `${nextRecord.response_payload.slice(0, maxChars)}... [truncated]`;
    nextRecord.response_payload_truncated = true;
  }

  return {
    ...detail,
    record: nextRecord,
  };
}

export const MANAGEMENT_HANDLERS: Record<ManagementOperationId, ManagementHandler> = {
  // ── System ────────────────────────────────────────────────────────────────
  get_health: async () => ({ status: 200, body: { status: 'ok' } }),

  get_system_info: async ({ origin }) => {
    await ensureProviderConfigsLoaded();
    const [providers, aliases, keys, failover, storage] = await Promise.all([
      Promise.resolve(getProviders()),
      listModelAliases(),
      listManagedApiKeys(),
      getGatewayFailoverPolicy(),
      getRequestDetailStorageSettings(),
    ]);
    const base = (origin ?? '').replace(/\/+$/, '') || 'http://localhost:3300';

    return {
      status: 200,
      body: {
        data: {
          name: 'LLM Relay Service',
          version: SERVICE_VERSION,
          status: 'ok',
          counts: {
            providers: providers.length,
            enabledProviders: providers.filter((p) => p.enabled).length,
            aliases: aliases.length,
            enabledAliases: aliases.filter((a) => a.enabled).length,
            apiKeys: keys.length,
          },
          failoverEnabled: failover.enabled,
          retentionMaxRecords: storage.maxRecords,
          endpoints: {
            openapi: `${base}/openapi.json`,
            llmsTxt: `${base}/llms.txt`,
            mcp: `${base}/mcp`,
            managementApi: `${base}/api/v1`,
            openaiProxy: `${base}/v1`,
            anthropicProxy: `${base}/anthropic`,
            explicitProviderProxy: `${base}/providers/{channelName}`,
          },
        },
      },
    };
  },

  // ── Providers ─────────────────────────────────────────────────────────────
  list_builtin_providers: async () => ({
    status: 200,
    body: { data: listBuiltinProviders() },
  }),

  list_providers: async () => {
    await ensureProviderConfigsLoaded();
    const providers = getProviders();
    const healthStatuses = await getProviderHealthStatuses();
    return {
      status: 200,
      body: {
        data: providers.map((provider) => ({
          ...provider,
          healthStatus: healthStatuses[provider.channelName] ?? 'no-data',
        })),
      },
    };
  },

  get_provider: async ({ params, query, source }) => {
    await ensureProviderConfigsLoaded();
    const channelName = params?.channelName ?? '';
    const includeAuthRaw = query?.includeAuth?.trim().toLowerCase();
    // Preserve HTTP backward compatibility (default true) while redacting secrets by default on MCP.
    const includeAuthValue = includeAuthRaw === 'true'
      ? true
      : includeAuthRaw === 'false'
        ? false
        : source === 'http';

    const provider = getProviderInfo(channelName, { includeAuthValue });
    if (!provider) {
      return { status: 404, body: { error: 'Provider not found' } };
    }
    return { status: 200, body: { data: provider } };
  },

  create_provider: async ({ body }) => {
    try {
      const provider = await createProvider(asObject(body) as any);
      return { status: 201, body: { data: provider } };
    } catch (error) {
      return {
        status: resolveMutationStatus(error),
        body: { error: error instanceof Error ? error.message : String(error) },
      };
    }
  },

  update_provider: async ({ params, body }) => {
    const channelName = params?.channelName ?? '';
    try {
      const provider = await updateProvider(channelName, asObject(body) as any);
      return { status: 200, body: { data: provider } };
    } catch (error) {
      return {
        status: resolveMutationStatus(error),
        body: { error: error instanceof Error ? error.message : String(error) },
      };
    }
  },

  delete_provider: async ({ params }) => {
    const channelName = params?.channelName ?? '';
    try {
      await deleteProvider(channelName);
      return { status: 200, body: { data: { ok: true } } };
    } catch (error) {
      return {
        status: resolveMutationStatus(error),
        body: { error: error instanceof Error ? error.message : String(error) },
      };
    }
  },

  toggle_provider: async ({ params, body }) => {
    const channelName = params?.channelName ?? '';
    const { enabled } = asObject(body);
    if (typeof enabled !== 'boolean') {
      return { status: 400, body: { error: 'enabled must be a boolean' } };
    }
    try {
      const provider = await toggleProvider(channelName, enabled);
      return { status: 200, body: { data: provider } };
    } catch (error) {
      return {
        status: resolveMutationStatus(error),
        body: { error: error instanceof Error ? error.message : String(error) },
      };
    }
  },

  test_provider: async ({ params, body }) => {
    const channelName = params?.channelName ?? '';
    const payload = asObject(body);
    const model = typeof payload.model === 'string' && payload.model.trim() ? payload.model : undefined;
    const type = payload.type === 'openai' || payload.type === 'anthropic' ? payload.type : undefined;
    const result = await testProviderConnectivity(channelName, model, type);
    return fromAdminResult(result);
  },

  get_provider_quota: async ({ params, query }) => {
    const channelName = params?.channelName ?? '';
    const refresh = query?.refresh === 'true';
    const result = await getProviderQuotaForChannel(channelName, { refresh });
    return fromAdminResult(result);
  },

  list_upstream_models: async ({ params }) => {
    const channelName = params?.channelName ?? '';
    const result = await listUpstreamModelsForChannel(channelName);
    return fromAdminResult(result);
  },

  preview_upstream_models: async ({ body }) => {
    const result = await previewUpstreamModels(asObject(body) as UpstreamModelsPreviewInput);
    return fromAdminResult(result);
  },

  // ── Models ────────────────────────────────────────────────────────────────
  list_models: async () => ({
    status: 200,
    body: { data: await listChannelModelsWithMetadata() },
  }),

  set_model_metadata: async ({ params, body }) => {
    const channelName = params?.channelName ?? '';
    const modelId = params?.modelId ?? '';
    const result = await setChannelModelMetadata(channelName, modelId, asObject(body));
    return fromAdminResult(result);
  },

  // ── Aliases ───────────────────────────────────────────────────────────────
  list_aliases: async () => ({
    status: 200,
    body: { data: await listModelAliases() },
  }),

  create_alias: async ({ body }) => {
    try {
      const alias = await createModelAlias(asObject(body) as any);
      await refreshRoutingConfigCache();
      return { status: 201, body: { data: alias } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  update_alias: async ({ params, body }) => {
    const id = parseNumericId(params?.id);
    if (id === null) {
      return { status: 400, body: { error: 'Invalid id' } };
    }
    try {
      const alias = await updateModelAlias(id, asObject(body) as any);
      await refreshRoutingConfigCache();
      return { status: 200, body: { data: alias } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  toggle_alias: async ({ params, body }) => {
    const id = parseNumericId(params?.id);
    if (id === null) {
      return { status: 400, body: { error: 'Invalid id' } };
    }
    const { enabled } = asObject(body);
    if (typeof enabled !== 'boolean') {
      return { status: 400, body: { error: 'enabled must be a boolean' } };
    }
    try {
      const alias = await toggleModelAlias(id, enabled);
      await refreshRoutingConfigCache();
      return { status: 200, body: { data: alias } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  delete_alias: async ({ params }) => {
    const id = parseNumericId(params?.id);
    if (id === null) {
      return { status: 400, body: { error: 'Invalid id' } };
    }
    try {
      await deleteModelAlias(id);
      await refreshRoutingConfigCache();
      return { status: 200, body: { data: { ok: true } } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  // ── API Keys ──────────────────────────────────────────────────────────────
  list_api_keys: async () => ({
    status: 200,
    body: { data: await listManagedApiKeys() },
  }),

  get_api_key: async ({ params }) => {
    const key = await getManagedApiKey(params?.id ?? '');
    if (!key) {
      return { status: 404, body: { error: 'API key not found' } };
    }
    return { status: 200, body: { data: key } };
  },

  create_api_key: async ({ body }) => {
    const payload = asObject(body);
    const name = String(payload.name ?? '').trim();
    if (!name) {
      return { status: 400, body: { error: 'Key name is required' } };
    }
    try {
      const created = await createManagedApiKey(name, payload.cost_quota);
      return { status: 201, body: { data: created } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  rename_api_key: async ({ params, body }) => {
    const payload = asObject(body);
    const name = String(payload.name ?? '').trim();
    if (!name) {
      return { status: 400, body: { error: 'Key name is required' } };
    }
    const updated = await renameManagedApiKey(params?.id ?? '', name);
    if (!updated) {
      return { status: 404, body: { error: 'API key not found' } };
    }
    return { status: 200, body: { data: updated } };
  },

  delete_api_key: async ({ params }) => {
    const deleted = await deleteManagedApiKey(params?.id ?? '');
    if (!deleted) {
      return { status: 404, body: { error: 'API key not found' } };
    }
    return { status: 200, body: { data: { ok: true } } };
  },

  set_api_key_allowed_models: async ({ params, body }) => {
    const { models } = asObject(body);
    if (!Array.isArray(models) || models.some((m) => typeof m !== 'string')) {
      return { status: 400, body: { error: 'models must be an array of strings' } };
    }
    const updated = await setApiKeyAllowedModels(params?.id ?? '', models as string[]);
    if (!updated) {
      return { status: 404, body: { error: 'API key not found' } };
    }
    return { status: 200, body: { data: updated } };
  },

  set_api_key_quota: async ({ params, body }) => {
    const { cost_quota } = asObject(body);
    const parsed = parseApiKeyCostQuotaLimit(cost_quota);
    if (!parsed.ok) {
      return { status: 400, body: { error: parsed.error } };
    }
    const updated = await setApiKeyCostQuota(params?.id ?? '', parsed.value);
    if (!updated) {
      return { status: 404, body: { error: 'API key not found' } };
    }
    return { status: 200, body: { data: updated } };
  },

  // ── Settings ──────────────────────────────────────────────────────────────
  get_timeout_settings: async () => ({
    status: 200,
    body: { data: await getGatewayTimeoutSettings() },
  }),

  update_timeout_settings: async ({ body }) => {
    try {
      return { status: 200, body: { data: await updateGatewayTimeoutSettings(asObject(body) as any) } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  get_failover_policy: async () => ({
    status: 200,
    body: { data: await getGatewayFailoverPolicy() },
  }),

  update_failover_policy: async ({ body }) => {
    try {
      return { status: 200, body: { data: await updateGatewayFailoverPolicy(asObject(body) as any) } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  get_storage_settings: async () => {
    const [settings, usage] = await Promise.all([
      getRequestDetailStorageSettings(),
      getRequestDetailStorageUsage(),
    ]);
    return { status: 200, body: { data: { ...settings, usage } } };
  },

  update_storage_settings: async ({ body }) => {
    try {
      const settings = await updateRequestDetailStorageSettings(asObject(body) as any);
      if (settings.maxRecords > 0) {
        void pruneOldRequestRecords().catch((error) => {
          console.warn('[CONSOLE_RECORD_PRUNE_ERR]', error);
        });
      }
      if (settings.maxDetailBytes > 0) {
        void pruneOldRequestDetails().catch((error) => {
          console.warn('[CONSOLE_DETAIL_PRUNE_ERR]', error);
        });
      }
      const usage = await getRequestDetailStorageUsage();
      return { status: 200, body: { data: { ...settings, usage } } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  prune_request_details: async () => {
    try {
      const recordResult = await pruneOldRequestRecords();
      const result = await pruneOldRequestDetails({ drainAll: true });
      const usage = await getRequestDetailStorageUsage();
      return { status: 200, body: { data: { ...result, deletedRecords: recordResult.deletedRows, usage } } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  get_cors_settings: async () => ({
    status: 200,
    body: { data: await getGatewayCorsSettings() },
  }),

  update_cors_settings: async ({ body }) => {
    try {
      return { status: 200, body: { data: await updateGatewayCorsSettings(asObject(body) as any) } };
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  },

  // ── Observability ─────────────────────────────────────────────────────────
  list_requests: async ({ query }) => {
    const q = query ?? {};
    const limit = Number.parseInt(q.limit || '50', 10) || 50;
    const offset = Number.parseInt(q.offset || '0', 10) || 0;
    const filters = parseFilters(q);

    const result = await listConsoleRequests(
      limit,
      offset,
      filters,
      filters.sort_by,
      filters.sort_order,
    );
    return {
      status: 200,
      body: { data: result.requests, total: result.total, limit, offset },
    };
  },

  get_request: async ({ params, query }) => {
    const costMode = query?.cost_mode ? normalizeCostViewMode(query.cost_mode) : undefined;
    const detail = await getConsoleRequest(params?.requestId ?? '', { costMode });
    if (!detail) {
      return { status: 404, body: { error: 'Request not found' } };
    }
    const maxPayloadChars = parsePositiveInt(query?.maxPayloadChars);
    const result = maxPayloadChars
      ? truncateRequestDetailPayloads(detail, maxPayloadChars)
      : detail;
    return { status: 200, body: { data: result } };
  },

  get_stats: async ({ query }) => {
    const filters = parseFilters(query ?? {});
    const usage = await getConsoleUsageStats(filters);
    return { status: 200, body: { data: usage } };
  },

  get_filters: async () => ({
    status: 200,
    body: { data: await getConsoleFilterOptions() },
  }),
};

export async function executeManagementOperation(
  id: ManagementOperationId,
  input: ManagementExecutionInput,
): Promise<ManagementExecutionResult> {
  const handler = MANAGEMENT_HANDLERS[id];
  return handler(input);
}

export async function executeManagementOperationFromFlatArgs(
  id: ManagementOperationId,
  flatArgs: Record<string, unknown> = {},
  source: ManagementSource = 'mcp',
  origin?: string,
): Promise<ManagementExecutionResult> {
  const op = MANAGEMENT_OPERATION_MAP[id];
  const split = splitFlatArgsForOperation(op, flatArgs);
  if (!split.ok) {
    return { status: 400, body: { error: split.error } };
  }
  return executeManagementOperation(id, {
    params: split.params,
    query: split.query,
    body: split.body,
    source,
    origin,
  });
}
