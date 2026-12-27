import { afterEach, describe, expect, it } from 'bun:test';
import { applyRouteParameterLayers } from '../src/request-params';
import {
  createProvider,
  deleteProvider,
  getUnifiedChannelModels,
  resetProviderConfigCache,
  resolveRoutesByModel,
  refreshRoutingConfigCache,
} from '../src/config';
import { createModelAlias, deleteModelAlias } from '../src/console-model-alias-store';
import { listChannelModelsWithMetadata, setChannelModelMetadata } from '../src/provider-admin';

const CH_NAME = 'test-unified-model-ch';
const CREATED_ALIAS_IDS: number[] = [];

afterEach(async () => {
  for (const id of CREATED_ALIAS_IDS.splice(0, CREATED_ALIAS_IDS.length)) {
    try {
      await deleteModelAlias(id);
    } catch {
      // ignore
    }
  }
  try {
    await deleteProvider(CH_NAME);
  } catch {
    // ignore
  }
  resetProviderConfigCache();
});

describe('applyRouteParameterLayers', () => {
  it('merges channel -> model -> target layers while respecting client values and protected keys', () => {
    const raw = JSON.stringify({
      model: 'client-model',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
    });

    const out = applyRouteParameterLayers(raw, {
      channelParams: { temperature: 0.9, top_p: 0.9, model: 'bad-override' },
      modelParams: { reasoning_effort: 'medium', top_p: 0.8, stream: true },
      modelParamMode: 'default',
      targetParams: { reasoning_effort: 'high', max_tokens: 4096 },
      targetParamMode: 'override',
    });

    const parsed = JSON.parse(out);
    // Protected keys are never touched
    expect(parsed.model).toBe('client-model');
    expect(parsed.stream).toBeUndefined();
    // Client temperature preserved (channel/model are default-only)
    expect(parsed.temperature).toBe(0.2);
    // Model default beats channel default when client omitted
    expect(parsed.top_p).toBe(0.8);
    // Target override beats model default
    expect(parsed.reasoning_effort).toBe('high');
    expect(parsed.max_tokens).toBe(4096);
  });

  it('allows model override mode to overwrite client params', () => {
    const raw = JSON.stringify({
      model: 'gpt-x',
      messages: [{ role: 'user', content: 'hi' }],
      reasoning_effort: 'low',
    });
    const out = applyRouteParameterLayers(raw, {
      modelParams: { reasoning_effort: 'high' },
      modelParamMode: 'override',
    });
    expect(JSON.parse(out).reasoning_effort).toBe('high');
  });
});

describe('unified channel/model entity and route target params', () => {
  it('deduplicates multi-protocol models into one entity and persists protocols/defaultParams/paramMode', async () => {
    const created = await createProvider({
      channelName: CH_NAME,
      builtinProvider: null,
      endpoints: [
        { type: 'openai', targetBaseUrl: 'http://127.0.0.1:9100/v1', authHeader: 'authorization' },
        { type: 'anthropic', targetBaseUrl: 'http://127.0.0.1:9101', authHeader: 'x-api-key' },
      ],
      models: [{ model: 'dual-model' }],
      auth: { header: 'authorization', value: 'sk-test-unified' },
    });

    const before = getUnifiedChannelModels().filter((m) => m.channelName === CH_NAME);
    expect(before.length).toBe(1);
    expect(before[0]?.protocols).toEqual(['openai', 'anthropic']);
    expect(before[0]?.channelProtocols).toEqual(['openai', 'anthropic']);

    const { updateProviderModelConfig } = await import('../src/config');
    await updateProviderModelConfig(CH_NAME, 'dual-model', {
      protocols: ['anthropic'],
      defaultParams: { reasoning_effort: 'high' },
      paramMode: 'override',
    });

    const item = getUnifiedChannelModels().find((m) => m.channelName === CH_NAME && m.id === 'dual-model');
    expect(item).toBeDefined();
    expect(item?.protocols).toEqual(['anthropic']);
    expect(item?.defaultParams).toEqual({ reasoning_effort: 'high' });
    expect(item?.paramMode).toBe('override');

    // Verify route picks up model defaultParams/paramMode and blocks openai protocol
    expect(resolveRoutesByModel('/v1/chat/completions', '', 'dual-model').filter((r) => r.channelName === CH_NAME).length).toBe(0);
    const anthropicRoutes = resolveRoutesByModel('/v1/messages', '', 'dual-model').filter((r) => r.channelName === CH_NAME);
    expect(anthropicRoutes.length).toBe(1);
    expect(anthropicRoutes[0]?.modelParams).toEqual({ reasoning_effort: 'high' });
    expect(anthropicRoutes[0]?.modelParamMode).toBe('override');

    // Verify custom route target params propagate cleanly into RouteResult
    const alias = await createModelAlias({
      alias: 'dual-model-deep',
      targets: [
        {
          provider: created.providerUuid,
          model: 'dual-model',
          params: { thinking: { type: 'enabled', budget_tokens: 4096 } },
          paramMode: 'override',
        },
      ],
    });
    CREATED_ALIAS_IDS.push(alias.id);
    await refreshRoutingConfigCache();

    const aliasRoutes = resolveRoutesByModel('/v1/messages', '', 'dual-model-deep');
    expect(aliasRoutes.length).toBe(1);
    expect(aliasRoutes[0]?.targetParams).toEqual({ thinking: { type: 'enabled', budget_tokens: 4096 } });
    expect(aliasRoutes[0]?.targetParamMode).toBe('override');
  });
});
