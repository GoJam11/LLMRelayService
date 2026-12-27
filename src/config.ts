import { createConsoleProviderEntry, deleteConsoleProviderEntry, listConsoleProviderEntries, toggleConsoleProviderEntry, updateConsoleProviderEntry, updateConsoleProviderModels } from './console-provider-store';
import { listModelAliases } from './console-model-alias-store';
import { fetchUpstreamModelIds } from './upstream-models';
import {
  getBuiltinProviderById,
  isMatchingBuiltinBaseUrl,
  matchBuiltinProvider,
  resolveBuiltinProviderForConfig,
  type ProviderChannelKind,
} from './builtin-providers';
import { clearProviderQuotaCache } from './provider-quota';

export type UpstreamType = 'anthropic' | 'openai';
export type RouteAuthHeader = 'x-api-key' | 'authorization';
export type OpenAiResponsesMode = 'native' | 'chat_compat' | 'disabled';
export type RoutingVisibility = 'direct' | 'explicit_only';

const CHANNEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const DEFAULT_OPENAI_RESPONSES_MODE: OpenAiResponsesMode = 'native';
const OPENAI_RESPONSES_MODES = new Set<OpenAiResponsesMode>(['native', 'chat_compat', 'disabled']);
const RESPONSES_MODE_EXTRA_FIELD = 'responsesMode';

export interface RouteAuthConfig {
  header: RouteAuthHeader;
  value: string;
}

export interface ModelConfig {
  model: string;
  context?: number;
  [key: string]: unknown;
}

export interface VirtualRouteTarget {
  provider: string;
  model: string;
}

export interface ConfigEntry {
  type?: UpstreamType;
  targetBaseUrl: string;
  systemPrompt?: string;
  auth?: RouteAuthConfig;
  models?: ModelConfig[];
  priority?: number;
  enabled?: boolean;
  routingVisibility?: RoutingVisibility;
  responsesMode?: OpenAiResponsesMode;
  extraFields?: Record<string, unknown>;
  providerUuid?: string;
  /** 内置渠道 ID（例如 vercel、openai、anthropic）；为 null/空时表示自定义渠道。 */
  builtinProvider?: string | null;
  /** 开启后，渠道模型列表由上游 /v1/models 自动同步（保存时立即同步，之后每 24h 定时同步）。 */
  autoSyncModels?: boolean;
  /**
   * 仅 anthropic 渠道：把 `system` 搬进第一条 user 消息，请求体里不再带 system。
   * Claude Code OAuth 代理（cliproxyapi 等）对「不像 Claude Code 的客户端」会 cloak，
   * 把客户端的 system 整段丢掉换成自己的 Claude Code 提示词；搬进 messages 后
   * 内容能原样抵达模型（cloak 只动 system，不碰 messages）。
   */
  claudeCodeCompat?: boolean;
}

export interface RouteResult {
  channelName: string;
  type: UpstreamType;
  targetUrl: string;
  systemPrompt?: string;
  auth?: RouteAuthConfig;
  /** 见 ConfigEntry.claudeCodeCompat。 */
  claudeCodeCompat?: boolean;
  /** OpenAI /v1/responses handling strategy for this provider. */
  responsesMode?: OpenAiResponsesMode;
  /** 当请求 model 是一个别名时，此字段为真实的上游模型名，需要改写请求体 */
  resolvedModel?: string;
  /** Public virtual model name that selected this explicit target. */
  virtualModel?: string;
  /**
   * 当本路由由 alias 解析得到时，是否在向客户端的响应里保留真实模型名。
   * 默认 false：网关会把上游响应中的 model 字段改回 alias 名（即 virtualModel）。
   * true：上游返回什么真实模型名就原样透传。
   */
  returnRealModel?: boolean;
}

export interface ProviderAuthInfo {
  header: RouteAuthHeader;
  configured: boolean;
  value?: string;
}

export interface ProviderInfo {
  channelName: string;
  type: UpstreamType;
  targetBaseUrl: string;
  systemPrompt: string | null;
  priority: number;
  enabled: boolean;
  routingVisibility: RoutingVisibility;
  models: ModelConfig[];
  auth: ProviderAuthInfo | null;
  responsesMode?: OpenAiResponsesMode;
  extraFields: Record<string, unknown> | null;
  providerUuid: string;
  channelKind: ProviderChannelKind;
  builtinProvider: string | null;
  builtinProviderLabel: string | null;
  supportsQuota: boolean;
  autoSyncModels: boolean;
  claudeCodeCompat: boolean;
}

export interface ProviderMutationAuthInput {
  header?: RouteAuthHeader;
  value?: string;
}

export interface ProviderMutationInput {
  channelName?: string;
  builtinProvider?: string | null;
  type?: UpstreamType;
  targetBaseUrl?: string;
  systemPrompt?: string | null;
  models?: Array<string | ModelConfig> | null;
  priority?: number;
  routingVisibility?: RoutingVisibility | null;
  auth?: ProviderMutationAuthInput | null;
  responsesMode?: OpenAiResponsesMode | null;
  extraFields?: Record<string, unknown> | null;
  autoSyncModels?: boolean | null;
  claudeCodeCompat?: boolean | null;
  enabled?: boolean | null;
}

type RawConfigEntry = ConfigEntry & {
  cc?: unknown;
  adapterFile?: unknown;
  supportedClientTypes?: unknown;
  fallbacks?: unknown;
  pathRewrite?: unknown;
  systemFile?: unknown;
};

function getModelId(model: ModelConfig): string {
  return model.model;
}

function normalizeLegacyModel(item: string | ModelConfig, index: number): ModelConfig {
  if (typeof item === 'string') {
    const model = item.trim();
    if (!model) {
      throw new Error(`models[${index}] 不能为空`);
    }
    return { model };
  }

  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error(`models[${index}] 必须是字符串或对象`);
  }

  const model = normalizeRequiredString((item as Record<string, unknown>).model, `models[${index}].model`);
  const normalized: ModelConfig = {
    ...(item as Record<string, unknown>),
    model,
  };

  if ('context' in normalized && normalized.context != null) {
    const context = Number(normalized.context);
    if (!Number.isFinite(context) || context <= 0) {
      throw new Error(`models[${index}].context 必须是正整数`);
    }
    normalized.context = Math.trunc(context);
  }

  return normalized;
}

export function validateConfigEntries(entries: Record<string, RawConfigEntry>): Record<string, ConfigEntry> {
  const configs: Record<string, ConfigEntry> = {};

  for (const [channelName, entry] of Object.entries(entries)) {
    if (entry && typeof entry === 'object' && 'cc' in entry) {
      throw new Error(`Route "${channelName}" uses removed field "cc".`);
    }
    if (entry && typeof entry === 'object' && 'adapterFile' in entry) {
      throw new Error(`Route "${channelName}" uses removed field "adapterFile".`);
    }
    if (entry && typeof entry === 'object' && 'supportedClientTypes' in entry) {
      throw new Error(`Route "${channelName}" uses removed field "supportedClientTypes".`);
    }
    if (entry && typeof entry === 'object' && 'enableCcMasquerade' in entry) {
      throw new Error(`Route "${channelName}" uses removed field "enableCcMasquerade"; CC masquerade has been removed.`);
    }
    if (entry && typeof entry === 'object' && 'fallbacks' in entry) {
      throw new Error(`Route "${channelName}" uses removed field "fallbacks"; failover has been removed.`);
    }
    if (entry && typeof entry === 'object' && 'pathRewrite' in entry) {
      throw new Error(`Route "${channelName}" uses removed field "pathRewrite"; path rewrite is no longer supported.`);
    }
    if (entry && typeof entry === 'object' && 'systemFile' in entry) {
      throw new Error(`Route "${channelName}" uses removed field "systemFile"; use "systemPrompt" instead.`);
    }

    const type = normalizeProviderType(entry.type ?? 'openai');
    const targetBaseUrl = normalizeTargetBaseUrl(entry.targetBaseUrl);
    const systemPrompt = normalizeOptionalString(entry.systemPrompt);
    const models = normalizeModels(entry.models);
    const priority = normalizePriority(entry.priority);
    const routingVisibility = normalizeRoutingVisibility(entry.routingVisibility);
    const auth = normalizeStaticAuthInput(entry.auth, type);
    const extraFields = normalizeExtraFields(entry.extraFields);
    const providerUuid = normalizeOptionalString(entry.providerUuid);
    const builtinProvider = normalizeOptionalString(entry.builtinProvider);
    const responsesMode = normalizeOpenAiResponsesMode(
      entry.responsesMode ?? extraFields?.[RESPONSES_MODE_EXTRA_FIELD],
      type,
    );
    const normalizedExtraFields = mergeResponsesModeIntoExtraFields(extraFields, responsesMode, type);

    configs[channelName] = {
      type,
      targetBaseUrl,
      ...(systemPrompt ? { systemPrompt } : {}),
      ...(auth ? { auth } : {}),
      models,
      priority,
      routingVisibility,
      enabled: entry.enabled !== false,
      ...(responsesMode ? { responsesMode } : {}),
      ...(normalizedExtraFields ? { extraFields: normalizedExtraFields } : {}),
      ...(providerUuid ? { providerUuid } : {}),
      ...(builtinProvider ? { builtinProvider } : {}),
      ...(entry.autoSyncModels === true ? { autoSyncModels: true } : {}),
      ...(type === 'anthropic' && entry.claudeCodeCompat === true ? { claudeCodeCompat: true } : {}),
    };
  }

  return configs;
}

let providerConfigs: Record<string, ConfigEntry> = {};
let providerConfigsLoaded = false;
let providerConfigsPromise: Promise<void> | null = null;

// Virtual route cache: public model name → one or more explicit backend targets.
interface AliasTarget { provider: string; model: string; targets?: VirtualRouteTarget[]; visible?: boolean; returnRealModel?: boolean; }
let aliasConfigs: Record<string, AliasTarget> = {};
let aliasConfigsLoaded = false;
// UUID → channelName map for alias routing
let uuidToChannelName: Record<string, string> = {};

function setProviderConfigs(nextProviderConfigs: Record<string, ConfigEntry>): void {
  providerConfigs = nextProviderConfigs;
  // Rebuild uuid → channelName map
  uuidToChannelName = {};
  for (const [channelName, entry] of Object.entries(nextProviderConfigs)) {
    if (entry.providerUuid) {
      uuidToChannelName[entry.providerUuid] = channelName;
    }
  }
}

async function reloadProviderConfigs(): Promise<void> {
  const [nextProviderConfigs, nextAliases] = await Promise.all([
    listConsoleProviderEntries(),
    listModelAliases(),
  ]);
  setProviderConfigs(nextProviderConfigs);
  aliasConfigs = {};
  for (const entry of nextAliases) {
    if (entry.enabled) {
      aliasConfigs[entry.alias] = {
        provider: entry.provider,
        model: entry.model,
        targets: entry.targets,
        visible: entry.visible,
        returnRealModel: entry.returnRealModel,
      };
    }
  }
  providerConfigsLoaded = true;
  aliasConfigsLoaded = true;
}

export async function ensureProviderConfigsLoaded(): Promise<void> {
  if (providerConfigsLoaded) return;
  if (!providerConfigsPromise) {
    providerConfigsPromise = reloadProviderConfigs().finally(() => {
      providerConfigsPromise = null;
    });
  }
  await providerConfigsPromise;
}

async function refreshProviderConfigs(): Promise<void> {
  providerConfigsLoaded = false;
  aliasConfigsLoaded = false;
  await ensureProviderConfigsLoaded();
}

export async function refreshRoutingConfigCache(): Promise<void> {
  await refreshProviderConfigs();
}

function getConfigs(): Record<string, ConfigEntry> {
  return providerConfigs;
}

/**
 * 获取 provider 的原始配置（包含 auth value）
 * 仅供内部使用（如测试 API），不要暴露给外部
 */
export function getProviderConfig(channelName: string): ConfigEntry | undefined {
  return providerConfigs[channelName];
}

function isModelRoutedPath(pathname: string): boolean {
  return pathname === '/v1' || pathname.startsWith('/v1/');
}

function parseExplicitRoutePath(pathname: string): { channelName: string; path: string } | null {
  const match = pathname.match(/^\/providers\/([^/]+)(\/.*)?$/);
  if (!match) return null;

  const channelName = match[1]!;
  if (!(channelName in getConfigs())) return null;

  // 跳过禁用的渠道
  const entry = getConfigs()[channelName];
  if (entry?.enabled === false) return null;
  if (entry && !isDirectRoutingEntry(entry)) return null;

  return {
    channelName,
    path: match[2] || '/',
  };
}

function inferExpectedProviderType(pathname: string): UpstreamType | null {
  // /v1/messages 是 Anthropic 端点
  if (pathname === '/v1/messages' || pathname.startsWith('/v1/messages?')) {
    return 'anthropic';
  }
  // 其他 /v1/* 端点（如 /v1/chat/completions）是 OpenAI 兼容端点
  if (isModelRoutedPath(pathname)) {
    return 'openai';
  }
  return null;
}

function findRoutesByModel(model: string, expectedType?: UpstreamType, options?: { includeExplicitOnly?: boolean }): Array<{ channelName: string; entry: ConfigEntry }> {
  const sortedConfigs = Object.entries(getConfigs()).filter(([, entry]) => entry != null) as [string, ConfigEntry][];
  sortedConfigs.sort((a, b) => {
    const priorityA = a[1].priority ?? 0;
    const priorityB = b[1].priority ?? 0;
    if (priorityB !== priorityA) return priorityB - priorityA;
    return a[0].localeCompare(b[0]);
  });

  const matches: Array<{ channelName: string; entry: ConfigEntry }> = [];
  for (const [channelName, entry] of sortedConfigs) {
    // 跳过禁用的渠道
    if (entry.enabled === false) {
      continue;
    }
    if (!options?.includeExplicitOnly && !isDirectRoutingEntry(entry)) {
      continue;
    }
    // 如果指定了期望的 provider 类型，只匹配该类型
    if (expectedType !== undefined && entry.type !== expectedType) {
      continue;
    }
    const modelIds = entry.models?.map(getModelId) ?? [];
    if (modelIds.includes(model)) {
      matches.push({ channelName, entry });
    }
  }

  return matches;
}

function findRouteByModel(model: string, expectedType?: UpstreamType): { channelName: string; entry: ConfigEntry } | null {
  return findRoutesByModel(model, expectedType)[0] ?? null;
}

function buildRouteResult(channelName: string, entry: ConfigEntry, path: string, search: string): RouteResult {
  // 路径拼接规则：
  // - OpenAI 端点：去掉请求路径中的 /v1，用户必须在 targetBaseUrl 中包含 /v1
  //   例如 targetBaseUrl=https://api.openai.com/v1，请求 /v1/chat/completions
  //   最终 URL = https://api.openai.com/v1/chat/completions
  // - Anthropic 端点：保留 /v1，用户填写的 targetBaseUrl 不需要包含 /v1
  //   例如 targetBaseUrl=https://api.anthropic.com，请求 /v1/messages
  //   最终 URL = https://api.anthropic.com/v1/messages
  let normalizedPath = path;
  const providerType = (entry.type ?? 'openai') as UpstreamType;
  const pathStartsWithV1 = isModelRoutedPath(path);

  if (pathStartsWithV1 && providerType === 'openai') {
    // OpenAI 端点：去掉 /v1，用户必须在 targetBaseUrl 中指定完整路径
    normalizedPath = path.slice(3);
    if (!normalizedPath) normalizedPath = '/';
  }

  return {
    channelName,
    type: providerType,
    targetUrl: entry.targetBaseUrl + normalizedPath + search,
    systemPrompt: entry.systemPrompt,
    auth: entry.auth,
    ...(entry.claudeCodeCompat === true ? { claudeCodeCompat: true } : {}),
    ...(providerType === 'openai'
      ? { responsesMode: getOpenAiResponsesMode(entry, providerType) }
      : {}),
  };
}

function resolveExplicitTargetRoute(pathname: string, search: string, target: VirtualRouteTarget, expectedType: UpstreamType, options?: { requireListedModel?: boolean }): RouteResult | null {
  const resolvedChannelName = uuidToChannelName[target.provider] ?? target.provider;
  const entry = getConfigs()[resolvedChannelName];
  if (!entry || entry.enabled === false || entry.type !== expectedType) return null;
  if (options?.requireListedModel && !(entry.models ?? []).some((candidate) => getModelId(candidate) === target.model)) return null;
  return {
    ...buildRouteResult(resolvedChannelName, entry, pathname, search),
    resolvedModel: target.model,
  };
}

function dedupeRouteResults(routes: RouteResult[]): RouteResult[] {
  const seenRouteKeys = new Set<string>();
  return routes.filter((route) => {
    const routeKey = `${route.channelName}:${route.resolvedModel ?? ''}:${route.targetUrl}`;
    if (seenRouteKeys.has(routeKey)) return false;
    seenRouteKeys.add(routeKey);
    return true;
  });
}

function getEditableAuthValue(auth: RouteAuthConfig): string {
  if (auth.header === 'authorization') {
    return auth.value.replace(/^Bearer\s+/i, '').trim();
  }

  return auth.value;
}

function buildProviderInfo(
  channelName: string,
  entry: ConfigEntry,
  includeAuthValue = false,
): ProviderInfo {
  const providerType = entry.type ?? 'openai';
  const extraFields = stripResponsesModeFromExtraFields(entry.extraFields);
  const builtin = resolveBuiltinProviderForConfig(entry);

  return {
    channelName,
    type: providerType,
    targetBaseUrl: entry.targetBaseUrl,
    systemPrompt: entry.systemPrompt ?? null,
    priority: entry.priority ?? 0,
    routingVisibility: entry.routingVisibility ?? 'direct',
    enabled: entry.enabled !== false,
    models: entry.models ?? [],
    auth: entry.auth
      ? {
          header: entry.auth.header,
          configured: entry.auth.value.length > 0,
          ...(includeAuthValue
            ? { value: getEditableAuthValue(entry.auth) }
            : {}),
        }
      : null,
    ...(providerType === 'openai'
      ? { responsesMode: getOpenAiResponsesMode(entry, providerType) }
      : {}),
    extraFields: extraFields ?? null,
    providerUuid: entry.providerUuid ?? '',
    channelKind: builtin ? 'builtin' : 'custom',
    builtinProvider: builtin?.id ?? null,
    builtinProviderLabel: builtin?.label ?? null,
    supportsQuota: builtin?.capabilities.quota === true,
    autoSyncModels: entry.autoSyncModels === true,
    claudeCodeCompat: entry.claudeCodeCompat === true,
  };
}

export function getProviderInfo(
  channelName: string,
  options?: { includeAuthValue?: boolean },
): ProviderInfo | null {
  const entry = getConfigs()[channelName];
  if (!entry) return null;
  return buildProviderInfo(channelName, entry, options?.includeAuthValue ?? false);
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeRequiredString(value: unknown, fieldName: string): string {
  const normalized = normalizeOptionalString(value);
  if (!normalized) {
    throw new Error(`${fieldName} 不能为空`);
  }
  return normalized;
}

function normalizeChannelName(value: unknown): string {
  const channelName = normalizeRequiredString(value, 'channelName');
  if (!CHANNEL_NAME_RE.test(channelName)) {
    throw new Error('channelName 只能包含字母、数字、点、下划线和中划线，且必须以字母或数字开头');
  }
  return channelName;
}

function normalizeProviderType(value: unknown): UpstreamType {
  if (value === 'anthropic' || value === 'openai') {
    return value;
  }
  throw new Error('type 必须是 anthropic 或 openai');
}

function normalizeRoutingVisibility(value: unknown): RoutingVisibility {
  if (value == null || value === '') return 'direct';
  if (value === 'direct' || value === 'explicit_only') return value;
  throw new Error('routingVisibility 必须是 direct 或 explicit_only');
}

function isDirectRoutingEntry(entry: ConfigEntry): boolean {
  return (entry.routingVisibility ?? 'direct') === 'direct';
}

function normalizeTargetBaseUrl(value: unknown): string {
  const rawValue = normalizeRequiredString(value, 'targetBaseUrl');
  let url: URL;
  try {
    url = new URL(rawValue);
  } catch {
    throw new Error('targetBaseUrl 必须是合法 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('targetBaseUrl 仅支持 http/https');
  }
  return rawValue.replace(/\/+$/, '');
}

function normalizeModels(value: unknown): ModelConfig[] {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new Error('models 必须是数组');
  }

  return value.map((item, index) => normalizeLegacyModel(item as string | ModelConfig, index));
}

function normalizePriority(value: unknown): number {
  if (value == null || value === '') return 0;
  const priority = Number(value);
  if (!Number.isFinite(priority)) {
    throw new Error('priority 必须是数字');
  }
  return Math.trunc(priority);
}

function normalizeExtraFields(value: unknown): Record<string, unknown> | undefined {
  if (value == null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('extraFields 必须是 JSON 对象或 null');
  }
  return { ...(value as Record<string, unknown>) };
}

function normalizeOpenAiResponsesMode(value: unknown, type: UpstreamType): OpenAiResponsesMode | undefined {
  if (type !== 'openai') return undefined;
  if (value == null || value === '') return undefined;
  if (OPENAI_RESPONSES_MODES.has(value as OpenAiResponsesMode)) {
    return value as OpenAiResponsesMode;
  }
  throw new Error('responsesMode 必须是 native、chat_compat 或 disabled');
}

function stripResponsesModeFromExtraFields(extraFields: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!extraFields || Object.keys(extraFields).length === 0) return undefined;
  const { [RESPONSES_MODE_EXTRA_FIELD]: _responsesMode, ...rest } = extraFields;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

function mergeResponsesModeIntoExtraFields(
  extraFields: Record<string, unknown> | undefined,
  responsesMode: OpenAiResponsesMode | undefined,
  type: UpstreamType,
): Record<string, unknown> | undefined {
  const stripped = stripResponsesModeFromExtraFields(extraFields) ?? {};
  if (type === 'openai' && responsesMode) {
    stripped[RESPONSES_MODE_EXTRA_FIELD] = responsesMode;
  }
  return Object.keys(stripped).length > 0 ? stripped : undefined;
}

function getOpenAiResponsesMode(entry: ConfigEntry, type: UpstreamType): OpenAiResponsesMode {
  if (type !== 'openai') return DEFAULT_OPENAI_RESPONSES_MODE;
  return normalizeOpenAiResponsesMode(
    entry.responsesMode ?? entry.extraFields?.[RESPONSES_MODE_EXTRA_FIELD],
    type,
  ) ?? DEFAULT_OPENAI_RESPONSES_MODE;
}

function getDefaultAuthHeaderForType(type: UpstreamType): RouteAuthHeader {
  return type === 'anthropic' ? 'x-api-key' : 'authorization';
}

function normalizeAuthHeader(value: unknown, type: UpstreamType): RouteAuthHeader {
  if (value == null || value === '') {
    return getDefaultAuthHeaderForType(type);
  }
  if (value === 'x-api-key' || value === 'authorization') {
    return value;
  }
  throw new Error('auth.header 必须是 x-api-key 或 authorization');
}

function normalizeAuthValueForStorage(value: string, header: RouteAuthHeader): string {
  const normalized = header === 'authorization'
    ? value.replace(/^Bearer\s+/i, '').trim()
    : value.trim();

  if (!normalized) {
    throw new Error('auth.value 不能为空');
  }

  return header === 'authorization' ? `Bearer ${normalized}` : normalized;
}

function normalizeStaticAuthInput(value: unknown, type: UpstreamType, existingAuth?: RouteAuthConfig): RouteAuthConfig | undefined {
  if (value === undefined) return existingAuth;
  if (value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('auth 必须是对象或 null');
  }

  const record = value as Record<string, unknown>;
  if ('prefix' in record) {
    throw new Error('auth.prefix 不再支持；authorization 会自动使用 Bearer 前缀');
  }

  const header = normalizeAuthHeader(record.header ?? existingAuth?.header, type);

  const authValue = normalizeOptionalString(record.value);
  if (!authValue) {
    if (!existingAuth?.value) {
      throw new Error('auth.value 不能为空');
    }

    return {
      header,
      value: normalizeAuthValueForStorage(getEditableAuthValue(existingAuth), header),
    };
  }

  return {
    header,
    value: normalizeAuthValueForStorage(authValue, header),
  };
}

function buildNormalizedEntry(payload: ProviderMutationInput, existingEntry?: ConfigEntry): ConfigEntry {
  let explicitBuiltinSelection: 'builtin' | 'custom' | 'unspecified' = 'unspecified';
  let resolvedBuiltin: ReturnType<typeof getBuiltinProviderById> = null;

  if (payload.builtinProvider !== undefined) {
    if (payload.builtinProvider === null || payload.builtinProvider.trim() === '') {
      explicitBuiltinSelection = 'custom';
      resolvedBuiltin = null;
    } else {
      const def = getBuiltinProviderById(payload.builtinProvider);
      if (!def) {
        throw new Error(`未知的内置渠道类型: "${payload.builtinProvider}"`);
      }
      explicitBuiltinSelection = 'builtin';
      resolvedBuiltin = def;
    }
  } else if (existingEntry) {
    resolvedBuiltin = resolveBuiltinProviderForConfig(existingEntry);
  }

  let type: UpstreamType;
  let targetBaseUrl: string;

  if (resolvedBuiltin) {
    if (payload.type !== undefined) {
      const requestedType = normalizeProviderType(payload.type);
      if (requestedType !== resolvedBuiltin.type) {
        throw new Error(`内置渠道 "${resolvedBuiltin.label}" 的协议类型固定为 ${resolvedBuiltin.type}，如需修改请切换为自定义渠道`);
      }
    }
    if (payload.targetBaseUrl !== undefined) {
      const requestedUrl = normalizeTargetBaseUrl(payload.targetBaseUrl);
      if (!isMatchingBuiltinBaseUrl(resolvedBuiltin, requestedUrl)) {
        throw new Error(`内置渠道 "${resolvedBuiltin.label}" 的目标地址已锁定为 ${resolvedBuiltin.baseUrl}，如需修改请切换为自定义渠道`);
      }
    }
    type = resolvedBuiltin.type;
    targetBaseUrl = resolvedBuiltin.baseUrl;
  } else {
    type = payload.type === undefined
      ? (existingEntry?.type ?? 'openai')
      : normalizeProviderType(payload.type);
    targetBaseUrl = payload.targetBaseUrl === undefined
      ? normalizeTargetBaseUrl(existingEntry?.targetBaseUrl)
      : normalizeTargetBaseUrl(payload.targetBaseUrl);

    if (explicitBuiltinSelection === 'unspecified' && !existingEntry) {
      resolvedBuiltin = matchBuiltinProvider(type, targetBaseUrl);
      if (resolvedBuiltin) {
        type = resolvedBuiltin.type;
        targetBaseUrl = resolvedBuiltin.baseUrl;
      }
    }
  }

  const systemPrompt = payload.systemPrompt === undefined
    ? existingEntry?.systemPrompt
    : normalizeOptionalString(payload.systemPrompt);
  const models = payload.models === undefined
    ? (existingEntry?.models ?? [])
    : normalizeModels(payload.models);
  const priority = payload.priority === undefined
    ? (existingEntry?.priority ?? 0)
    : normalizePriority(payload.priority);
  const routingVisibility = payload.routingVisibility === undefined
    ? (existingEntry?.routingVisibility ?? 'direct')
    : normalizeRoutingVisibility(payload.routingVisibility);
  const auth = normalizeStaticAuthInput(payload.auth, type, existingEntry?.auth);
  const rawExtraFields = payload.extraFields === undefined
    ? existingEntry?.extraFields
    : normalizeExtraFields(payload.extraFields);
  const responsesMode = normalizeOpenAiResponsesMode(
    payload.responsesMode === undefined
      ? (existingEntry?.responsesMode ?? existingEntry?.extraFields?.[RESPONSES_MODE_EXTRA_FIELD])
      : payload.responsesMode,
    type,
  );
  const extraFields = mergeResponsesModeIntoExtraFields(rawExtraFields, responsesMode, type);
  const autoSyncModels = payload.autoSyncModels === undefined
    ? (existingEntry?.autoSyncModels ?? false)
    : payload.autoSyncModels === true;
  // Claude Code 伪装只对 anthropic 渠道有意义，切成 openai 时自动丢弃。
  const claudeCodeCompat = type === 'anthropic' && (payload.claudeCodeCompat === undefined
    ? (existingEntry?.claudeCodeCompat ?? false)
    : payload.claudeCodeCompat === true);
  // 启用状态由独立的 toggle 接口维护，编辑保存不带 enabled 时必须沿用原值，
  // 否则保存一次就会把已禁用的渠道重新打开。
  const enabled = payload.enabled === undefined || payload.enabled === null
    ? (existingEntry?.enabled !== false)
    : payload.enabled === true;

  const normalized: ConfigEntry = {
    type,
    targetBaseUrl,
    models,
    priority,
    routingVisibility,
  };

  if (resolvedBuiltin) normalized.builtinProvider = resolvedBuiltin.id;
  if (systemPrompt) normalized.systemPrompt = systemPrompt;
  if (auth) normalized.auth = auth;
  if (responsesMode) normalized.responsesMode = responsesMode;
  if (extraFields && Object.keys(extraFields).length > 0) normalized.extraFields = extraFields;
  if (autoSyncModels) normalized.autoSyncModels = true;
  if (claudeCodeCompat) normalized.claudeCodeCompat = true;
  if (!enabled) normalized.enabled = false;

  return normalized;
}

function validateConsoleCandidate(channelName: string, entry: ConfigEntry, existingChannelName?: string): void {
  if (channelName in providerConfigs && channelName !== existingChannelName) {
    throw new Error(`Provider "${channelName}" 已存在`);
  }

  const nextProviderConfigs = { ...providerConfigs };
  nextProviderConfigs[channelName] = entry;
  if (existingChannelName && existingChannelName !== channelName) {
    delete nextProviderConfigs[existingChannelName];
  }
  setProviderConfigs(nextProviderConfigs);
}

function restoreProviderConfigs(snapshot: Record<string, ConfigEntry>): void {
  providerConfigs = snapshot;
  providerConfigsLoaded = true;
}

export function resetProviderConfigCache(): void {
  providerConfigs = {};
  providerConfigsLoaded = false;
  providerConfigsPromise = null;
  aliasConfigs = {};
  aliasConfigsLoaded = false;
  uuidToChannelName = {};
}

export function loadProviderConfigsForTest(nextProviderConfigs: Record<string, ConfigEntry>): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('loadProviderConfigsForTest is only available while running tests');
  }
  setProviderConfigs(nextProviderConfigs);
  providerConfigsLoaded = true;
}

export function loadModelAliasesForTest(nextAliasConfigs: Record<string, AliasTarget>): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('loadModelAliasesForTest is only available while running tests');
  }
  aliasConfigs = nextAliasConfigs;
  aliasConfigsLoaded = true;
}

export interface ModelInfo {
  id: string;
  channelName: string;
  type: UpstreamType;
  context?: number;
  reasoning?: boolean;
  reasoningLevels?: string[];
}

export function resolveRoute(pathname: string, search: string): RouteResult | null {
  const parsed = parseExplicitRoutePath(pathname);
  if (!parsed) return null;

  return buildRouteResult(parsed.channelName, getConfigs()[parsed.channelName]!, parsed.path, search);
}

export function resolveRouteByModel(pathname: string, search: string, model: string, forcedType?: UpstreamType): RouteResult | null {
  return resolveRoutesByModel(pathname, search, model, forcedType)[0] ?? null;
}

export function resolveRoutesForModelFallback(pathname: string, search: string, model: string, forcedType?: UpstreamType): RouteResult[] {
  if (!isModelRoutedPath(pathname)) return [];

  const expectedType = forcedType ?? inferExpectedProviderType(pathname);
  if (!expectedType) return [];

  return findRoutesByModel(model, expectedType).map((matched) => buildRouteResult(matched.channelName, matched.entry, pathname, search));
}

export function resolveRoutesForAnyModelFallback(pathname: string, search: string, forcedType?: UpstreamType): RouteResult[] {
  if (!isModelRoutedPath(pathname)) return [];

  const expectedType = forcedType ?? inferExpectedProviderType(pathname);
  if (!expectedType) return [];

  const sortedConfigs = Object.entries(getConfigs()).filter(([, entry]) => entry != null) as [string, ConfigEntry][];
  sortedConfigs.sort((a, b) => {
    const priorityA = a[1].priority ?? 0;
    const priorityB = b[1].priority ?? 0;
    if (priorityB !== priorityA) return priorityB - priorityA;
    return a[0].localeCompare(b[0]);
  });

  const routes: RouteResult[] = [];
  for (const [channelName, entry] of sortedConfigs) {
    if (entry.enabled === false) continue;
    if (!isDirectRoutingEntry(entry)) continue;
    if (entry.type !== expectedType) continue;
    for (const model of entry.models ?? []) {
      routes.push({
        ...buildRouteResult(channelName, entry, pathname, search),
        resolvedModel: getModelId(model),
      });
    }
  }
  return routes;
}

function resolveAliasFallbackRoutes(pathname: string, search: string, alias: string, expectedType: UpstreamType): RouteResult[] {
  const aliasTarget = aliasConfigs[alias];
  if (!aliasTarget) return [];
  return dedupeRouteResults((aliasTarget.targets ?? [aliasTarget])
    .map((target): RouteResult | null => {
      const route = resolveExplicitTargetRoute(pathname, search, target, expectedType);
      return route ? { ...route, virtualModel: alias, returnRealModel: aliasTarget.returnRealModel === true } : null;
    })
    .filter((route): route is RouteResult => route !== null));
}

function resolveChannelModelFallbackRoute(pathname: string, search: string, fallbackTarget: string, expectedType: UpstreamType): RouteResult | null {
  const separatorIndex = fallbackTarget.indexOf(':');
  if (separatorIndex <= 0 || separatorIndex === fallbackTarget.length - 1) return null;

  const channelNameOrUuid = fallbackTarget.slice(0, separatorIndex).trim();
  const model = fallbackTarget.slice(separatorIndex + 1).trim();
  if (!channelNameOrUuid || !model) return null;

  const channelName = uuidToChannelName[channelNameOrUuid] ?? channelNameOrUuid;
  const entry = getConfigs()[channelName];
  if (!entry || entry.enabled === false || entry.type !== expectedType) return null;
  if (!(entry.models ?? []).some((candidate) => getModelId(candidate) === model)) return null;
  return resolveExplicitTargetRoute(pathname, search, { provider: channelName, model }, expectedType);
}

export function resolveRoutesForFallbackModels(pathname: string, search: string, fallbackModels: string[], forcedType?: UpstreamType): RouteResult[] {
  if (!isModelRoutedPath(pathname)) return [];

  const expectedType = forcedType ?? inferExpectedProviderType(pathname);
  if (!expectedType) return [];

  const routes: RouteResult[] = [];
  for (const fallbackModel of fallbackModels) {
    const aliasRoutes = resolveAliasFallbackRoutes(pathname, search, fallbackModel, expectedType);
    if (aliasRoutes.length > 0) {
      routes.push(...aliasRoutes);
      continue;
    }

    const route = resolveChannelModelFallbackRoute(pathname, search, fallbackModel, expectedType);
    if (route) routes.push(route);
  }
  return dedupeRouteResults(routes);
}

export function resolveRoutesByModel(pathname: string, search: string, model: string, forcedType?: UpstreamType): RouteResult[] {
  if (!isModelRoutedPath(pathname)) return [];

  // 根据端点推断期望的 provider 类型（显式指定时优先使用）
  const expectedType = forcedType ?? inferExpectedProviderType(pathname);
  if (!expectedType) return [];

  const routes: RouteResult[] = [];
  const seenChannelNames = new Set<string>();

  // 先检查 model alias：如果 model 是一个别名，直接解析到目标 provider + model
  const aliasTarget = aliasConfigs[model];
  if (aliasTarget) {
    // provider 字段可能是 uuid 或 channelName（兼容旧数据）
    return dedupeRouteResults((aliasTarget.targets ?? [aliasTarget])
      .map((target): RouteResult | null => {
        const route = resolveExplicitTargetRoute(pathname, search, target, expectedType);
        return route ? { ...route, virtualModel: model, returnRealModel: aliasTarget.returnRealModel === true } : null;
      })
      .filter((route): route is RouteResult => route !== null));
  }

  return findRoutesByModel(model, expectedType).map((matched) => buildRouteResult(matched.channelName, matched.entry, pathname, search));
}

export function getModels(): ModelInfo[] {
  const models: ModelInfo[] = [];
  const seenModelKeys = new Set<string>();
  const sortedConfigs = Object.entries(getConfigs()).sort((a, b) => {
    const priorityA = a[1].priority ?? 0;
    const priorityB = b[1].priority ?? 0;
    if (priorityB !== priorityA) return priorityB - priorityA;
    return a[0].localeCompare(b[0]);
  });

  for (const [channelName, entry] of sortedConfigs) {
    if (entry.enabled === false) continue;
    if (!isDirectRoutingEntry(entry)) continue;
    const routeType = entry.type ?? 'openai';
    for (const model of entry.models ?? []) {
      const modelId = getModelId(model);
      const dedupeKey = `${modelId}:${routeType}`;
      if (seenModelKeys.has(dedupeKey)) continue;
      seenModelKeys.add(dedupeKey);
      models.push({
        id: modelId,
        channelName,
        type: routeType,
        context: model.context,
        reasoning: typeof model.reasoning === 'boolean' ? model.reasoning : undefined,
        reasoningLevels: Array.isArray(model.reasoning_levels) ? (model.reasoning_levels as string[]) : undefined,
      });
    }
  }

  for (const [alias, target] of Object.entries(aliasConfigs)) {
    if (target.visible === false) continue;
    const firstRoute = (target.targets ?? [target])
      .map((routeTarget) => {
        const channelName = uuidToChannelName[routeTarget.provider] ?? routeTarget.provider;
        const entry = getConfigs()[channelName];
        if (!entry || entry.enabled === false) return null;
        const matchedModel = (entry.models ?? []).find((candidate) => getModelId(candidate) === routeTarget.model);
        return { entry, matchedModel };
      })
      .find((item): item is { entry: ConfigEntry; matchedModel: ModelConfig | undefined } => item !== null);
    if (!firstRoute) continue;
    const routeType = firstRoute.entry.type ?? 'openai';
    const dedupeKey = `${alias}:${routeType}`;
    if (seenModelKeys.has(dedupeKey)) continue;
    seenModelKeys.add(dedupeKey);
    models.push({
      id: alias,
      channelName: 'virtual-route',
      type: routeType,
      context: firstRoute.matchedModel?.context,
      reasoning: typeof firstRoute.matchedModel?.reasoning === 'boolean' ? firstRoute.matchedModel.reasoning : undefined,
      reasoningLevels: Array.isArray(firstRoute.matchedModel?.reasoning_levels) ? (firstRoute.matchedModel.reasoning_levels as string[]) : undefined,
    });
  }
  return models;
}

export function getChannelModels(): ModelInfo[] {
  const models: ModelInfo[] = [];
  const sortedConfigs = Object.entries(getConfigs()).sort((a, b) => {
    const priorityA = a[1].priority ?? 0;
    const priorityB = b[1].priority ?? 0;
    if (priorityB !== priorityA) return priorityB - priorityA;
    return a[0].localeCompare(b[0]);
  });

  for (const [channelName, entry] of sortedConfigs) {
    if (entry.enabled === false) continue;
    const routeType = entry.type ?? 'openai';
    for (const model of entry.models ?? []) {
      models.push({
        id: getModelId(model),
        channelName,
        type: routeType,
        context: model.context,
        reasoning: typeof model.reasoning === 'boolean' ? model.reasoning : undefined,
        reasoningLevels: Array.isArray(model.reasoning_levels) ? (model.reasoning_levels as string[]) : undefined,
      });
    }
  }
  return models;
}

export function getProviders(): ProviderInfo[] {
  return Object.entries(getConfigs())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([channelName, entry]) => buildProviderInfo(channelName, entry));
}

export async function createProvider(input: ProviderMutationInput): Promise<ProviderInfo> {
  await ensureProviderConfigsLoaded();
  const channelName = normalizeChannelName(input.channelName);

  if (channelName in getConfigs()) {
    throw new Error(`Provider "${channelName}" 已存在`);
  }

  const entry = buildNormalizedEntry(input);

  // 开启自动同步时立即拉取上游模型：失败则整体报错，成功则用上游列表覆盖模型列表。
  if (entry.autoSyncModels) {
    await syncEntryModelsFromUpstream(entry);
  }

  const snapshot = providerConfigs;
  validateConsoleCandidate(channelName, entry);

  try {
    await createConsoleProviderEntry(channelName, entry);
    await refreshProviderConfigs();
  } catch (error) {
    restoreProviderConfigs(snapshot);
    throw error;
  }

  return getProviderInfo(channelName)!;
}

export async function updateProvider(channelName: string, input: ProviderMutationInput): Promise<ProviderInfo> {
  await ensureProviderConfigsLoaded();
  const normalizedChannelName = normalizeChannelName(channelName);

  const existingEntry = providerConfigs[normalizedChannelName];
  if (!existingEntry) {
    throw new Error(`Provider "${normalizedChannelName}" 不存在`);
  }

  const nextChannelName = input.channelName === undefined
    ? normalizedChannelName
    : normalizeChannelName(input.channelName);
  const entry = buildNormalizedEntry(input, existingEntry);

  // 「自动同步」被开启时（新开启，或已开启且改动了地址/认证）立即拉取上游模型，
  // 失败则整体报错、不落库；成功则用上游列表覆盖模型列表。
  const autoSyncJustEnabled = entry.autoSyncModels === true && existingEntry.autoSyncModels !== true;
  const connectionChanged = entry.targetBaseUrl !== existingEntry.targetBaseUrl
    || entry.type !== existingEntry.type
    || entry.auth?.value !== existingEntry.auth?.value;
  if (entry.autoSyncModels && (autoSyncJustEnabled || connectionChanged)) {
    await syncEntryModelsFromUpstream(entry);
  }

  const snapshot = providerConfigs;
  validateConsoleCandidate(nextChannelName, entry, normalizedChannelName);

  try {
    await updateConsoleProviderEntry(normalizedChannelName, nextChannelName, entry);
    clearProviderQuotaCache(normalizedChannelName);
    if (nextChannelName !== normalizedChannelName) {
      clearProviderQuotaCache(nextChannelName);
    }
    await refreshProviderConfigs();
  } catch (error) {
    restoreProviderConfigs(snapshot);
    throw error;
  }

  return getProviderInfo(nextChannelName)!;
}

export async function deleteProvider(channelName: string): Promise<void> {
  await ensureProviderConfigsLoaded();
  const normalizedChannelName = normalizeChannelName(channelName);

  const existingEntry = providerConfigs[normalizedChannelName];
  if (!existingEntry) {
    throw new Error(`Provider "${normalizedChannelName}" does not exist`);
  }

  const snapshot = providerConfigs;

  try {
    await deleteConsoleProviderEntry(normalizedChannelName);
    clearProviderQuotaCache(normalizedChannelName);
    await refreshProviderConfigs();
  } catch (error) {
    restoreProviderConfigs(snapshot);
    throw error;
  }
}

export async function toggleProvider(channelName: string, enabled: boolean): Promise<ProviderInfo> {
  await ensureProviderConfigsLoaded();
  const normalizedChannelName = normalizeChannelName(channelName);

  const existingEntry = providerConfigs[normalizedChannelName];
  if (!existingEntry) {
    throw new Error(`Provider "${normalizedChannelName}" does not exist`);
  }

  const snapshot = providerConfigs;

  try {
    await toggleConsoleProviderEntry(normalizedChannelName, enabled);
    await refreshProviderConfigs();
  } catch (error) {
    restoreProviderConfigs(snapshot);
    throw error;
  }

  const updated = providerConfigs[normalizedChannelName];
  if (!updated) {
    restoreProviderConfigs(snapshot);
    throw new Error(`Provider "${normalizedChannelName}" was deleted during toggle`);
  }

  return buildProviderInfo(normalizedChannelName, updated);
}

/**
 * 请求上游 /v1/models 并把结果写入 entry.models（原地修改）。
 * 认证信息缺失或上游请求失败时抛错。
 */
async function syncEntryModelsFromUpstream(entry: ConfigEntry): Promise<void> {
  if (!entry.auth?.value) {
    throw new Error('开启「自动同步上游模型」需要先配置认证信息（Credential）');
  }
  const ids = await fetchUpstreamModelIds({
    targetBaseUrl: entry.targetBaseUrl,
    type: entry.type ?? 'openai',
    authHeader: entry.auth.header,
    authValue: entry.auth.value,
  });
  if (ids.length === 0) {
    throw new Error('上游未返回任何模型，无法开启自动同步');
  }
  entry.models = ids.map((id) => ({ model: id }));
}

/**
 * 24h 定时任务：为所有开启了自动同步且启用中的渠道刷新上游模型列表。
 * 单个渠道失败只记录日志、不影响其他渠道。
 */
export async function runAutoModelSync(): Promise<{ synced: number; failed: number }> {
  await ensureProviderConfigsLoaded();
  const targets = Object.entries(getConfigs()).filter(
    ([, entry]) => entry.autoSyncModels === true && entry.enabled !== false,
  );

  let synced = 0;
  let failed = 0;
  for (const [channelName, entry] of targets) {
    if (!entry.auth?.value) {
      console.warn(`[auto-sync] 跳过 "${channelName}"：未配置认证信息`);
      continue;
    }
    try {
      const ids = await fetchUpstreamModelIds({
        targetBaseUrl: entry.targetBaseUrl,
        type: entry.type ?? 'openai',
        authHeader: entry.auth.header,
        authValue: entry.auth.value,
      });
      if (ids.length === 0) {
        // 上游返回空列表时不清空既有模型，避免误伤
        console.warn(`[auto-sync] "${channelName}" 上游返回空模型列表，保留原有配置`);
        continue;
      }
      await updateConsoleProviderModels(channelName, ids.map((id) => ({ model: id })));
      synced += 1;
      console.log(`[auto-sync] "${channelName}" 已同步 ${ids.length} 个上游模型`);
    } catch (error) {
      failed += 1;
      console.warn(`[auto-sync] "${channelName}" 同步失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (synced > 0) {
    await refreshProviderConfigs();
  }
  return { synced, failed };
}
