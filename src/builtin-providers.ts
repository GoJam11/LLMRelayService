/**
 * Built-in provider registry for LLM Relay Service (LRS).
 *
 * IMPORTANT: Keep this module strictly dependency-free (no Hono, DB, Bun, or Node imports)
 * so it can be shared cleanly by `config.ts`, `management-schema.ts`, `provider-quota.ts`,
 * API handlers, and tests.
 */

export type ProviderChannelKind = 'builtin' | 'custom';
export type BuiltinProviderUpstreamType = 'openai' | 'anthropic';
export type BuiltinProviderAuthHeader = 'authorization' | 'x-api-key';

export interface BuiltinProviderCapabilities {
  quota: boolean;
  /** Adapter supports moving Anthropic system prompts into the first user turn (e.g. CLIProxyAPI / CPA). */
  claudeCodeCompat?: boolean;
  /** Upstream response reports actual/discounted billing cost (e.g. Vercel AI Gateway `usage.gateway_cost` / `usage.cost`). */
  upstreamCostReporting?: boolean;
}

export interface BuiltinProviderEndpoint {
  type: BuiltinProviderUpstreamType;
  baseUrl: string;
  matchBaseUrls?: readonly string[];
  defaultAuthHeader: BuiltinProviderAuthHeader;
}

export interface BuiltinProviderDefinition {
  id: string;
  label: string;
  /** Primary protocol (mirrors `endpoints[0].type` for backwards compatibility). */
  type: BuiltinProviderUpstreamType;
  /** Primary base URL (mirrors `endpoints[0].baseUrl` for backwards compatibility). */
  baseUrl: string;
  matchBaseUrls?: readonly string[];
  suggestedName: string;
  defaultAuthHeader: BuiltinProviderAuthHeader;
  defaultAutoSyncModels?: boolean;
  iconText: string;
  iconBg: string;
  iconFg: string;
  capabilities: BuiltinProviderCapabilities;
  endpoints: readonly BuiltinProviderEndpoint[];
}

export const BUILTIN_PROVIDERS: readonly BuiltinProviderDefinition[] = [
  {
    id: 'vercel',
    label: 'Vercel AI Gateway',
    type: 'openai',
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    suggestedName: 'vercel',
    defaultAuthHeader: 'authorization',
    defaultAutoSyncModels: true,
    iconText: '▲',
    iconBg: '#f1f5f9',
    iconFg: '#0f172a',
    capabilities: { quota: true, upstreamCostReporting: true },
    endpoints: [
      {
        type: 'openai',
        baseUrl: 'https://ai-gateway.vercel.sh/v1',
        defaultAuthHeader: 'authorization',
      },
      {
        type: 'anthropic',
        baseUrl: 'https://ai-gateway.vercel.sh',
        defaultAuthHeader: 'authorization',
      },
    ],
  },
  {
    id: 'commandcode',
    label: 'CommandCode',
    type: 'openai',
    baseUrl: 'https://api.commandcode.ai/provider/v1',
    suggestedName: 'commandcode',
    defaultAuthHeader: 'authorization',
    iconText: 'CC',
    iconBg: '#e0f2fe',
    iconFg: '#0284c7',
    capabilities: { quota: true },
    endpoints: [
      {
        type: 'openai',
        baseUrl: 'https://api.commandcode.ai/provider/v1',
        defaultAuthHeader: 'authorization',
      },
      {
        type: 'anthropic',
        baseUrl: 'https://api.commandcode.ai/provider',
        matchBaseUrls: [
          'https://api.commandcode.ai/provider',
          'https://api.commandcode.ai/provider/v1',
        ],
        defaultAuthHeader: 'authorization',
      },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    type: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    matchBaseUrls: ['https://api.deepseek.com/v1', 'https://api.deepseek.com'],
    suggestedName: 'deepseek',
    defaultAuthHeader: 'authorization',
    iconText: 'DS',
    iconBg: '#e7edfb',
    iconFg: '#3358cc',
    capabilities: { quota: true },
    endpoints: [
      {
        type: 'openai',
        baseUrl: 'https://api.deepseek.com/v1',
        matchBaseUrls: ['https://api.deepseek.com/v1', 'https://api.deepseek.com'],
        defaultAuthHeader: 'authorization',
      },
      {
        type: 'anthropic',
        baseUrl: 'https://api.deepseek.com/anthropic',
        defaultAuthHeader: 'x-api-key',
      },
    ],
  },
  {
    id: 'volcengine-ark',
    label: '火山方舟 CodingPlan',
    type: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
    suggestedName: 'ark-coding',
    defaultAuthHeader: 'authorization',
    iconText: '舟',
    iconBg: '#fbe9e1',
    iconFg: '#c8552c',
    capabilities: { quota: false },
    endpoints: [
      {
        type: 'openai',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
        defaultAuthHeader: 'authorization',
      },
      {
        type: 'anthropic',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
        defaultAuthHeader: 'x-api-key',
      },
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    type: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    matchBaseUrls: ['https://api.openai.com/v1', 'https://api.openai.com'],
    suggestedName: 'openai',
    defaultAuthHeader: 'authorization',
    iconText: 'AI',
    iconBg: '#e6f5f2',
    iconFg: '#10a37f',
    capabilities: { quota: false },
    endpoints: [
      {
        type: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        matchBaseUrls: ['https://api.openai.com/v1', 'https://api.openai.com'],
        defaultAuthHeader: 'authorization',
      },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    type: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    suggestedName: 'anthropic',
    defaultAuthHeader: 'x-api-key',
    iconText: 'An',
    iconBg: '#f6ece4',
    iconFg: '#d97757',
    capabilities: { quota: false },
    endpoints: [
      {
        type: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        defaultAuthHeader: 'x-api-key',
      },
    ],
  },
  {
    id: 'cliproxyapi',
    label: 'CLIProxyAPI (CPA)',
    type: 'openai',
    baseUrl: '',
    suggestedName: 'cpa',
    defaultAuthHeader: 'authorization',
    iconText: 'CPA',
    iconBg: '#f3e8ff',
    iconFg: '#7c3aed',
    capabilities: { quota: false, claudeCodeCompat: true },
    endpoints: [
      {
        type: 'openai',
        baseUrl: '',
        defaultAuthHeader: 'authorization',
      },
      {
        type: 'anthropic',
        baseUrl: '',
        defaultAuthHeader: 'x-api-key',
      },
    ],
  },
];

interface BuiltinProviderLegacyAlias {
  id: string;
  preferredType: BuiltinProviderUpstreamType;
}

const BUILTIN_PROVIDER_LEGACY_ALIASES: Record<string, BuiltinProviderLegacyAlias> = {
  'deepseek-openai': { id: 'deepseek', preferredType: 'openai' },
  'deepseek-anthropic': { id: 'deepseek', preferredType: 'anthropic' },
  'volcengine-ark-openai': { id: 'volcengine-ark', preferredType: 'openai' },
  'volcengine-ark-anthropic': { id: 'volcengine-ark', preferredType: 'anthropic' },
};

const BUILTIN_PROVIDER_MAP = new Map<string, BuiltinProviderDefinition>(
  BUILTIN_PROVIDERS.map((provider) => [provider.id, provider]),
);

export function normalizeBuiltinBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '').toLowerCase();
}

export function listBuiltinProviders(): BuiltinProviderDefinition[] {
  return BUILTIN_PROVIDERS.map((provider) => ({
    ...provider,
    ...(provider.matchBaseUrls ? { matchBaseUrls: [...provider.matchBaseUrls] } : {}),
    capabilities: { ...provider.capabilities },
    endpoints: provider.endpoints.map((ep) => ({
      ...ep,
      ...(ep.matchBaseUrls ? { matchBaseUrls: [...ep.matchBaseUrls] } : {}),
    })),
  }));
}

export function getBuiltinProviderAliasInfo(
  id: string | null | undefined,
): { def: BuiltinProviderDefinition; preferredType: BuiltinProviderUpstreamType | null; isLegacyAlias: boolean } | null {
  if (!id) return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  const direct = BUILTIN_PROVIDER_MAP.get(trimmed);
  if (direct) {
    return { def: direct, preferredType: null, isLegacyAlias: false };
  }
  const alias = BUILTIN_PROVIDER_LEGACY_ALIASES[trimmed];
  if (alias) {
    const target = BUILTIN_PROVIDER_MAP.get(alias.id);
    if (target) {
      return { def: target, preferredType: alias.preferredType, isLegacyAlias: true };
    }
  }
  return null;
}

export function getBuiltinProviderById(id: string | null | undefined): BuiltinProviderDefinition | null {
  return getBuiltinProviderAliasInfo(id)?.def ?? null;
}

export function getBuiltinEndpointForType(
  def: BuiltinProviderDefinition,
  type: BuiltinProviderUpstreamType,
): BuiltinProviderEndpoint | null {
  return def.endpoints.find((ep) => ep.type === type) ?? null;
}

export function isMatchingBuiltinEndpointUrl(
  endpoint: BuiltinProviderEndpoint,
  targetBaseUrl: string,
): boolean {
  const normalizedTarget = normalizeBuiltinBaseUrl(targetBaseUrl);
  if (!normalizedTarget) return false;
  const candidates = endpoint.matchBaseUrls ?? [endpoint.baseUrl];
  return candidates.some((candidate) => {
    const normalizedCandidate = normalizeBuiltinBaseUrl(candidate);
    return normalizedCandidate.length > 0 && normalizedCandidate === normalizedTarget;
  });
}

export function isMatchingBuiltinBaseUrl(
  def: BuiltinProviderDefinition,
  targetBaseUrl: string,
  type?: BuiltinProviderUpstreamType,
): boolean {
  const normalizedTarget = normalizeBuiltinBaseUrl(targetBaseUrl);
  if (!normalizedTarget) return false;
  if (type) {
    const endpoint = getBuiltinEndpointForType(def, type);
    return endpoint ? isMatchingBuiltinEndpointUrl(endpoint, normalizedTarget) : false;
  }
  if (def.endpoints.some((endpoint) => isMatchingBuiltinEndpointUrl(endpoint, normalizedTarget))) {
    return true;
  }
  const candidates = def.matchBaseUrls ?? [def.baseUrl];
  return candidates.some((candidate) => {
    const normalizedCandidate = normalizeBuiltinBaseUrl(candidate);
    return normalizedCandidate.length > 0 && normalizedCandidate === normalizedTarget;
  });
}

export function matchBuiltinProvider(type: string, targetBaseUrl: string): BuiltinProviderDefinition | null {
  const normalizedTarget = normalizeBuiltinBaseUrl(targetBaseUrl);
  if (!normalizedTarget) return null;
  return (
    BUILTIN_PROVIDERS.find((provider) =>
      provider.endpoints.some(
        (ep) => ep.type === type && isMatchingBuiltinEndpointUrl(ep, normalizedTarget),
      ),
    ) ?? null
  );
}

export function resolveBuiltinProviderForConfig(entry: {
  builtinProvider?: string | null;
  type?: string;
  targetBaseUrl: string;
  endpoints?: readonly { type: string; targetBaseUrl: string }[];
}): BuiltinProviderDefinition | null {
  if (typeof entry.builtinProvider === 'string' && entry.builtinProvider.trim().length > 0) {
    return getBuiltinProviderById(entry.builtinProvider);
  }
  if (entry.builtinProvider == null) {
    if (entry.endpoints && entry.endpoints.length > 0) {
      for (const ep of entry.endpoints) {
        const matched = matchBuiltinProvider(ep.type, ep.targetBaseUrl);
        if (matched) return matched;
      }
    }
    return matchBuiltinProvider(entry.type ?? 'openai', entry.targetBaseUrl);
  }
  return null;
}
