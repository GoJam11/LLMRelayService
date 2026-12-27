import { describe, expect, it } from 'bun:test';
import { BUILTIN_PROVIDERS } from '../src/builtin-providers';
import { matchPreset, PRESET_CHANNELS } from '../console/ai-proxy-dashboard/src/features/dashboard/components/providers-page';

describe('preset channels', () => {
  it('includes Vercel AI Gateway and CommandCode in PRESET_CHANNELS without duplicate ids', () => {
    const ids = PRESET_CHANNELS.map((preset) => preset.id);
    expect(ids).toContain('vercel');
    expect(ids).toContain('commandcode');

    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('stays in sync with backend BUILTIN_PROVIDERS registry', () => {
    expect(PRESET_CHANNELS.map((p) => p.id)).toEqual(BUILTIN_PROVIDERS.map((p) => p.id));
    for (const backend of BUILTIN_PROVIDERS) {
      const frontend = PRESET_CHANNELS.find((p) => p.id === backend.id);
      expect(frontend).toBeDefined();
      expect(frontend?.type).toBe(backend.type);
      expect(frontend?.baseUrl).toBe(backend.baseUrl);
      expect(frontend?.suggestedName).toBe(backend.suggestedName);
      expect(frontend?.capabilities?.quota).toBe(backend.capabilities.quota);
      expect(frontend?.matchBaseUrls ?? []).toEqual([...(backend.matchBaseUrls ?? [])]);
    }
  });

  it('matches Vercel AI Gateway preset with quota capability', () => {
    const matched = matchPreset('openai', 'https://ai-gateway.vercel.sh/v1/');
    expect(matched).not.toBeNull();
    expect(matched?.id).toBe('vercel');
    expect(matched?.label).toBe('Vercel AI Gateway');
    expect(matched?.type).toBe('openai');
    expect(matched?.baseUrl).toBe('https://ai-gateway.vercel.sh/v1');
    expect(matched?.capabilities?.quota).toBe(true);
  });

  it('matches CommandCode preset by type and baseUrl', () => {
    const matched = matchPreset('openai', 'https://api.commandcode.ai/provider/v1');
    expect(matched).not.toBeNull();
    expect(matched?.id).toBe('commandcode');
    expect(matched?.label).toBe('CommandCode');
    expect(matched?.suggestedName).toBe('commandcode');
    expect(matched?.type).toBe('openai');
    expect(matched?.baseUrl).toBe('https://api.commandcode.ai/provider/v1');
  });

  it('matches CommandCode preset with trailing slash and case-insensitivity', () => {
    const matched = matchPreset('openai', 'HTTPS://API.COMMANDCODE.AI/PROVIDER/V1/');
    expect(matched).not.toBeNull();
    expect(matched?.id).toBe('commandcode');
  });

  it('matches OpenAI preset with or without /v1 suffix', () => {
    expect(matchPreset('openai', 'https://api.openai.com/v1')?.id).toBe('openai');
    expect(matchPreset('openai', 'https://api.openai.com')?.id).toBe('openai');
  });

  it('matches DeepSeek OpenAI and Anthropic presets with quota capability', () => {
    const dsOpenAi = matchPreset('openai', 'https://api.deepseek.com/v1');
    expect(dsOpenAi?.id).toBe('deepseek-openai');
    expect(dsOpenAi?.capabilities?.quota).toBe(true);
    expect(matchPreset('openai', 'https://api.deepseek.com')?.id).toBe('deepseek-openai');

    const dsAnthropic = matchPreset('anthropic', 'https://api.deepseek.com/anthropic');
    expect(dsAnthropic?.id).toBe('deepseek-anthropic');
    expect(dsAnthropic?.capabilities?.quota).toBe(true);
  });
});
