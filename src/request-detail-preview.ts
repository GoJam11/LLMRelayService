/**
 * Lightweight preview sanitizer for Console request-detail inspection.
 *
 * Keeps JSON payloads parseable while stripping oversized inline base64 blobs
 * (data URIs and Anthropic image/document `source.data` strings) and capping
 * residual payload lengths so large multimodal conversations load quickly.
 */

export const DEFAULT_CONSOLE_DETAIL_MAX_PAYLOAD_CHARS = 120_000;

export interface RequestDetailPreviewMeta {
  is_preview: boolean;
  omitted_base64_count: number;
  omitted_base64_bytes: number;
  original_payload_bytes: number;
  forwarded_payload_bytes: number;
  response_payload_bytes: number;
  any_payload_omitted: boolean;
}

const DATA_URI_BASE64_RE =
  /data:((?:image|audio|video|application)\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]{512,})/g;

// Matches Anthropic-style `"data": "<large base64>"` while keeping JSON valid.
const JSON_DATA_BASE64_RE =
  /("data"\s*:\s*")([A-Za-z0-9+/=]{2048,})(")/g;

const utf8ByteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

function formatOmittedSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

export function stripInlineBase64(text: string): {
  text: string;
  omittedCount: number;
  omittedBytes: number;
} {
  let omittedCount = 0;
  let omittedBytes = 0;

  let next = text.replace(DATA_URI_BASE64_RE, (_match, mime: string, b64: string) => {
    const bytes = b64.length;
    omittedCount += 1;
    omittedBytes += bytes;
    return `data:${mime};base64,[omitted ${formatOmittedSize(bytes)}]`;
  });

  next = next.replace(JSON_DATA_BASE64_RE, (_match, prefix: string, b64: string, suffix: string) => {
    const bytes = b64.length;
    omittedCount += 1;
    omittedBytes += bytes;
    return `${prefix}[base64 omitted ${formatOmittedSize(bytes)}]${suffix}`;
  });

  return { text: next, omittedCount, omittedBytes };
}

export function prepareRequestDetailPreview<T extends { record: any }>(
  detail: T,
  options?: { full?: boolean; maxPayloadChars?: number },
): T & { preview_meta: RequestDetailPreviewMeta } {
  const record = detail.record ?? {};
  const originalRaw = typeof record.original_payload === 'string' ? record.original_payload : '';
  const forwardedRaw = typeof record.forwarded_payload === 'string' ? record.forwarded_payload : '';
  const responseRaw = typeof record.response_payload === 'string' ? record.response_payload : '';

  const originalBytes = originalRaw ? utf8ByteLength(originalRaw) : 0;
  const forwardedBytes = forwardedRaw ? utf8ByteLength(forwardedRaw) : 0;
  const responseBytes = responseRaw ? utf8ByteLength(responseRaw) : 0;

  if (options?.full === true) {
    return {
      ...detail,
      preview_meta: {
        is_preview: false,
        omitted_base64_count: 0,
        omitted_base64_bytes: 0,
        original_payload_bytes: originalBytes,
        forwarded_payload_bytes: forwardedBytes,
        response_payload_bytes: responseBytes,
        any_payload_omitted: false,
      },
    };
  }

  const maxChars =
    options?.maxPayloadChars && options.maxPayloadChars > 0
      ? options.maxPayloadChars
      : DEFAULT_CONSOLE_DETAIL_MAX_PAYLOAD_CHARS;

  let omittedBase64Count = 0;
  let omittedBase64Bytes = 0;
  let anyPayloadOmitted = false;

  const nextRecord = { ...record };

  const fields: Array<{ payloadKey: 'original_payload' | 'forwarded_payload' | 'response_payload'; truncatedKey: string }> = [
    { payloadKey: 'original_payload', truncatedKey: 'original_payload_truncated' },
    { payloadKey: 'forwarded_payload', truncatedKey: 'forwarded_payload_truncated' },
    { payloadKey: 'response_payload', truncatedKey: 'response_payload_truncated' },
  ];

  for (const { payloadKey, truncatedKey } of fields) {
    const raw = nextRecord[payloadKey];
    if (typeof raw !== 'string' || raw.length === 0) continue;

    const stripped = stripInlineBase64(raw);
    let processed = stripped.text;
    if (stripped.omittedCount > 0) {
      omittedBase64Count += stripped.omittedCount;
      omittedBase64Bytes += stripped.omittedBytes;
      anyPayloadOmitted = true;
    }

    if (processed.length > maxChars) {
      processed = `${processed.slice(0, maxChars)}... [truncated]`;
      nextRecord[truncatedKey] = true;
      anyPayloadOmitted = true;
    }

    nextRecord[payloadKey] = processed;
  }

  return {
    ...detail,
    record: nextRecord,
    preview_meta: {
      is_preview: anyPayloadOmitted,
      omitted_base64_count: omittedBase64Count,
      omitted_base64_bytes: omittedBase64Bytes,
      original_payload_bytes: originalBytes,
      forwarded_payload_bytes: forwardedBytes,
      response_payload_bytes: responseBytes,
      any_payload_omitted: anyPayloadOmitted,
    },
  };
}
