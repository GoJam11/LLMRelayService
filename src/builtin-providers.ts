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
}

export interface BuiltinProviderDefinition {
  id: string;
  label: string;
  type: BuiltinProviderUpstreamType;
  baseUrl: string;
  matchBaseUrls?: readonly string[];
  suggestedName: string;
  defaultAuthHeader: BuiltinProviderAuthHeader;
  defaultAutoSyncModels?: boolean;
  iconText: string;
  iconBg: string;
  iconFg: string;
  capabilities: BuiltinProviderCapabilities;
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
    capabilities: { quota: true },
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
  },
  {
    id: 'volcengine-ark-openai',
    label: '火山方舟 CodingPlan (OpenAI)',
    type: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
    suggestedName: 'ark-coding',
    defaultAuthHeader: 'authorization',
    iconText: '舟',
    iconBg: '#fbe9e1',
    iconFg: '#c8552c',
    capabilities: { quota: false },
  },
  {
    id: 'volcengine-ark-anthropic',
    label: '火山方舟 CodingPlan (Anthropic)',
    type: 'anthropic',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
    suggestedName: 'ark-coding-anthropic',
    defaultAuthHeader: 'x-api-key',
    iconText: '舟',
    iconBg: '#f6ece4',
    iconFg: '#d97757',
    capabilities: { quota: false },
  },
  {
    id: 'deepseek-openai',
    label: 'DeepSeek (OpenAI)',
    type: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    matchBaseUrls: ['https://api.deepseek.com/v1', 'https://api.deepseek.com'],
    suggestedName: 'deepseek',
    defaultAuthHeader: 'authorization',
    iconText: 'DS',
    iconBg: '#e7edfb',
    iconFg: '#3358cc',
    capabilities: { quota: false },
  },
  {
    id: 'deepseek-anthropic',
    label: 'DeepSeek (Anthropic)',
    type: 'anthropic',
    baseUrl: 'https://api.deepseek.com/anthropic',
    suggestedName: 'deepseek-anthropic',
    defaultAuthHeader: 'x-api-key',
    iconText: 'DS',
    iconBg: '#f6ece4',
    iconFg: '#d97757',
    capabilities: { quota: false },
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
    capabilities: { quota: false },
  },
];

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
  }));
}

export function getBuiltinProviderById(id: string | null | undefined): BuiltinProviderDefinition | null {
  if (!id) return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  return BUILTIN_PROVIDER_MAP.get(trimmed) ?? null;
}

export function isMatchingBuiltinBaseUrl(def: BuiltinProviderDefinition, targetBaseUrl: string): boolean {
  const normalizedTarget = normalizeBuiltinBaseUrl(targetBaseUrl);
  if (!normalizedTarget) return false;
  const candidates = def.matchBaseUrls ?? [def.baseUrl];
  return candidates.some((candidate) => normalizeBuiltinBaseUrl(candidate) === normalizedTarget);
}

export function matchBuiltinProvider(type: string, targetBaseUrl: string): BuiltinProviderDefinition | null {
  const normalizedTarget = normalizeBuiltinBaseUrl(targetBaseUrl);
  if (!normalizedTarget) return null;
  return (
    BUILTIN_PROVIDERS.find(
      (provider) => provider.type === type && isMatchingBuiltinBaseUrl(provider, normalizedTarget),
    ) ?? null
  );
}

export function resolveBuiltinProviderForConfig(entry: {
  builtinProvider?: string | null;
  type?: string;
  targetBaseUrl: string;
}): BuiltinProviderDefinition | null {
  if (typeof entry.builtinProvider === 'string' && entry.builtinProvider.trim().length > 0) {
    return getBuiltinProviderById(entry.builtinProvider);
  }
  if (entry.builtinProvider == null) {
    return matchBuiltinProvider(entry.type ?? 'openai', entry.targetBaseUrl);
  }
  return null;
}
