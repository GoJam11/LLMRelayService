import { describe, expect, it } from 'bun:test';
import { BUILTIN_PROVIDERS } from '../src/builtin-providers';
import { matchPreset, PRESET_CHANNELS } from '../console/ai-proxy-dashboard/src/features/dashboard/components/providers-page';

describe('preset channels', () => {
  it('includes unified Vercel, CommandCode, DeepSeek, Volcengine, and CLIProxyAPI presets without duplicate ids', () => {
    const ids = PRESET_CHANNELS.map((preset) => preset.id);
    expect(ids).toContain('vercel');
    expect(ids).toContain('commandcode');
    expect(ids).toContain('deepseek');
    expect(ids).toContain('volcengine-ark');
    expect(ids).toContain('cliproxyapi');

    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('stays in sync with backend BUILTIN_PROVIDERS registry including all endpoints', () => {
    expect(PRESET_CHANNELS.map((p) => p.id)).toEqual(BUILTIN_PROVIDERS.map((p) => p.id));
    for (const backend of BUILTIN_PROVIDERS) {
      const frontend = PRESET_CHANNELS.find((p) => p.id === backend.id);
      expect(frontend).toBeDefined();
      expect(frontend?.type).toBe(backend.type);
      expect(frontend?.baseUrl).toBe(backend.baseUrl);
      expect(frontend?.suggestedName).toBe(backend.suggestedName);
      expect(frontend?.capabilities?.quota).toBe(backend.capabilities.quota);
      expect(frontend?.capabilities?.claudeCodeCompat ?? false).toBe(backend.capabilities.claudeCodeCompat ?? false);
      expect(frontend?.capabilities?.upstreamCostReporting ?? false).toBe(backend.capabilities.upstreamCostReporting ?? false);
      expect(frontend?.matchBaseUrls ?? []).toEqual([...(backend.matchBaseUrls ?? [])]);
      expect(frontend?.endpoints.map((ep) => ({
        type: ep.type,
        baseUrl: ep.baseUrl,
        defaultAuthHeader: ep.defaultAuthHeader,
        matchBaseUrls: ep.matchBaseUrls ?? [],
      }))).toEqual(backend.endpoints.map((ep) => ({
        type: ep.type,
        baseUrl: ep.baseUrl,
        defaultAuthHeader: ep.defaultAuthHeader,
        matchBaseUrls: [...(ep.matchBaseUrls ?? [])],
      })));
    }
  });

  it('matches Vercel AI Gateway preset for both OpenAI and Anthropic endpoints with quota and upstream cost reporting capabilities', () => {
    const openaiMatch = matchPreset('openai', 'https://ai-gateway.vercel.sh/v1/');
    expect(openaiMatch?.id).toBe('vercel');
    expect(openaiMatch?.capabilities?.quota).toBe(true);
    expect(openaiMatch?.capabilities?.upstreamCostReporting).toBe(true);

    const anthropicMatch = matchPreset('anthropic', 'https://ai-gateway.vercel.sh');
    expect(anthropicMatch?.id).toBe('vercel');
    expect(anthropicMatch?.capabilities?.quota).toBe(true);
  });

  it('matches CommandCode preset for both OpenAI and Anthropic endpoints with quota capability', () => {
    const openaiMatch = matchPreset('openai', 'https://api.commandcode.ai/provider/v1');
    expect(openaiMatch?.id).toBe('commandcode');
    expect(openaiMatch?.label).toBe('CommandCode');
    expect(openaiMatch?.capabilities?.quota).toBe(true);

    const upperMatch = matchPreset('openai', 'HTTPS://API.COMMANDCODE.AI/PROVIDER/V1/');
    expect(upperMatch?.id).toBe('commandcode');

    const anthropicMatch = matchPreset('anthropic', 'https://api.commandcode.ai/provider');
    expect(anthropicMatch?.id).toBe('commandcode');
    expect(anthropicMatch?.capabilities?.quota).toBe(true);
  });

  it('matches OpenAI preset with or without /v1 suffix', () => {
    expect(matchPreset('openai', 'https://api.openai.com/v1')?.id).toBe('openai');
    expect(matchPreset('openai', 'https://api.openai.com')?.id).toBe('openai');
  });

  it('matches unified DeepSeek preset for both OpenAI and Anthropic endpoints with quota capability', () => {
    const dsOpenAi = matchPreset('openai', 'https://api.deepseek.com/v1');
    expect(dsOpenAi?.id).toBe('deepseek');
    expect(dsOpenAi?.capabilities?.quota).toBe(true);
    expect(matchPreset('openai', 'https://api.deepseek.com')?.id).toBe('deepseek');

    const dsAnthropic = matchPreset('anthropic', 'https://api.deepseek.com/anthropic');
    expect(dsAnthropic?.id).toBe('deepseek');
    expect(dsAnthropic?.capabilities?.quota).toBe(true);
  });

  it('exposes CLIProxyAPI (CPA) with claudeCodeCompat and never auto-matches arbitrary URLs', () => {
    const cpa = PRESET_CHANNELS.find((preset) => preset.id === 'cliproxyapi');
    expect(cpa).toBeDefined();
    expect(cpa?.baseUrl).toBe('');
    expect(cpa?.capabilities?.quota).toBe(false);
    expect(cpa?.capabilities?.claudeCodeCompat).toBe(true);
    expect(matchPreset('openai', 'https://cliproxyapi.example.com/v1')).toBeNull();
    expect(matchPreset('anthropic', 'https://cliproxyapi.example.com')).toBeNull();
    expect(matchPreset('openai', '')).toBeNull();
  });
});
