import { describe, expect, it } from 'bun:test';
import {
  prepareRequestDetailPreview,
  stripInlineBase64,
} from '../src/request-detail-preview';

describe('request detail preview sanitizer', () => {
  it('strips OpenAI data URI base64 images while preserving valid JSON', () => {
    const fakeB64 = 'A'.repeat(4000);
    const raw = JSON.stringify({
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this image' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${fakeB64}` } },
          ],
        },
      ],
    });

    const result = prepareRequestDetailPreview({
      record: {
        request_id: 'req-img-openai',
        original_payload: raw,
        forwarded_payload: raw,
        response_payload: '{"ok":true}',
      },
    });

    expect(result.preview_meta.is_preview).toBe(true);
    expect(result.preview_meta.any_payload_omitted).toBe(true);
    expect(result.preview_meta.omitted_base64_count).toBe(2);
    expect(result.preview_meta.omitted_base64_bytes).toBe(8000);
    expect(result.record.original_payload.length).toBeLessThan(300);

    const parsed = JSON.parse(result.record.original_payload);
    expect(parsed.messages[0].content[1].image_url.url).toMatch(/^data:image\/png;base64,\[omitted /);
  });

  it('strips Anthropic inline base64 source.data while preserving valid JSON', () => {
    const fakeB64 = 'B'.repeat(5000);
    const raw = JSON.stringify({
      model: 'claude-sonnet-5-5',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/jpeg', data: fakeB64 },
            },
          ],
        },
      ],
    });

    const stripped = stripInlineBase64(raw);
    expect(stripped.omittedCount).toBe(1);
    expect(stripped.omittedBytes).toBe(5000);
    const parsed = JSON.parse(stripped.text);
    expect(parsed.messages[0].content[0].source.data).toMatch(/^\[base64 omitted /);
  });

  it('truncates oversized plain-text payloads at maxPayloadChars', () => {
    const bigText = 'x'.repeat(2000);
    const result = prepareRequestDetailPreview(
      {
        record: {
          request_id: 'req-big-text',
          original_payload: bigText,
          forwarded_payload: null,
          response_payload: '{"ok":true}',
        },
      },
      { maxPayloadChars: 500 },
    );

    expect(result.preview_meta.any_payload_omitted).toBe(true);
    expect(result.record.original_payload_truncated).toBe(true);
    expect(result.record.original_payload).toBe(`${'x'.repeat(500)}... [truncated]`);
  });

  it('returns payloads untouched when full is true', () => {
    const fakeB64 = 'C'.repeat(4000);
    const raw = JSON.stringify({ image: `data:image/png;base64,${fakeB64}` });
    const result = prepareRequestDetailPreview(
      {
        record: {
          request_id: 'req-full',
          original_payload: raw,
          forwarded_payload: null,
          response_payload: null,
        },
      },
      { full: true },
    );

    expect(result.preview_meta.is_preview).toBe(false);
    expect(result.preview_meta.any_payload_omitted).toBe(false);
    expect(result.record.original_payload).toBe(raw);
  });
});
