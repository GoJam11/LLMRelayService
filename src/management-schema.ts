/**
 * Single Source of Truth (SSOT) for LLM Relay Service (LRS) management API contracts.
 *
 * IMPORTANT: Keep this module strictly dependency-free (no Hono, DB, Bun, or Node imports)
 * so it can be shared cleanly by:
 *   1. OpenAPI 3.1.0 spec (`GET /openapi.json`, `GET /api/v1/openapi.json`)
 *   2. AI discovery guide (`GET /llms.txt`, `GET /api/v1/llms.txt`)
 *   3. HTTP `/api/v1/*` routes (`src/openapi-routes.ts`)
 *   4. Remote MCP `/mcp` tools (`src/mcp-routes.ts`)
 *   5. Console Agent & API Hub (`ApiDocsPage`, fetched live from `/api/v1/openapi.json`)
 *   6. CLI package (`packages/cli`, `@gojam26/lrs-cli`)
 */

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  enum?: readonly (string | number | boolean | null)[];
  const?: string | number | boolean | null;
  default?: unknown;
  example?: unknown;
  format?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean | JsonSchema;
  oneOf?: readonly JsonSchema[];
  anyOf?: readonly JsonSchema[];
  allOf?: readonly JsonSchema[];
  $ref?: string;
  [key: string]: unknown;
}

export interface OperationParamDef {
  name: string;
  description: string;
  required?: boolean;
  schema: JsonSchema;
  example?: unknown;
}

export interface OperationBodyDef {
  description: string;
  required?: boolean;
  schema: JsonSchema;
  example?: unknown;
}

export interface ManagementOperationDef {
  id: string;
  tag: ManagementTag;
  method: HttpMethod;
  /** Path relative to `/api/v1`, using Hono `:param` syntax. */
  path: string;
  summary: string;
  description: string;
  /** Whether Bearer GATEWAY_API_KEY auth is required. */
  auth: boolean;
  /** Success HTTP status code (defaults to 200). */
  successStatus?: 200 | 201;
  pathParams?: readonly OperationParamDef[];
  queryParams?: readonly OperationParamDef[];
  requestBody?: OperationBodyDef;
  responseSchema: JsonSchema;
  responseDescription?: string;
  mcpAnnotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
  };
}

export const MANAGEMENT_TAGS = [
  { name: 'System', description: 'Health check, version, and live instance discovery.' },
  { name: 'Providers', description: 'Manage upstream AI providers (channels), connectivity tests, and model syncing.' },
  { name: 'Models', description: 'Inspect channel models and override context windows or pricing.' },
  { name: 'Aliases', description: 'Manage virtual model aliases with ordered multi-target failover.' },
  { name: 'API Keys', description: 'Issue sub-keys for apps/devices with model allowlists and USD cost quotas.' },
  { name: 'Settings', description: 'Configure gateway timeout budgets and multi-tier failover policies.' },
  { name: 'Observability', description: 'Query request logs, payload audits, filter options, and usage stats.' },
] as const;

export type ManagementTag = (typeof MANAGEMENT_TAGS)[number]['name'];

const ref = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });

const dataEnvelope = (schema: JsonSchema, description?: string): JsonSchema => ({
  type: 'object',
  ...(description ? { description } : {}),
  properties: {
    data: schema,
  },
  required: ['data'],
});

export const MANAGEMENT_COMPONENT_SCHEMAS: Record<string, JsonSchema> = {
  ErrorResponse: {
    type: 'object',
    properties: {
      error: { type: 'string', description: 'Human-readable error message.' },
    },
    required: ['error'],
  },
  OkResponse: {
    type: 'object',
    properties: {
      ok: { type: 'boolean', const: true },
    },
    required: ['ok'],
  },
  HealthResponse: {
    type: 'object',
    properties: {
      status: { type: 'string', example: 'ok' },
    },
    required: ['status'],
  },
  SystemInfo: {
    type: 'object',
    properties: {
      name: { type: 'string', example: 'LLM Relay Service' },
      version: { type: 'string', example: '0.0.0' },
      status: { type: 'string', example: 'ok' },
      counts: {
        type: 'object',
        properties: {
          providers: { type: 'integer' },
          enabledProviders: { type: 'integer' },
          aliases: { type: 'integer' },
          enabledAliases: { type: 'integer' },
          apiKeys: { type: 'integer' },
        },
        required: ['providers', 'enabledProviders', 'aliases', 'enabledAliases', 'apiKeys'],
      },
      failoverEnabled: { type: 'boolean' },
      retentionMaxRecords: { type: 'integer' },
      endpoints: {
        type: 'object',
        properties: {
          openapi: { type: 'string' },
          llmsTxt: { type: 'string' },
          mcp: { type: 'string' },
          managementApi: { type: 'string' },
          openaiProxy: { type: 'string' },
          anthropicProxy: { type: 'string' },
          explicitProviderProxy: { type: 'string' },
        },
        required: [
          'openapi',
          'llmsTxt',
          'mcp',
          'managementApi',
          'openaiProxy',
          'anthropicProxy',
          'explicitProviderProxy',
        ],
      },
    },
    required: ['name', 'version', 'status', 'counts', 'failoverEnabled', 'retentionMaxRecords', 'endpoints'],
  },
  ProviderAuth: {
    type: 'object',
    description: 'Upstream authentication header configuration.',
    properties: {
      header: {
        type: 'string',
        enum: ['authorization', 'x-api-key'],
        description: 'HTTP header used to authenticate against the upstream provider.',
      },
      value: {
        type: 'string',
        description: 'Secret credential sent to upstream (e.g. "Bearer sk-..." or "sk-..."). Write-only in safe views.',
      },
      configured: {
        type: 'boolean',
        description: 'Present on read responses indicating whether a credential is stored.',
      },
    },
  },
  ProviderProtocolEndpoint: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['openai', 'anthropic'] },
      targetBaseUrl: { type: 'string', description: 'Protocol-specific upstream base URL (may use a distinct host/port).' },
      authHeader: { type: 'string', enum: ['authorization', 'x-api-key'] },
    },
    required: ['type', 'targetBaseUrl'],
  },
  BuiltinProviderEndpoint: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['openai', 'anthropic'] },
      baseUrl: { type: 'string' },
      matchBaseUrls: { type: 'array', items: { type: 'string' } },
      defaultAuthHeader: { type: 'string', enum: ['authorization', 'x-api-key'] },
    },
    required: ['type', 'baseUrl', 'defaultAuthHeader'],
  },
  ModelConfig: {
    type: 'object',
    properties: {
      model: { type: 'string', description: 'Upstream model identifier.' },
      context: { type: 'integer', minimum: 1, description: 'Optional context window size in tokens.' },
      protocols: {
        type: 'array',
        items: { type: 'string', enum: ['openai', 'anthropic'] },
        description: 'Optional protocol restriction for this model; omit to expose on all enabled channel endpoints.',
      },
      defaultParams: {
        type: 'object',
        additionalProperties: true,
        description: 'Optional default request parameters applied when routing to this channel/model.',
      },
      paramMode: {
        type: 'string',
        enum: ['default', 'override'],
        description: 'default fills missing client params; override forces model params over client params.',
      },
    },
    required: ['model'],
    additionalProperties: true,
  },
  BuiltinProvider: {
    type: 'object',
    description: 'Registry entry for a built-in provider channel.',
    properties: {
      id: { type: 'string' },
      label: { type: 'string' },
      type: { type: 'string', enum: ['openai', 'anthropic'] },
      baseUrl: { type: 'string' },
      matchBaseUrls: { type: 'array', items: { type: 'string' } },
      suggestedName: { type: 'string' },
      defaultAuthHeader: { type: 'string', enum: ['authorization', 'x-api-key'] },
      defaultAutoSyncModels: { type: 'boolean' },
      iconText: { type: 'string' },
      iconBg: { type: 'string' },
      iconFg: { type: 'string' },
      capabilities: {
        type: 'object',
        properties: {
          quota: { type: 'boolean' },
          claudeCodeCompat: { type: 'boolean' },
          upstreamCostReporting: { type: 'boolean' },
        },
        required: ['quota'],
      },
      endpoints: {
        type: 'array',
        items: ref('BuiltinProviderEndpoint'),
      },
    },
    required: ['id', 'label', 'type', 'baseUrl', 'suggestedName', 'defaultAuthHeader', 'capabilities', 'endpoints'],
  },
  ProviderQuotaWindow: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      period: { type: 'string', enum: ['5h', 'daily', 'weekly', 'monthly', 'balance', 'other'] },
      label: { type: 'string' },
      unit: { type: 'string', enum: ['usd', 'tokens', 'requests', 'credits'] },
      limit: { type: ['number', 'null'] },
      used: { type: ['number', 'null'] },
      remaining: { type: ['number', 'null'] },
      remainingPercent: { type: ['number', 'null'] },
      usedPercent: { type: ['number', 'null'] },
      startedAt: { type: ['string', 'null'] },
      resetsAt: { type: ['string', 'null'] },
      status: { type: 'string', enum: ['active', 'idle', 'exhausted', 'available'] },
    },
    required: ['id', 'period', 'label', 'unit', 'status'],
  },
  ProviderBalanceBreakdownItem: {
    type: 'object',
    properties: {
      currency: { type: 'string', example: 'CNY' },
      total: { type: 'number', example: 3.6 },
      granted: { type: ['number', 'null'], example: 1.02 },
      toppedUp: { type: ['number', 'null'], example: 2.57 },
    },
    required: ['currency', 'total'],
  },
  ProviderQuota: {
    type: 'object',
    properties: {
      channelName: { type: 'string' },
      builtinProvider: { type: 'string' },
      builtinProviderLabel: { type: 'string' },
      currency: {
        type: 'string',
        example: 'USD',
        description: 'ISO currency code returned by upstream (e.g. "USD", "CNY").',
      },
      balance: { type: ['number', 'null'] },
      totalUsed: { type: ['number', 'null'] },
      planName: { type: 'string', description: 'Resolved subscription plan display name (e.g. "Go", "Pro").' },
      isAvailable: {
        type: 'boolean',
        description: 'Whether the upstream account currently has available balance.',
      },
      balanceBreakdown: {
        type: 'array',
        items: ref('ProviderBalanceBreakdownItem'),
        description: 'Per-currency balance breakdown (e.g. DeepSeek granted and topped-up balances).',
      },
      windows: { type: 'array', items: ref('ProviderQuotaWindow') },
      fetchedAt: { type: 'integer' },
      cached: { type: 'boolean' },
      raw: { description: 'Raw upstream credits response payload when available.' },
    },
    required: ['channelName', 'builtinProvider', 'builtinProviderLabel', 'currency', 'windows', 'fetchedAt', 'cached'],
  },
  ProviderPricingConfig: {
    type: 'object',
    description: 'Channel-level billing policy: API list price vs actual/discounted cost.',
    properties: {
      billingMode: {
        type: 'string',
        enum: ['list', 'actual'],
        default: 'list',
        description: 'list = API list price; actual = channel actual/discounted cost.',
      },
      discountMultiplier: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        default: 1,
        description: 'Multiplier applied to list price when computing actual cost (e.g. 0.1 = 10%, 0 = subscription/free).',
      },
      preferUpstreamCost: {
        type: 'boolean',
        description: 'When billingMode is actual, prefer upstream-reported cost (e.g. Vercel gateway_cost/cost) before falling back to multiplier/override.',
      },
    },
  },
  Provider: {
    type: 'object',
    properties: {
      channelName: { type: 'string', description: 'Unique channel identifier (letters, numbers, ., _, -).' },
      providerUuid: { type: 'string' },
      channelKind: {
        type: 'string',
        enum: ['builtin', 'custom'],
        description: 'Whether the channel uses a built-in provider preset or a custom endpoint.',
      },
      builtinProvider: {
        type: ['string', 'null'],
        description: 'Built-in provider identifier (e.g. "vercel", "openai"), or null for custom channels.',
      },
      builtinProviderLabel: { type: ['string', 'null'] },
      supportsQuota: {
        type: 'boolean',
        description: 'Whether live remaining-quota lookup is supported for this channel.',
      },
      type: { type: 'string', enum: ['openai', 'anthropic'] },
      targetBaseUrl: { type: 'string', description: 'OpenAI-compatible URLs usually include /v1; Anthropic-compatible may omit /v1.' },
      endpoints: {
        type: 'array',
        items: ref('ProviderProtocolEndpoint'),
        description: 'All protocol endpoints enabled on this channel (supports multi-protocol channels with distinct URLs/ports and auth headers).',
      },
      systemPrompt: { type: ['string', 'null'] },
      priority: { type: 'integer', description: 'Higher values are selected first during auto-routing.' },
      enabled: { type: 'boolean' },
      routingVisibility: {
        type: 'string',
        enum: ['direct', 'explicit_only'],
        description: 'direct participates in /v1/* auto-routing; explicit_only is only reachable via /providers/:channel/* or aliases.',
      },
      models: { type: 'array', items: ref('ModelConfig') },
      auth: { anyOf: [ref('ProviderAuth'), { type: 'null' }] },
      responsesMode: {
        type: 'string',
        enum: ['native', 'chat_compat', 'disabled'],
        description: 'OpenAI only. chat_compat translates /v1/responses <-> /v1/chat/completions automatically.',
      },
      extraFields: { type: ['object', 'null'], additionalProperties: true },
      pricingConfig: ref('ProviderPricingConfig'),
      autoSyncModels: { type: 'boolean', description: 'When true, sync upstream /models on save and every 24h.' },
      claudeCodeCompat: { type: 'boolean', description: 'Anthropic only on adapters declaring capabilities.claudeCodeCompat (e.g. cliproxyapi). Move system prompt into the first user turn to bypass proxy cloaking.' },
      healthStatus: {
        type: 'string',
        enum: ['healthy', 'degraded', 'down', 'no-data'],
        description: 'Computed from the last hour of traffic on list endpoints.',
      },
    },
    required: ['channelName', 'type', 'targetBaseUrl', 'priority', 'enabled', 'routingVisibility', 'models'],
  },
  ProviderCreateInput: {
    type: 'object',
    properties: {
      channelName: { type: 'string', description: 'Unique channel name (must start with alphanumeric; allows ., _, -).' },
      builtinProvider: {
        type: ['string', 'null'],
        description: 'Optional built-in adapter ID (e.g. "vercel", "cliproxyapi"). Provides default URLs, protocol features, and quota lookup; targetBaseUrl remains editable for proxies/mirrors.',
      },
      type: { type: 'string', enum: ['openai', 'anthropic'], default: 'openai' },
      targetBaseUrl: { type: 'string', description: 'Upstream base URL (include /v1 for OpenAI-compatible channels). Optional when builtinProvider or endpoints is provided.' },
      endpoints: {
        type: ['array', 'null'],
        items: ref('ProviderProtocolEndpoint'),
        description: 'Optional list of protocol endpoints for multi-protocol channels.',
      },
      systemPrompt: { type: ['string', 'null'] },
      models: {
        type: 'array',
        items: { anyOf: [{ type: 'string' }, ref('ModelConfig')] },
        description: 'List of model IDs or ModelConfig objects.',
      },
      priority: { type: 'integer', default: 0 },
      routingVisibility: { type: 'string', enum: ['direct', 'explicit_only'], default: 'direct' },
      auth: {
        type: ['object', 'null'],
        properties: {
          header: { type: 'string', enum: ['authorization', 'x-api-key'] },
          value: { type: 'string' },
        },
      },
      responsesMode: { type: ['string', 'null'], enum: ['native', 'chat_compat', 'disabled', null] },
      extraFields: { type: ['object', 'null'], additionalProperties: true },
      pricingConfig: { anyOf: [ref('ProviderPricingConfig'), { type: 'null' }] },
      autoSyncModels: { type: ['boolean', 'null'] },
      claudeCodeCompat: { type: ['boolean', 'null'] },
      enabled: { type: ['boolean', 'null'], default: true },
    },
    required: ['channelName'],
  },
  ProviderUpdateInput: {
    type: 'object',
    description: 'Partial update payload; omitted fields remain unchanged (including enabled).',
    properties: {
      channelName: { type: 'string', description: 'Optional new channel name (renames the channel).' },
      builtinProvider: {
        type: ['string', 'null'],
        description: 'Set to a built-in provider ID to bind, or null to switch to a custom channel.',
      },
      type: { type: 'string', enum: ['openai', 'anthropic'] },
      targetBaseUrl: { type: 'string' },
      endpoints: {
        type: ['array', 'null'],
        items: ref('ProviderProtocolEndpoint'),
      },
      systemPrompt: { type: ['string', 'null'] },
      models: {
        type: ['array', 'null'],
        items: { anyOf: [{ type: 'string' }, ref('ModelConfig')] },
      },
      priority: { type: 'integer' },
      routingVisibility: { type: ['string', 'null'], enum: ['direct', 'explicit_only', null] },
      auth: {
        type: ['object', 'null'],
        properties: {
          header: { type: 'string', enum: ['authorization', 'x-api-key'] },
          value: { type: 'string' },
        },
      },
      responsesMode: { type: ['string', 'null'], enum: ['native', 'chat_compat', 'disabled', null] },
      extraFields: { type: ['object', 'null'], additionalProperties: true },
      pricingConfig: { anyOf: [ref('ProviderPricingConfig'), { type: 'null' }] },
      autoSyncModels: { type: ['boolean', 'null'] },
      claudeCodeCompat: { type: ['boolean', 'null'] },
      enabled: { type: ['boolean', 'null'] },
    },
  },
  ProviderEnabledInput: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean' },
    },
    required: ['enabled'],
  },
  ProviderTestInput: {
    type: 'object',
    properties: {
      model: { type: 'string', description: 'Optional model ID to test; defaults to the first configured model.' },
      type: { type: 'string', enum: ['openai', 'anthropic'], description: 'Optional protocol to test when the channel exposes multiple endpoints.' },
    },
  },
  ProviderTestResult: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['ok', 'error'] },
      statusCode: { type: 'integer' },
      message: { type: 'string' },
      latencyMs: { type: 'number' },
      model: { type: 'string' },
      rawResponse: { description: 'Upstream raw response payload when available.' },
    },
    required: ['status', 'statusCode', 'message', 'latencyMs', 'model'],
  },
  UpstreamModelsPreviewInput: {
    type: 'object',
    properties: {
      targetBaseUrl: { type: 'string' },
      type: { type: 'string', enum: ['openai', 'anthropic'] },
      authHeader: { type: 'string', enum: ['authorization', 'x-api-key', 'auto'] },
      authValue: { type: 'string' },
    },
    required: ['targetBaseUrl', 'authValue'],
  },
  UpstreamModelsResult: {
    type: 'object',
    properties: {
      models: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          required: ['id'],
        },
      },
    },
    required: ['models'],
  },
  ModelPricing: {
    type: 'object',
    properties: {
      input: { type: 'number', description: 'USD per 1M input tokens.' },
      output: { type: 'number', description: 'USD per 1M output tokens.' },
      cache_read: { type: 'number', description: 'USD per 1M cache-read tokens.' },
      cache_write: { type: 'number', description: 'USD per 1M cache-write tokens.' },
    },
    additionalProperties: true,
  },
  ChannelModel: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      channelName: { type: 'string' },
      type: { type: 'string', enum: ['openai', 'anthropic'] },
      protocols: { type: 'array', items: { type: 'string', enum: ['openai', 'anthropic'] } },
      channelProtocols: { type: 'array', items: { type: 'string', enum: ['openai', 'anthropic'] } },
      explicitProtocols: { type: 'array', items: { type: 'string', enum: ['openai', 'anthropic'] } },
      context: { type: 'integer' },
      defaultParams: { type: 'object', additionalProperties: true },
      paramMode: { type: 'string', enum: ['default', 'override'] },
      pricing: ref('ModelPricing'),
      listPricing: ref('ModelPricing'),
      actualPricing: ref('ModelPricing'),
      effectiveBillingMode: { type: 'string', enum: ['list', 'actual'] },
      channelBillingMode: { type: 'string', enum: ['list', 'actual'] },
      effectiveDiscountMultiplier: { type: 'number' },
      channelDiscountMultiplier: { type: 'number' },
      preferUpstreamCost: { type: 'boolean' },
      actualSource: { type: 'string', enum: ['upstream', 'model_actual_override', 'multiplier', 'list_fallback'] },
      override: { type: 'object', additionalProperties: true },
    },
    required: ['id', 'channelName', 'type'],
    additionalProperties: true,
  },
  ChannelModelsResponse: {
    type: 'object',
    properties: {
      items: { type: 'array', items: ref('ChannelModel'), description: 'Unified deduplicated channel/model entities.' },
      openai: { type: 'array', items: ref('ChannelModel') },
      anthropic: { type: 'array', items: ref('ChannelModel') },
    },
    required: ['openai', 'anthropic'],
  },
  ModelMetadataOverrideInput: {
    type: 'object',
    properties: {
      context: { type: ['integer', 'null'], minimum: 1, description: 'Context window override in tokens.' },
      pricing: { anyOf: [ref('ModelPricing'), { type: 'null' }] },
      billingMode: { type: ['string', 'null'], enum: ['inherit', 'list', 'actual', null] },
      discountMultiplier: { type: ['number', 'null'], minimum: 0, maximum: 100 },
      actualPricing: { anyOf: [ref('ModelPricing'), { type: 'null' }] },
      protocols: {
        type: ['array', 'null'],
        items: { type: 'string', enum: ['openai', 'anthropic'] },
        description: 'Optional protocol restriction for this channel/model.',
      },
      defaultParams: {
        type: ['object', 'null'],
        additionalProperties: true,
        description: 'Optional model-level default request parameters.',
      },
      paramMode: {
        type: ['string', 'null'],
        enum: ['default', 'override', null],
      },
    },
  },
  ModelAliasTarget: {
    type: 'object',
    properties: {
      provider: { type: 'string', description: 'Target channelName.' },
      model: { type: 'string', description: 'Upstream model ID on that channel.' },
      params: { type: 'object', additionalProperties: true, description: 'Optional route-target parameter overrides.' },
      paramMode: { type: 'string', enum: ['default', 'override'] },
    },
    required: ['provider', 'model'],
  },
  ModelAlias: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      alias: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      targets: { type: 'array', items: ref('ModelAliasTarget') },
      description: { type: ['string', 'null'] },
      visible: { type: 'boolean', description: 'Whether exposed in /v1/models.' },
      enabled: { type: 'boolean' },
      returnRealModel: { type: 'boolean', description: 'When false, rewrite response model back to alias name.' },
      createdAt: { type: 'integer' },
      updatedAt: { type: 'integer' },
    },
    required: ['id', 'alias', 'provider', 'model', 'targets', 'visible', 'enabled', 'returnRealModel'],
  },
  ModelAliasCreateInput: {
    type: 'object',
    properties: {
      alias: { type: 'string', description: 'Public virtual model name (letters, numbers, ., _, -).' },
      provider: { type: 'string', description: 'Primary target channelName (used when targets is omitted).' },
      model: { type: 'string', description: 'Primary target model ID (used when targets is omitted).' },
      targets: {
        type: 'array',
        minItems: 1,
        items: ref('ModelAliasTarget'),
        description: 'Ordered list of failover targets. Overrides provider/model when supplied.',
      },
      description: { type: ['string', 'null'] },
      visible: { type: 'boolean', default: true },
      enabled: { type: 'boolean', default: true },
      returnRealModel: { type: 'boolean', default: false },
    },
    required: ['alias'],
  },
  ModelAliasUpdateInput: {
    type: 'object',
    properties: {
      alias: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      targets: { type: 'array', minItems: 1, items: ref('ModelAliasTarget') },
      description: { type: ['string', 'null'] },
      visible: { type: 'boolean' },
      enabled: { type: 'boolean' },
      returnRealModel: { type: 'boolean' },
    },
  },
  ManagedApiKey: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      prefix: { type: 'string' },
      created_at: { type: 'integer' },
      last_used_at: { type: ['integer', 'null'] },
      allowed_models: { type: 'array', items: { type: 'string' } },
      cost_quota: { type: ['number', 'null'], description: 'USD spending limit; null means unlimited.' },
      cost_used: { type: 'number', description: 'Accumulated spend in USD.' },
      cost_remaining: { type: ['number', 'null'] },
      quota_exhausted: { type: 'boolean' },
    },
    required: ['id', 'name', 'prefix', 'created_at', 'allowed_models', 'cost_quota', 'cost_used', 'quota_exhausted'],
  },
  ManagedApiKeyDetail: {
    allOf: [
      ref('ManagedApiKey'),
      {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Full secret key value.' },
        },
        required: ['key'],
      },
    ],
  },
  ManagedApiKeyCreateInput: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Friendly label for the client/device/app.' },
      cost_quota: {
        type: ['number', 'null'],
        minimum: 0,
        description: 'Optional hard USD spending cap; null or omitted means unlimited.',
      },
    },
    required: ['name'],
  },
  ManagedApiKeyCreateResult: {
    type: 'object',
    properties: {
      key: { type: 'string' },
      record: ref('ManagedApiKey'),
    },
    required: ['key', 'record'],
  },
  ManagedApiKeyRenameInput: {
    type: 'object',
    properties: {
      name: { type: 'string' },
    },
    required: ['name'],
  },
  ManagedApiKeyAllowedModelsInput: {
    type: 'object',
    properties: {
      models: {
        type: 'array',
        items: { type: 'string' },
        description: 'Empty array removes restrictions (allows all models).',
      },
    },
    required: ['models'],
  },
  ManagedApiKeyQuotaInput: {
    type: 'object',
    properties: {
      cost_quota: {
        type: ['number', 'null'],
        minimum: 0,
        description: 'Hard USD cap; null removes the quota.',
      },
    },
    required: ['cost_quota'],
  },
  GatewayTimeoutSettings: {
    type: 'object',
    properties: {
      defaultFirstByteTimeoutMs: { type: 'integer', minimum: 1000, maximum: 900000 },
      streamFirstByteTimeoutMs: { type: 'integer', minimum: 1000, maximum: 900000 },
      imageFirstByteTimeoutMs: { type: 'integer', minimum: 1000, maximum: 900000 },
      responseIdleTimeoutMs: { type: 'integer', minimum: 0, maximum: 3600000 },
      defaults: { type: 'object', additionalProperties: true },
      limits: { type: 'object', additionalProperties: true },
      updatedAt: { type: ['integer', 'null'] },
    },
    required: [
      'defaultFirstByteTimeoutMs',
      'streamFirstByteTimeoutMs',
      'imageFirstByteTimeoutMs',
      'responseIdleTimeoutMs',
    ],
  },
  GatewayTimeoutSettingsInput: {
    type: 'object',
    properties: {
      defaultFirstByteTimeoutMs: { type: 'integer', minimum: 1000, maximum: 900000 },
      streamFirstByteTimeoutMs: { type: 'integer', minimum: 1000, maximum: 900000 },
      imageFirstByteTimeoutMs: { type: 'integer', minimum: 1000, maximum: 900000 },
      responseIdleTimeoutMs: { type: 'integer', minimum: 0, maximum: 3600000, description: '0 disables idle timeout.' },
    },
  },
  CustomModelFallbackRule: {
    type: 'object',
    properties: {
      model: { type: 'string' },
      fallbacks: { type: 'array', minItems: 1, items: { type: 'string' } },
    },
    required: ['model', 'fallbacks'],
  },
  GatewayFailoverPolicy: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean' },
      retryAttempts: { type: 'integer', minimum: 0, maximum: 5 },
      modelFallbackMode: { type: 'string', enum: ['disabled', 'same_model', 'any_model'] },
      maxFallbackAttempts: { type: 'integer', minimum: 0, maximum: 20 },
      customModelFallbacks: { type: 'array', items: ref('CustomModelFallbackRule') },
      retryOnTimeout: { type: 'boolean' },
      retryOnNetworkError: { type: 'boolean' },
      retryOnStatusCodes: { type: 'array', items: { type: 'integer', minimum: 400, maximum: 599 } },
      retryOnStatusRanges: { type: 'array', items: { type: 'string', enum: ['5xx'] } },
      defaults: { type: 'object', additionalProperties: true },
      limits: { type: 'object', additionalProperties: true },
      updatedAt: { type: ['integer', 'null'] },
    },
    required: [
      'enabled',
      'retryAttempts',
      'modelFallbackMode',
      'maxFallbackAttempts',
      'customModelFallbacks',
      'retryOnTimeout',
      'retryOnNetworkError',
      'retryOnStatusCodes',
      'retryOnStatusRanges',
    ],
  },
  GatewayFailoverPolicyInput: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean' },
      retryAttempts: { type: 'integer', minimum: 0, maximum: 5 },
      modelFallbackMode: { type: 'string', enum: ['disabled', 'same_model', 'any_model'] },
      maxFallbackAttempts: { type: 'integer', minimum: 0, maximum: 20 },
      customModelFallbacks: { type: 'array', items: ref('CustomModelFallbackRule') },
      retryOnTimeout: { type: 'boolean' },
      retryOnNetworkError: { type: 'boolean' },
      retryOnStatusCodes: { type: 'array', items: { type: 'integer', minimum: 400, maximum: 599 } },
      retryOnStatusRanges: { type: 'array', items: { type: 'string', enum: ['5xx'] } },
    },
  },
  RequestDetailStorageUsage: {
    type: 'object',
    properties: {
      currentDetailBytes: { type: 'integer', minimum: 0 },
      rowsWithDetails: { type: 'integer', minimum: 0 },
      totalRows: { type: 'integer', minimum: 0 },
      tableTotalBytes: { type: ['integer', 'null'], minimum: 0 },
    },
    required: ['currentDetailBytes', 'rowsWithDetails', 'totalRows', 'tableTotalBytes'],
  },
  RequestDetailStorageSettings: {
    type: 'object',
    properties: {
      maxDetailBytes: {
        type: 'integer',
        minimum: 0,
        description: 'Max retained request detail bytes (payloads + headers). 0 disables byte-based pruning.',
      },
      maxRecords: {
        type: 'integer',
        minimum: 0,
        description: 'Max retained request records. 0 disables count-based pruning.',
      },
      defaults: { type: 'object', additionalProperties: true },
      limits: { type: 'object', additionalProperties: true },
      updatedAt: { type: ['integer', 'null'] },
      usage: ref('RequestDetailStorageUsage'),
    },
    required: ['maxDetailBytes', 'maxRecords'],
  },
  RequestDetailStorageSettingsInput: {
    type: 'object',
    properties: {
      maxDetailBytes: {
        type: 'integer',
        minimum: 0,
        description: 'Max retained request detail bytes (0 = unlimited, or 100 MiB – 1 TiB).',
      },
      maxRecords: {
        type: 'integer',
        minimum: 0,
        description: 'Max retained request records (0 = unlimited, or 200 – 10,000,000).',
      },
    },
  },
  RequestDetailPruneResult: {
    type: 'object',
    properties: {
      prunedRows: { type: 'integer', minimum: 0 },
      deletedRecords: { type: 'integer', minimum: 0 },
      freedBytes: { type: 'integer', minimum: 0 },
      remainingBytes: { type: 'integer', minimum: 0 },
      usage: ref('RequestDetailStorageUsage'),
    },
    required: ['prunedRows', 'deletedRecords', 'freedBytes', 'remainingBytes', 'usage'],
  },
  GatewayCorsSettings: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean', description: 'Whether cross-origin (CORS) headers are enabled.' },
      allowOrigin: {
        type: 'string',
        description: '"*" or comma-separated allowed origin URLs (e.g. "https://app.example.com").',
      },
      defaults: { type: 'object', additionalProperties: true },
      updatedAt: { type: ['integer', 'null'] },
    },
    required: ['enabled', 'allowOrigin'],
  },
  GatewayCorsSettingsInput: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean' },
      allowOrigin: { type: 'string' },
    },
  },
  RequestSummary: {
    type: 'object',
    properties: {
      request_id: { type: 'string' },
      created_at: { type: 'integer' },
      route_prefix: { type: 'string' },
      upstream_type: { type: 'string', enum: ['openai', 'anthropic'] },
      request_model: { type: 'string' },
      response_status: { type: ['integer', 'null'] },
      client_label: { type: 'string' },
      api_key_name: { type: ['string', 'null'] },
      path: { type: 'string' },
    },
    additionalProperties: true,
  },
  RequestDetail: {
    type: 'object',
    properties: {
      record: { type: 'object', additionalProperties: true },
      previous: { type: ['object', 'null'], additionalProperties: true },
      analysis: { type: 'object', additionalProperties: true },
      source_request_type: { type: 'string' },
      client_label: { type: 'string' },
      api_key_id: { type: ['string', 'null'] },
      api_key_name: { type: ['string', 'null'] },
    },
    additionalProperties: true,
  },
  UsageStats: {
    type: 'object',
    description: 'Aggregated usage, latency, cache, and cost metrics.',
    additionalProperties: true,
  },
  FilterOptions: {
    type: 'object',
    properties: {
      routes: { type: 'array', items: { type: 'string' } },
      models: { type: 'array', items: { type: 'string' } },
      clients: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            value: { type: 'string' },
            label: { type: 'string' },
          },
          required: ['value', 'label'],
        },
      },
    },
    required: ['routes', 'models', 'clients'],
  },
};

const REQUEST_FILTER_QUERY_PARAMS: readonly OperationParamDef[] = [
  { name: 'route', description: 'Filter by provider channel name.', schema: { type: 'string' } },
  { name: 'model', description: 'Filter by model name.', schema: { type: 'string' } },
  { name: 'client', description: 'Filter by client label or __anonymous__.', schema: { type: 'string' } },
  { name: 'api_key_name', description: 'Filter by managed API key name.', schema: { type: 'string' } },
  { name: 'search', description: 'Keyword search across request records.', schema: { type: 'string' } },
  { name: 'status', description: 'Filter by outcome status.', schema: { type: 'string', enum: ['success', 'error'] } },
  {
    name: 'cache_state',
    description: 'Filter by prompt cache state.',
    schema: { type: 'string', enum: ['hit', 'create', 'miss', 'bypass', 'error'] },
  },
  {
    name: 'range',
    description: 'Relative time range preset.',
    schema: { type: 'string', enum: ['1h', '24h', '72h', '7d', '30d', 'today', 'yesterday', 'this_month'] },
  },
  { name: 'from', description: 'Start timestamp (ms/s epoch or ISO-8601).', schema: { type: 'string' } },
  { name: 'to', description: 'End timestamp (ms/s epoch or ISO-8601).', schema: { type: 'string' } },
  {
    name: 'cost_mode',
    description: 'Cost calculation perspective: configured (follow channel/model setting), list (API list price), or actual (channel actual/discounted cost).',
    schema: { type: 'string', enum: ['configured', 'list', 'actual'] },
  },
];

export const MANAGEMENT_OPERATIONS = [
  // ── System ────────────────────────────────────────────────────────────────
  {
    id: 'get_health',
    tag: 'System',
    method: 'GET',
    path: '/health',
    summary: 'Health check',
    description: 'Check whether the LRS management API is reachable. Does not require authentication.',
    auth: false,
    responseSchema: ref('HealthResponse'),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_system_info',
    tag: 'System',
    method: 'GET',
    path: '/system',
    summary: 'Instance overview and discovery URLs',
    description: 'Return version, resource counts, failover status, retention limit, and discovery endpoints (OpenAPI, llms.txt, MCP, proxy prefixes).',
    auth: true,
    responseSchema: dataEnvelope(ref('SystemInfo')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },

  // ── Providers ─────────────────────────────────────────────────────────────
  {
    id: 'list_builtin_providers',
    tag: 'Providers',
    method: 'GET',
    path: '/builtin-providers',
    summary: 'List built-in provider definitions',
    description: 'Return all built-in provider presets and their capabilities (e.g. quota lookup support).',
    auth: true,
    responseSchema: dataEnvelope({ type: 'array', items: ref('BuiltinProvider') }),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'list_providers',
    tag: 'Providers',
    method: 'GET',
    path: '/providers',
    summary: 'List all provider channels',
    description: 'Return all configured upstream provider channels with computed 1h healthStatus (auth secrets are omitted).',
    auth: true,
    responseSchema: dataEnvelope({ type: 'array', items: ref('Provider') }),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_provider',
    tag: 'Providers',
    method: 'GET',
    path: '/providers/:channelName',
    summary: 'Get provider channel detail',
    description: 'Inspect a single provider channel. On MCP, auth.value is redacted by default unless includeAuth is true; on HTTP it defaults to true for backward compatibility.',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Channel identifier.', required: true, schema: { type: 'string' } },
    ],
    queryParams: [
      {
        name: 'includeAuth',
        description: 'Set to "true" to include the raw upstream auth value, or "false" to redact it.',
        schema: { type: 'string', enum: ['true', 'false'] },
      },
    ],
    responseSchema: dataEnvelope(ref('Provider')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'create_provider',
    tag: 'Providers',
    method: 'POST',
    path: '/providers',
    summary: 'Create a provider channel',
    description: 'Register a new OpenAI- or Anthropic-compatible upstream provider channel.',
    auth: true,
    successStatus: 201,
    requestBody: {
      description: 'New provider channel configuration.',
      required: true,
      schema: ref('ProviderCreateInput'),
      example: {
        channelName: 'my-openai',
        type: 'openai',
        targetBaseUrl: 'https://api.openai.com/v1',
        models: ['gpt-4o', 'gpt-4o-mini'],
        priority: 100,
        routingVisibility: 'direct',
        auth: { header: 'authorization', value: 'Bearer sk-xxxx' },
        responsesMode: 'native',
      },
    },
    responseSchema: dataEnvelope(ref('Provider')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    id: 'update_provider',
    tag: 'Providers',
    method: 'PATCH',
    path: '/providers/:channelName',
    summary: 'Update a provider channel',
    description: 'Partially update an existing provider channel. Omitted fields remain unchanged (including enabled).',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Existing channel identifier.', required: true, schema: { type: 'string' } },
    ],
    requestBody: {
      description: 'Fields to update.',
      required: true,
      schema: ref('ProviderUpdateInput'),
      example: {
        priority: 50,
        models: ['gpt-4o-mini'],
      },
    },
    responseSchema: dataEnvelope(ref('Provider')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'delete_provider',
    tag: 'Providers',
    method: 'DELETE',
    path: '/providers/:channelName',
    summary: 'Delete a provider channel',
    description: 'Permanently remove a provider channel. Prefer toggle_provider(enabled=false) when reversible.',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Channel identifier to delete.', required: true, schema: { type: 'string' } },
    ],
    responseSchema: dataEnvelope(ref('OkResponse')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  {
    id: 'toggle_provider',
    tag: 'Providers',
    method: 'PATCH',
    path: '/providers/:channelName/enabled',
    summary: 'Enable or disable a provider channel',
    description: 'Toggle whether a channel participates in routing without deleting its configuration.',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Channel identifier.', required: true, schema: { type: 'string' } },
    ],
    requestBody: {
      description: 'Target enabled state.',
      required: true,
      schema: ref('ProviderEnabledInput'),
      example: { enabled: false },
    },
    responseSchema: dataEnvelope(ref('Provider')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'test_provider',
    tag: 'Providers',
    method: 'POST',
    path: '/providers/:channelName/test',
    summary: 'Test provider connectivity',
    description: 'Send a minimal probe request using the channel credentials and report status, latencyMs, and message.',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Channel identifier.', required: true, schema: { type: 'string' } },
    ],
    requestBody: {
      description: 'Optional model override for the connectivity probe.',
      required: false,
      schema: ref('ProviderTestInput'),
      example: { model: 'gpt-4o-mini' },
    },
    responseSchema: dataEnvelope(ref('ProviderTestResult')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_provider_quota',
    tag: 'Providers',
    method: 'GET',
    path: '/providers/:channelName/quota',
    summary: 'Fetch remaining quota for a built-in provider',
    description: 'Query live remaining credits, balance breakdowns, and quota windows (e.g. Vercel AI Gateway 5h/monthly, CommandCode 5h/weekly/monthly, DeepSeek official CNY/USD balance) for supported built-in providers (vercel, commandcode, deepseek).',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Channel identifier.', required: true, schema: { type: 'string' } },
    ],
    queryParams: [
      {
        name: 'refresh',
        description: 'Set to "true" to bypass the 30s server cache.',
        schema: { type: 'string', enum: ['true', 'false'] },
      },
    ],
    responseSchema: dataEnvelope(ref('ProviderQuota')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'list_upstream_models',
    tag: 'Providers',
    method: 'GET',
    path: '/providers/:channelName/upstream-models',
    summary: 'Fetch upstream models for a channel',
    description: 'Query the upstream provider /models endpoint using the saved credentials for this channel.',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Channel identifier.', required: true, schema: { type: 'string' } },
    ],
    responseSchema: dataEnvelope(ref('UpstreamModelsResult')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'preview_upstream_models',
    tag: 'Providers',
    method: 'POST',
    path: '/upstream-models-preview',
    summary: 'Preview upstream models before saving',
    description: 'Query an upstream /models endpoint using unsaved connection parameters.',
    auth: true,
    requestBody: {
      description: 'Temporary upstream connection parameters.',
      required: true,
      schema: ref('UpstreamModelsPreviewInput'),
      example: {
        targetBaseUrl: 'https://api.openai.com/v1',
        type: 'openai',
        authHeader: 'authorization',
        authValue: 'Bearer sk-xxxx',
      },
    },
    responseSchema: dataEnvelope(ref('UpstreamModelsResult')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },

  // ── Models ────────────────────────────────────────────────────────────────
  {
    id: 'list_models',
    tag: 'Models',
    method: 'GET',
    path: '/models',
    summary: 'List all enabled channel models',
    description: 'Return enabled models grouped by openai and anthropic with context windows, pricing, and manual overrides.',
    auth: true,
    responseSchema: dataEnvelope(ref('ChannelModelsResponse')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'set_model_metadata',
    tag: 'Models',
    method: 'PATCH',
    path: '/models/:channelName/:modelId/metadata',
    summary: 'Override model context or pricing',
    description: 'Set manual context window length and/or pricing override (USD per 1M tokens) for a channel model.',
    auth: true,
    pathParams: [
      { name: 'channelName', description: 'Channel identifier.', required: true, schema: { type: 'string' } },
      { name: 'modelId', description: 'Model identifier on that channel.', required: true, schema: { type: 'string' } },
    ],
    requestBody: {
      description: 'Context window and/or pricing override.',
      required: true,
      schema: ref('ModelMetadataOverrideInput'),
      example: {
        context: 128000,
        pricing: { input: 1.25, output: 2.5, cache_read: 0.125, cache_write: 1.5 },
      },
    },
    responseSchema: dataEnvelope(ref('ChannelModel')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },

  // ── Aliases ───────────────────────────────────────────────────────────────
  {
    id: 'list_aliases',
    tag: 'Aliases',
    method: 'GET',
    path: '/aliases',
    summary: 'List virtual model aliases',
    description: 'Return all configured virtual model aliases and their ordered failover target chains.',
    auth: true,
    responseSchema: dataEnvelope({ type: 'array', items: ref('ModelAlias') }),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'create_alias',
    tag: 'Aliases',
    method: 'POST',
    path: '/aliases',
    summary: 'Create a virtual model alias',
    description: 'Create a virtual model name (e.g. "fast", "chat", "code") bound to one or more ordered provider+model targets.',
    auth: true,
    successStatus: 201,
    requestBody: {
      description: 'Alias definition with single provider/model or ordered targets array.',
      required: true,
      schema: ref('ModelAliasCreateInput'),
      example: {
        alias: 'fast',
        targets: [
          { provider: 'primary-openai', model: 'gpt-4o-mini' },
          { provider: 'backup-anthropic', model: 'claude-3-5-haiku-latest' },
        ],
        description: 'Fast everyday model with automatic backup',
        visible: true,
        enabled: true,
        returnRealModel: false,
      },
    },
    responseSchema: dataEnvelope(ref('ModelAlias')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    id: 'update_alias',
    tag: 'Aliases',
    method: 'PATCH',
    path: '/aliases/:id',
    summary: 'Update a virtual model alias',
    description: 'Partially update an alias by numeric ID.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Numeric alias ID.', required: true, schema: { type: 'integer' } },
    ],
    requestBody: {
      description: 'Fields to update.',
      required: true,
      schema: ref('ModelAliasUpdateInput'),
      example: { description: 'Updated everyday alias', visible: true },
    },
    responseSchema: dataEnvelope(ref('ModelAlias')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'toggle_alias',
    tag: 'Aliases',
    method: 'PATCH',
    path: '/aliases/:id/enabled',
    summary: 'Enable or disable a model alias',
    description: 'Toggle whether a virtual alias is active without deleting it.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Numeric alias ID.', required: true, schema: { type: 'integer' } },
    ],
    requestBody: {
      description: 'Target enabled state.',
      required: true,
      schema: ref('ProviderEnabledInput'),
      example: { enabled: true },
    },
    responseSchema: dataEnvelope(ref('ModelAlias')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'delete_alias',
    tag: 'Aliases',
    method: 'DELETE',
    path: '/aliases/:id',
    summary: 'Delete a model alias',
    description: 'Permanently delete a virtual model alias by numeric ID.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Numeric alias ID.', required: true, schema: { type: 'integer' } },
    ],
    responseSchema: dataEnvelope(ref('OkResponse')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },

  // ── API Keys ──────────────────────────────────────────────────────────────
  {
    id: 'list_api_keys',
    tag: 'API Keys',
    method: 'GET',
    path: '/keys',
    summary: 'List managed sub API keys',
    description: 'Return all non-revoked managed API keys with allowed models and USD quota usage (secret values omitted).',
    auth: true,
    responseSchema: dataEnvelope({ type: 'array', items: ref('ManagedApiKey') }),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_api_key',
    tag: 'API Keys',
    method: 'GET',
    path: '/keys/:id',
    summary: 'Get a managed API key detail',
    description: 'Return a single managed API key record including its full secret key value.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Managed API key ID.', required: true, schema: { type: 'string' } },
    ],
    responseSchema: dataEnvelope(ref('ManagedApiKeyDetail')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'create_api_key',
    tag: 'API Keys',
    method: 'POST',
    path: '/keys',
    summary: 'Create a managed API key',
    description: 'Issue a new sub-key for a specific app, device, or collaborator, optionally with a hard USD spending cap.',
    auth: true,
    successStatus: 201,
    requestBody: {
      description: 'New key label and optional USD cost quota.',
      required: true,
      schema: ref('ManagedApiKeyCreateInput'),
      example: { name: 'cherry-studio-mac', cost_quota: 10 },
    },
    responseSchema: dataEnvelope(ref('ManagedApiKeyCreateResult')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    id: 'rename_api_key',
    tag: 'API Keys',
    method: 'PATCH',
    path: '/keys/:id',
    summary: 'Rename a managed API key',
    description: 'Update the display name of a managed API key.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Managed API key ID.', required: true, schema: { type: 'string' } },
    ],
    requestBody: {
      description: 'New key label.',
      required: true,
      schema: ref('ManagedApiKeyRenameInput'),
      example: { name: 'cursor-work' },
    },
    responseSchema: dataEnvelope(ref('ManagedApiKey')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'delete_api_key',
    tag: 'API Keys',
    method: 'DELETE',
    path: '/keys/:id',
    summary: 'Delete a managed API key',
    description: 'Revoke and permanently delete a managed API key.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Managed API key ID.', required: true, schema: { type: 'string' } },
    ],
    responseSchema: dataEnvelope(ref('OkResponse')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  {
    id: 'set_api_key_allowed_models',
    tag: 'API Keys',
    method: 'PATCH',
    path: '/keys/:id/allowed-models',
    summary: 'Set API key model allowlist',
    description: 'Restrict a managed API key to specific models or virtual aliases. Pass an empty array to allow all models.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Managed API key ID.', required: true, schema: { type: 'string' } },
    ],
    requestBody: {
      description: 'Allowed model/alias identifiers.',
      required: true,
      schema: ref('ManagedApiKeyAllowedModelsInput'),
      example: { models: ['fast', 'gpt-4o-mini'] },
    },
    responseSchema: dataEnvelope(ref('ManagedApiKey')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'set_api_key_quota',
    tag: 'API Keys',
    method: 'PATCH',
    path: '/keys/:id/quota',
    summary: 'Set API key USD cost quota',
    description: 'Set a hard USD spending limit on a managed API key (returns HTTP 429 once reached). Pass null to remove the cap.',
    auth: true,
    pathParams: [
      { name: 'id', description: 'Managed API key ID.', required: true, schema: { type: 'string' } },
    ],
    requestBody: {
      description: 'USD budget limit or null.',
      required: true,
      schema: ref('ManagedApiKeyQuotaInput'),
      example: { cost_quota: 20 },
    },
    responseSchema: dataEnvelope(ref('ManagedApiKey')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },

  // ── Settings ──────────────────────────────────────────────────────────────
  {
    id: 'get_timeout_settings',
    tag: 'Settings',
    method: 'GET',
    path: '/settings/timeouts',
    summary: 'Get gateway timeout settings',
    description: 'Read current first-byte and streaming idle timeouts (in ms) along with defaults and limits.',
    auth: true,
    responseSchema: dataEnvelope(ref('GatewayTimeoutSettings')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'update_timeout_settings',
    tag: 'Settings',
    method: 'PATCH',
    path: '/settings/timeouts',
    summary: 'Update gateway timeout settings',
    description: 'Update one or more timeout thresholds in milliseconds.',
    auth: true,
    requestBody: {
      description: 'Partial timeout configuration in ms.',
      required: true,
      schema: ref('GatewayTimeoutSettingsInput'),
      example: {
        defaultFirstByteTimeoutMs: 60000,
        streamFirstByteTimeoutMs: 60000,
        imageFirstByteTimeoutMs: 120000,
        responseIdleTimeoutMs: 300000,
      },
    },
    responseSchema: dataEnvelope(ref('GatewayTimeoutSettings')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_failover_policy',
    tag: 'Settings',
    method: 'GET',
    path: '/settings/failover',
    summary: 'Get failover policy',
    description: 'Read the active retry and multi-tier failover policy along with defaults and limits.',
    auth: true,
    responseSchema: dataEnvelope(ref('GatewayFailoverPolicy')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'update_failover_policy',
    tag: 'Settings',
    method: 'PATCH',
    path: '/settings/failover',
    summary: 'Update failover policy',
    description: 'Update retry attempts, fallback mode, status triggers, or custom cross-model fallback chains.',
    auth: true,
    requestBody: {
      description: 'Failover policy fields to update.',
      required: true,
      schema: ref('GatewayFailoverPolicyInput'),
      example: {
        enabled: true,
        retryAttempts: 1,
        modelFallbackMode: 'same_model',
        maxFallbackAttempts: 2,
        retryOnTimeout: true,
        retryOnNetworkError: true,
        retryOnStatusCodes: [408, 429],
        retryOnStatusRanges: ['5xx'],
      },
    },
    responseSchema: dataEnvelope(ref('GatewayFailoverPolicy')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_storage_settings',
    tag: 'Settings',
    method: 'GET',
    path: '/settings/storage',
    summary: 'Get request detail storage settings and usage',
    description: 'Read the configured byte cap for stored request payloads/headers (default 10 GiB; 0 disables pruning) and live usage statistics.',
    auth: true,
    responseSchema: dataEnvelope(ref('RequestDetailStorageSettings')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'update_storage_settings',
    tag: 'Settings',
    method: 'PATCH',
    path: '/settings/storage',
    summary: 'Update request detail storage limit',
    description: 'Update the byte cap for stored request payloads/headers. Set to 0 for unlimited, or between 100 MiB and 1 TiB.',
    auth: true,
    requestBody: {
      description: 'Maximum retained request detail bytes.',
      required: true,
      schema: ref('RequestDetailStorageSettingsInput'),
      example: { maxDetailBytes: 10737418240 },
    },
    responseSchema: dataEnvelope(ref('RequestDetailStorageSettings')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'prune_request_details',
    tag: 'Settings',
    method: 'POST',
    path: '/settings/storage/prune',
    summary: 'Prune oldest request records and details down to configured limits',
    description: 'Delete excess request rows beyond maxRecords and clear payload/header columns from the oldest requests until stored detail bytes are within maxDetailBytes.',
    auth: true,
    responseSchema: dataEnvelope(ref('RequestDetailPruneResult')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  },
  {
    id: 'get_cors_settings',
    tag: 'Settings',
    method: 'GET',
    path: '/settings/cors',
    summary: 'Get gateway CORS settings',
    description: 'Return persisted CORS enablement and allowed origin policy (with env-var defaults).',
    auth: true,
    responseSchema: dataEnvelope(ref('GatewayCorsSettings')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'update_cors_settings',
    tag: 'Settings',
    method: 'PATCH',
    path: '/settings/cors',
    summary: 'Update gateway CORS settings',
    description: 'Enable or disable CORS and configure allowed origin ("*" or comma-separated http/https origins).',
    auth: true,
    requestBody: {
      description: 'CORS policy fields to update.',
      required: true,
      schema: ref('GatewayCorsSettingsInput'),
      example: { enabled: true, allowOrigin: '*' },
    },
    responseSchema: dataEnvelope(ref('GatewayCorsSettings')),
    mcpAnnotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },

  // ── Observability ─────────────────────────────────────────────────────────
  {
    id: 'list_requests',
    tag: 'Observability',
    method: 'GET',
    path: '/requests',
    summary: 'List request logs',
    description: 'Query paginated gateway request logs with filters for route, model, client, status, cache state, and time range.',
    auth: true,
    queryParams: [
      { name: 'limit', description: 'Maximum records to return (default 50).', schema: { type: 'integer', minimum: 1, default: 50 } },
      { name: 'offset', description: 'Pagination offset (default 0).', schema: { type: 'integer', minimum: 0, default: 0 } },
      ...REQUEST_FILTER_QUERY_PARAMS,
      { name: 'sort_by', description: 'Sort column.', schema: { type: 'string', enum: ['created_at', 'response_status', 'tokens'] } },
      { name: 'sort_order', description: 'Sort direction.', schema: { type: 'string', enum: ['asc', 'desc'] } },
    ],
    responseSchema: {
      type: 'object',
      properties: {
        data: { type: 'array', items: ref('RequestSummary') },
        total: { type: 'integer' },
        limit: { type: 'integer' },
        offset: { type: 'integer' },
      },
      required: ['data', 'total', 'limit', 'offset'],
    },
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_request',
    tag: 'Observability',
    method: 'GET',
    path: '/requests/:requestId',
    summary: 'Get request audit detail',
    description: 'Inspect a single request including original/forwarded payloads, headers, response, timing, usage, and cost breakdown.',
    auth: true,
    pathParams: [
      { name: 'requestId', description: '8-char request ID from logs.', required: true, schema: { type: 'string' } },
    ],
    queryParams: [
      {
        name: 'maxPayloadChars',
        description: 'Optional positive integer to truncate large original/forwarded/response payloads cleanly.',
        schema: { type: 'integer', minimum: 1 },
      },
      {
        name: 'cost_mode',
        description: 'Cost calculation perspective: configured, list, or actual.',
        schema: { type: 'string', enum: ['configured', 'list', 'actual'] },
      },
    ],
    responseSchema: dataEnvelope(ref('RequestDetail')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_stats',
    tag: 'Observability',
    method: 'GET',
    path: '/stats',
    summary: 'Get aggregated usage stats',
    description: 'Return overview KPIs, token/cost breakdown, cache metrics, and time-series data matching the given filters.',
    auth: true,
    queryParams: REQUEST_FILTER_QUERY_PARAMS,
    responseSchema: dataEnvelope(ref('UsageStats')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    id: 'get_filters',
    tag: 'Observability',
    method: 'GET',
    path: '/filters',
    summary: 'List available log/stats filter values',
    description: 'Return distinct routes, models, and client labels observed in request logs.',
    auth: true,
    responseSchema: dataEnvelope(ref('FilterOptions')),
    mcpAnnotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
] as const satisfies readonly ManagementOperationDef[];

export type ManagementOperation = (typeof MANAGEMENT_OPERATIONS)[number];
export type ManagementOperationId = ManagementOperation['id'];

export const MANAGEMENT_OPERATION_MAP: Record<ManagementOperationId, ManagementOperation> = Object.fromEntries(
  MANAGEMENT_OPERATIONS.map((op) => [op.id, op]),
) as Record<ManagementOperationId, ManagementOperation>;

/** Convert `/providers/:channelName` to `/api/v1/providers/{channelName}`. */
export function toOpenApiPath(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `/api/v1${normalized.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`;
}

/** Replace `:param` placeholders in a route path with URL-encoded values. */
export function interpolatePath(path: string, params: Record<string, unknown> = {}): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, (_match, key: string) => {
    const value = params[key];
    if (value === undefined || value === null || String(value) === '') {
      throw new Error(`Missing required path parameter "${key}" for path "${path}"`);
    }
    return encodeURIComponent(String(value));
  });
}

/** Inline `#/components/schemas/*` references recursively with cycle protection. */
export function dereferenceSchema(
  schema: JsonSchema,
  components: Record<string, JsonSchema> = MANAGEMENT_COMPONENT_SCHEMAS,
  seen: Set<string> = new Set(),
): JsonSchema {
  if (schema.$ref) {
    const match = schema.$ref.match(/^#\/components\/schemas\/(.+)$/);
    const name = match?.[1];
    if (name && components[name] && !seen.has(name)) {
      const nextSeen = new Set(seen);
      nextSeen.add(name);
      const resolved = dereferenceSchema(components[name], components, nextSeen);
      const extras: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(schema)) {
        if (k !== '$ref') extras[k] = v;
      }
      return { ...resolved, ...extras };
    }
    return { type: 'object' };
  }

  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'properties' && value && typeof value === 'object') {
      const nextProps: Record<string, JsonSchema> = {};
      for (const [propKey, propSchema] of Object.entries(value as Record<string, JsonSchema>)) {
        nextProps[propKey] = dereferenceSchema(propSchema, components, seen);
      }
      out.properties = nextProps;
    } else if (key === 'items' && value && typeof value === 'object') {
      out.items = dereferenceSchema(value as JsonSchema, components, seen);
    } else if ((key === 'oneOf' || key === 'anyOf' || key === 'allOf') && Array.isArray(value)) {
      out[key] = value.map((item) => dereferenceSchema(item as JsonSchema, components, seen));
    } else if (key === 'additionalProperties' && value && typeof value === 'object') {
      out.additionalProperties = dereferenceSchema(value as JsonSchema, components, seen);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export interface DiscoveryContext {
  origin?: string;
  version?: string;
}

function normalizeOrigin(origin?: string): string {
  const trimmed = (origin ?? '').trim().replace(/\/+$/, '');
  return trimmed || 'http://localhost:3300';
}

export function buildOpenApiDocument(ctx: DiscoveryContext = {}): Record<string, unknown> {
  const origin = normalizeOrigin(ctx.origin);
  const version = ctx.version || '0.0.0';
  const paths: Record<string, Record<string, unknown>> = {};

  for (const op of MANAGEMENT_OPERATIONS) {
    const openApiPath = toOpenApiPath(op.path);
    const methodKey = op.method.toLowerCase();
    const def = op as ManagementOperationDef;

    const parameters: Array<Record<string, unknown>> = [];
    for (const p of def.pathParams ?? []) {
      parameters.push({
        name: p.name,
        in: 'path',
        required: true,
        description: p.description,
        schema: p.schema,
        ...(p.example !== undefined ? { example: p.example } : {}),
      });
    }
    for (const q of def.queryParams ?? []) {
      parameters.push({
        name: q.name,
        in: 'query',
        required: q.required === true,
        description: q.description,
        schema: q.schema,
        ...(q.example !== undefined ? { example: q.example } : {}),
      });
    }

    const status = String(def.successStatus ?? 200);
    const responses: Record<string, unknown> = {
      [status]: {
        description: def.responseDescription ?? (status === '201' ? 'Created' : 'OK'),
        content: {
          'application/json': {
            schema: def.responseSchema,
          },
        },
      },
    };
    if (op.auth) {
      responses['401'] = {
        description: 'Unauthorized (missing or invalid GATEWAY_API_KEY)',
        content: { 'application/json': { schema: ref('ErrorResponse') } },
      };
    }
    responses['400'] = {
      description: 'Bad Request',
      content: { 'application/json': { schema: ref('ErrorResponse') } },
    };

    const operationObject: Record<string, unknown> = {
      operationId: op.id,
      tags: [op.tag],
      summary: op.summary,
      description: op.description,
      security: op.auth ? [{ BearerAuth: [] }] : [],
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(def.requestBody
        ? {
            requestBody: {
              description: def.requestBody.description,
              required: def.requestBody.required === true,
              content: {
                'application/json': {
                  schema: def.requestBody.schema,
                  ...(def.requestBody.example !== undefined ? { example: def.requestBody.example } : {}),
                },
              },
            },
          }
        : {}),
      responses,
      'x-mcp-annotations': op.mcpAnnotations,
    };

    if (!paths[openApiPath]) paths[openApiPath] = {};
    paths[openApiPath]![methodKey] = operationObject;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'LLM Relay Service (LRS) Management API',
      version,
      description:
        'Single-source-of-truth management API for LRS. Powers HTTP /api/v1/*, Remote MCP (/mcp), CLI (@gojam26/lrs-cli), OpenAPI discovery (/openapi.json), llms.txt, and the Web Console.',
    },
    servers: [
      {
        url: origin,
        description: 'Current LRS instance',
      },
    ],
    tags: MANAGEMENT_TAGS.map((t) => ({ name: t.name, description: t.description })),
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Use GATEWAY_API_KEY as the Bearer token for all management operations.',
        },
      },
      schemas: MANAGEMENT_COMPONENT_SCHEMAS,
    },
    paths,
    'x-lrs-discovery': {
      openapiUrl: `${origin}/openapi.json`,
      apiOpenapiUrl: `${origin}/api/v1/openapi.json`,
      llmsTxtUrl: `${origin}/llms.txt`,
      mcpUrl: `${origin}/mcp`,
      mcpTransport: 'streamable-http',
      cliPackage: '@gojam26/lrs-cli',
      cliCommand: 'lrs',
      gatewayForwarding: {
        autoRoute: `${origin}/v1/*`,
        openaiForced: `${origin}/openai/*`,
        anthropicForced: `${origin}/anthropic/*`,
        explicitChannel: `${origin}/providers/{channelName}/*`,
      },
      note: 'All management operations are derived from src/management-schema.ts. Managed sub-keys only access gateway forwarding routes; management routes require GATEWAY_API_KEY.',
    },
  };
}

export function buildLlmsTxt(ctx: DiscoveryContext = {}): string {
  const origin = normalizeOrigin(ctx.origin);
  const version = ctx.version || '0.0.0';

  const lines: string[] = [
    `# LLM Relay Service (LRS) v${version}`,
    '',
    '> Personal multi-API AI gateway, failover router, cost tracker, and agent-native management hub.',
    '',
    'This guide is generated automatically from `src/management-schema.ts` (the single source of truth).',
    'AI agents can discover and manage this instance directly via OpenAPI, Remote MCP, or `@gojam26/lrs-cli` — no browser automation needed.',
    '',
    '## Quick Discovery URLs',
    '',
    `- OpenAPI 3.1 Spec (public): ${origin}/openapi.json`,
    `- OpenAPI 3.1 Spec (alias, public): ${origin}/api/v1/openapi.json`,
    `- llms.txt Guide (public): ${origin}/llms.txt`,
    `- Remote MCP (Streamable HTTP, auth required): ${origin}/mcp`,
    `- Management API base: ${origin}/api/v1`,
    `- CLI package (npm): \`npm install -g @gojam26/lrs-cli\` (command: \`lrs\`)`,
    '',
    '## Authentication',
    '',
    '- Management API (`/api/v1/*`): `Authorization: Bearer <GATEWAY_API_KEY>` (except `GET /api/v1/health`).',
    '- Remote MCP (`/mcp`): `Authorization: Bearer <GATEWAY_API_KEY>` or `x-api-key: <GATEWAY_API_KEY>`.',
    '- Gateway Forwarding (`/v1/*`, `/openai/*`, `/anthropic/*`, `/providers/:channel/*`): accepts `GATEWAY_API_KEY` or any managed sub-key (`ak-...`) via `Authorization: Bearer` or `x-api-key`.',
    '- Safety rule: never print or commit `GATEWAY_API_KEY` or upstream provider secrets. On MCP, `get_provider` redacts `auth.value` unless `includeAuth: "true"` is explicitly passed.',
    '',
    '## Gateway Forwarding Routes (LLM Traffic)',
    '',
    `- Auto-route by model name: \`${origin}/v1/*\` (e.g. \`/v1/chat/completions\`, \`/v1/responses\`, \`/v1/messages\`, \`/v1/models\`)`,
    `- Force OpenAI protocol: \`${origin}/openai/*\``,
    `- Force Anthropic protocol: \`${origin}/anthropic/*\``,
    `- Explicit channel routing: \`${origin}/providers/{channelName}/*\``,
    '',
    '## Remote MCP Setup',
    '',
    '```json',
    JSON.stringify(
      {
        mcpServers: {
          lrs: {
            url: `${origin}/mcp`,
            headers: {
              Authorization: 'Bearer <GATEWAY_API_KEY>',
            },
          },
        },
      },
      null,
      2,
    ),
    '```',
    '',
    '## CLI Quickstart',
    '',
    '```bash',
    `npm install -g @gojam26/lrs-cli`,
    `lrs auth login --url ${origin} --token <GATEWAY_API_KEY>`,
    `lrs status`,
    `lrs providers list`,
    `lrs aliases list`,
    `lrs stats --range 24h`,
    '```',
    '',
    '## Management API Operations',
    '',
  ];

  for (const tag of MANAGEMENT_TAGS) {
    const ops = MANAGEMENT_OPERATIONS.filter((op) => op.tag === tag.name);
    if (ops.length === 0) continue;
    lines.push(`### ${tag.name}`);
    lines.push('');
    lines.push(tag.description);
    lines.push('');
    for (const op of ops) {
      const authNote = op.auth ? '' : ' (no auth)';
      lines.push(`- \`${op.method} /api/v1${op.path}\` — **${op.id}**: ${op.summary}${authNote}`);
    }
    lines.push('');
  }

  lines.push('## Operating Tips for AI Agents');
  lines.push('');
  lines.push('- Always call `get_system_info` or `list_providers` before mutating state.');
  lines.push('- Prefer `toggle_provider` (`enabled: false`) or `toggle_alias` over deleting resources unless explicitly asked to delete.');
  lines.push('- After adding/updating a provider, call `test_provider` to verify connectivity.');
  lines.push('- When inspecting logs with `get_request`, pass `maxPayloadChars` (e.g. 4000) to avoid huge prompts.');
  lines.push('');

  return lines.join('\n');
}

export interface McpToolDefinition {
  name: ManagementOperationId;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, JsonSchema>;
    required?: string[];
    additionalProperties?: boolean;
  };
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
  };
}

export function buildMcpToolDefinitions(): McpToolDefinition[] {
  return MANAGEMENT_OPERATIONS.map((op) => {
    const def = op as ManagementOperationDef;
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];

    for (const p of def.pathParams ?? []) {
      const schema = dereferenceSchema(p.schema);
      properties[p.name] = {
        ...schema,
        description: schema.description ? `${p.description} (${schema.description})` : p.description,
      };
      if (!required.includes(p.name)) required.push(p.name);
    }

    for (const q of def.queryParams ?? []) {
      const schema = dereferenceSchema(q.schema);
      properties[q.name] = {
        ...schema,
        description: q.description,
      };
      if (q.required && !required.includes(q.name)) required.push(q.name);
    }

    if (def.requestBody) {
      const bodySchema = dereferenceSchema(def.requestBody.schema);
      if (bodySchema.properties) {
        for (const [key, propSchema] of Object.entries(bodySchema.properties)) {
          properties[key] = propSchema;
        }
      }
      if (def.requestBody.required && Array.isArray(bodySchema.required)) {
        for (const key of bodySchema.required) {
          if (!required.includes(key)) required.push(key);
        }
      }
    }

    return {
      name: op.id,
      description: `${op.summary}. ${op.description} (${op.method} /api/v1${op.path})`,
      inputSchema: {
        type: 'object',
        properties,
        ...(required.length > 0 ? { required } : {}),
        additionalProperties: false,
      },
      annotations: { ...op.mcpAnnotations },
    };
  });
}

export interface SplitFlatArgsResult {
  ok: true;
  params: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
}

export interface SplitFlatArgsError {
  ok: false;
  error: string;
}

export function splitFlatArgsForOperation(
  op: ManagementOperation,
  flatArgs: Record<string, unknown> = {},
): SplitFlatArgsResult | SplitFlatArgsError {
  const def = op as ManagementOperationDef;
  const pathParamNames = new Set((def.pathParams ?? []).map((p) => p.name));
  const queryParamNames = new Set((def.queryParams ?? []).map((q) => q.name));

  const params: Record<string, string> = {};
  const query: Record<string, string> = {};
  const body: Record<string, unknown> = {};

  for (const p of def.pathParams ?? []) {
    const val = flatArgs[p.name];
    if (val === undefined || val === null || String(val).trim() === '') {
      return { ok: false, error: `Missing required path parameter "${p.name}"` };
    }
    params[p.name] = String(val);
  }

  for (const [key, val] of Object.entries(flatArgs)) {
    if (val === undefined) continue;
    if (pathParamNames.has(key)) continue;
    if (queryParamNames.has(key)) {
      if (val !== null) query[key] = String(val);
      continue;
    }
    body[key] = val;
  }

  return { ok: true, params, query, body };
}
