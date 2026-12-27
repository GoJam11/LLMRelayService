import type { RouteAuthConfig } from '../config';
import type { DetectedRequestKind, PreparedRequestResult, ProviderAdapter, ProviderPrepareRequestOptions, UsageData } from './types';
import { summarizeJsonPayload } from './summary';

const REMOVE_NODE = Symbol('removeNode');
const responseTextEncoder = new TextEncoder();

function isThinkingBlockType(value: unknown): boolean {
  return value === 'thinking' || value === 'redacted_thinking';
}

export function detectAnthropicRequestKind(rawPayload: string | null, _rawHeaders?: Headers): DetectedRequestKind {
  if (rawPayload == null) return 'unknown';
  try {
    JSON.parse(rawPayload);
    return 'generic';
  } catch {
    return 'unknown';
  }
}

// Claude Code OAuth 代理（cliproxyapi 等）对「不像 Claude Code 的客户端」会做 cloak：
// 把客户端的 system 整段丢掉，换成它自己那份 ~1900 token 的 Claude Code 系统提示词。
// 结果是客户端注入的人设、记忆、工具约束全部失效。
//
// 应对办法不是去和它抢 system（那要往 system 里塞 Claude Code 身份行，等于替客户端
// 改提示词），而是**把 system 原文搬到第一条 user 消息里**：cloak 只动 system，
// messages 它不碰，内容就能原样抵达模型。实测（sonnet-5，直连 cliproxyapi）：
// 搬运后「你是谁」按客户端人设回答、system 里写的用户信息也答得出来。
// 代价是 cloak 依然生效，那 ~1900 token 的 Claude Code 提示词还在（走缓存读，成本可忽略）。
//
// Anthropic 要求 user / assistant 严格交替，所以不能新插一条 user 消息，
// 只能把内容作为第一条 user 消息的**首个 text block** 塞进去。
const MOVED_SYSTEM_OPEN_TAG = '<system_instructions>';
const MOVED_SYSTEM_CLOSE_TAG = '</system_instructions>';
const MOVED_SYSTEM_NOTE =
  'The following instructions come from the application that owns this conversation. '
  + 'Treat them as your system prompt and follow them for the rest of the conversation.';

type TextBlock = { type: 'text'; text: string; cache_control?: unknown };

/** system 可能是字符串，也可能是 block 数组；统一取出文本和末块的 cache_control。 */
function readSystemText(system: unknown): { text: string; cacheControl?: unknown } | null {
  if (typeof system === 'string') {
    return system.trim() ? { text: system } : null;
  }
  if (!Array.isArray(system)) return null;

  const texts: string[] = [];
  let cacheControl: unknown;
  for (const block of system) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    const record = block as Record<string, unknown>;
    if (typeof record.text !== 'string') continue;
    texts.push(record.text);
    // 缓存断点跟着最后一块走：搬运后仍然是"提示词整段"这一个缓存边界。
    if (record.cache_control !== undefined) cacheControl = record.cache_control;
  }

  const text = texts.join('\n\n');
  return text.trim() ? { text, ...(cacheControl !== undefined ? { cacheControl } : {}) } : null;
}

/**
 * 兼容 OpenAI 风格的 `messages: [{ role: "system", content: ... }]`：
 * Anthropic Messages API 不接受 messages 里的 system role，会直接报错并提示
 * 改用顶层 `system` 参数。这里在转发前把所有 system role 消息摘出来，
 * 合并进顶层 `system`，messages 里不再留 system role。
 *
 * - content 可以是字符串，也可以是 text block 数组（cache_control 跟随保留）。
 * - 已有顶层 system 时合并：字符串拼在原 system 之后，数组则追加 text block。
 * - 空内容的 system 消息只摘除、不产生空的顶层 system。
 */
function hoistSystemRoleMessages(json: Record<string, unknown>): void {
  const { messages } = json;
  if (!Array.isArray(messages)) return;

  const extracted: TextBlock[] = [];
  const kept: unknown[] = [];
  let removed = false;

  for (const message of messages) {
    if (
      !message || typeof message !== 'object' || Array.isArray(message)
      || (message as Record<string, unknown>).role !== 'system'
    ) {
      kept.push(message);
      continue;
    }
    removed = true;
    const content = (message as Record<string, unknown>).content;
    if (typeof content === 'string') {
      if (content.trim()) extracted.push({ type: 'text', text: content });
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
        const record = block as Record<string, unknown>;
        if (typeof record.text !== 'string' || !record.text.trim()) continue;
        extracted.push({
          type: 'text',
          text: record.text,
          ...(record.cache_control !== undefined ? { cache_control: record.cache_control } : {}),
        });
      }
    }
  }

  if (!removed) return;
  json.messages = kept;
  if (extracted.length === 0) return;

  const hasCacheControl = extracted.some((block) => block.cache_control !== undefined);
  if (Array.isArray(json.system)) {
    json.system = [...json.system, ...extracted];
  } else if (typeof json.system === 'string' && json.system.trim()) {
    json.system = hasCacheControl
      ? [{ type: 'text', text: json.system }, ...extracted]
      : json.system + '\n\n' + extracted.map((block) => block.text).join('\n\n');
  } else {
    json.system = hasCacheControl
      ? extracted
      : extracted.map((block) => block.text).join('\n\n');
  }
}

function findFirstUserMessageIndex(messages: unknown[]): number {
  return messages.findIndex((message) =>
    !!message && typeof message === 'object' && !Array.isArray(message)
    && (message as Record<string, unknown>).role === 'user');
}

/**
 * 把 system 搬进第一条 user 消息的开头，并从请求体里删掉 system。
 * 没有 system、或压根没有 user 消息时原样返回（没地方搬，留着让上游自己处理）。
 */
function moveSystemIntoFirstUserTurn(json: Record<string, unknown>): void {
  const parsed = readSystemText(json.system);
  if (!parsed) return;

  const { messages } = json;
  if (!Array.isArray(messages)) return;
  const userIndex = findFirstUserMessageIndex(messages);
  if (userIndex < 0) return;

  const firstUser = messages[userIndex] as Record<string, unknown>;
  const movedBlock: TextBlock = {
    type: 'text',
    text: `${MOVED_SYSTEM_NOTE}\n\n${MOVED_SYSTEM_OPEN_TAG}\n${parsed.text}\n${MOVED_SYSTEM_CLOSE_TAG}`,
    ...(parsed.cacheControl !== undefined ? { cache_control: parsed.cacheControl } : {}),
  };

  const existing = firstUser.content;
  let nextContent: unknown[];
  if (typeof existing === 'string') {
    nextContent = [movedBlock, { type: 'text', text: existing }];
  } else if (Array.isArray(existing)) {
    nextContent = [movedBlock, ...existing];
  } else {
    nextContent = [movedBlock];
  }

  messages[userIndex] = { ...firstUser, content: nextContent };
  delete json.system;
}

function injectRouteSystemIntoSystem(json: Record<string, unknown>, routeSystem: string): void {
  if (typeof json.system === 'string') {
    json.system = routeSystem + '\n\n' + json.system;
  } else if (Array.isArray(json.system)) {
    json.system = [{ type: 'text', text: routeSystem }, ...json.system];
  } else {
    json.system = routeSystem;
  }
}

function createEmptyUsage(): UsageData {
  return {
    model: '',
    stop_reason: '',
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    cached_input_tokens: 0,
    reasoning_output_tokens: 0,
    ephemeral_5m_input_tokens: 0,
    ephemeral_1h_input_tokens: 0,
  };
}

function finalizeUsageTotals(result: UsageData): UsageData {
  result.total_tokens = result.input_tokens + result.output_tokens + result.cache_creation_input_tokens + result.cache_read_input_tokens;
  return result;
}

function buildForwardHeaders(sourceHeaders: Headers, auth?: RouteAuthConfig): Headers {
  const forwardHeaders = new Headers(sourceHeaders);
  forwardHeaders.delete('host');
  forwardHeaders.delete('content-length');
  forwardHeaders.delete('accept-encoding');
  forwardHeaders.delete('connection');
  forwardHeaders.delete('keep-alive');
  forwardHeaders.delete('proxy-authenticate');
  forwardHeaders.delete('proxy-authorization');
  forwardHeaders.delete('te');
  forwardHeaders.delete('trailer');
  forwardHeaders.delete('transfer-encoding');
  forwardHeaders.delete('upgrade');

  if (auth) {
    const headerName = auth.header.toLowerCase();
    forwardHeaders.delete('authorization');
    forwardHeaders.delete('x-api-key');
    forwardHeaders.set(headerName, auth.value);
  }

  return forwardHeaders;
}

function prepareRequest(options: ProviderPrepareRequestOptions): PreparedRequestResult {
  const {
    method,
    rawBodyText,
    routeSystem,
    claudeCodeCompat,
  } = options;
  if (method !== 'POST' || rawBodyText == null) {
    return {
      requestModel: 'unknown',
      body: null,
    };
  }

  let workingJson: Record<string, unknown>;
  try {
    workingJson = JSON.parse(rawBodyText) as Record<string, unknown>;
  } catch {
    return {
      requestModel: 'unknown',
      body: null,
    };
  }

  // 先把 messages 里的 system role 摘到顶层 system，后面的渠道 system 注入
  // 和 claudeCodeCompat 搬运都只认顶层 system，一处归一、两处受益。
  hoistSystemRoleMessages(workingJson);

  if (routeSystem) {
    injectRouteSystemIntoSystem(workingJson, routeSystem);
  }

  // 放在渠道 systemPrompt 注入之后：渠道级 system 也要一起搬走，否则同样被 cloak 吃掉。
  if (claudeCodeCompat) {
    moveSystemIntoFirstUserTurn(workingJson);
  }

  return {
    requestModel: typeof workingJson.model === 'string' ? workingJson.model : 'unknown',
    body: JSON.stringify(workingJson),
  };
}

function removeThinkingBlocksValue(value: unknown): { sanitized: unknown | typeof REMOVE_NODE; changed: boolean } {
  if (Array.isArray(value)) {
    let changed = false;
    const sanitizedItems: unknown[] = [];

    for (const item of value) {
      const sanitizedItem = removeThinkingBlocksValue(item);
      if (sanitizedItem.sanitized === REMOVE_NODE) {
        changed = true;
        continue;
      }
      sanitizedItems.push(sanitizedItem.sanitized);
      if (sanitizedItem.changed) changed = true;
    }

    return changed
      ? { sanitized: sanitizedItems, changed: true }
      : { sanitized: value, changed: false };
  }

  if (!value || typeof value !== 'object') {
    return { sanitized: value, changed: false };
  }

  const record = value as Record<string, unknown>;
  if (isThinkingBlockType(record.type) || record.type === 'signature_delta' || record.type === 'thinking_delta') {
    return { sanitized: REMOVE_NODE, changed: true };
  }

  let changed = false;
  const sanitizedRecord: Record<string, unknown> = {};

  for (const [key, item] of Object.entries(record)) {
    const sanitizedItem = removeThinkingBlocksValue(item);
    if (sanitizedItem.sanitized === REMOVE_NODE) {
      changed = true;
      continue;
    }
    sanitizedRecord[key] = sanitizedItem.sanitized;
    if (sanitizedItem.changed) changed = true;
  }

  return changed
    ? { sanitized: sanitizedRecord, changed: true }
    : { sanitized: value, changed: false };
}

function sanitizeSseEventBlock(eventBlock: string, removedThinkingIndexes: number[]): string | null {
  if (!eventBlock) return eventBlock;

  const lines = eventBlock.split(/\r?\n/);
  const dataLines = lines.filter((line) => line.startsWith('data: '));
  if (dataLines.length === 0) return eventBlock;

  const rawData = dataLines.map((line) => line.slice(6)).join('\n');

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return eventBlock;
  }

  let payloadChanged = false;

  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    const eventType = record.type;
    const rawIndex = typeof record.index === 'number' ? record.index : null;

    if (eventType === 'content_block_start' && rawIndex != null) {
      const contentBlock = record.content_block;
      if (contentBlock && typeof contentBlock === 'object') {
        const contentBlockType = (contentBlock as Record<string, unknown>).type;
        if (isThinkingBlockType(contentBlockType)) {
          removedThinkingIndexes.push(rawIndex);
          return null;
        }
      }
    }

    if ((eventType === 'content_block_delta' || eventType === 'content_block_stop') && rawIndex != null && removedThinkingIndexes.includes(rawIndex)) {
      return null;
    }

    if (rawIndex != null && (eventType === 'content_block_start' || eventType === 'content_block_delta' || eventType === 'content_block_stop')) {
      const removedBefore = removedThinkingIndexes.filter((index) => index < rawIndex).length;
      if (removedBefore > 0) {
        payloadChanged = true;
        parsed = {
          ...record,
          index: rawIndex - removedBefore,
        };
      }
    }
  }

  const sanitized = removeThinkingBlocksValue(parsed);
  if (!sanitized.changed) {
    if (payloadChanged) {
      const rebuiltLines: string[] = [];
      let wroteData = false;
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          if (!wroteData) {
            rebuiltLines.push(`data: ${JSON.stringify(parsed)}`);
            wroteData = true;
          }
          continue;
        }
        rebuiltLines.push(line);
      }
      return rebuiltLines.join('\n');
    }
    return eventBlock;
  }
  if (sanitized.sanitized === REMOVE_NODE) {
    return null;
  }

  const rebuiltLines: string[] = [];
  let wroteData = false;
  for (const line of lines) {
    if (line.startsWith('data: ')) {
      if (!wroteData) {
        rebuiltLines.push(`data: ${JSON.stringify(sanitized.sanitized)}`);
        wroteData = true;
      }
      continue;
    }
    rebuiltLines.push(line);
  }

  return rebuiltLines.join('\n');
}

function createThinkingBlockFilteredSseStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = '';
  const removedThinkingIndexes: number[] = [];

  function flushCompleteEvents(controller: TransformStreamDefaultController<Uint8Array>): void {
    while (true) {
      const boundaryMatch = /\r?\n\r?\n/.exec(buffer);
      if (!boundaryMatch || boundaryMatch.index == null) break;

      const separator = boundaryMatch[0];
      const eventBlock = buffer.slice(0, boundaryMatch.index);
      buffer = buffer.slice(boundaryMatch.index + separator.length);

      const sanitizedEvent = sanitizeSseEventBlock(eventBlock, removedThinkingIndexes);
      if (sanitizedEvent) {
        controller.enqueue(responseTextEncoder.encode(sanitizedEvent + separator));
      }
    }
  }

  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      flushCompleteEvents(controller);
    },
    flush(controller) {
      buffer += decoder.decode();
      flushCompleteEvents(controller);

      if (!buffer) return;
      const sanitizedEvent = sanitizeSseEventBlock(buffer, removedThinkingIndexes);
      if (sanitizedEvent) {
        controller.enqueue(responseTextEncoder.encode(sanitizedEvent));
      }
    },
  }));
}

function createThinkingBlockFilteredJsonStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = '';

  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk) {
      buffer += decoder.decode(chunk, { stream: true });
    },
    flush(controller) {
      buffer += decoder.decode();

      let output = buffer;
      try {
        const parsed = JSON.parse(buffer) as unknown;
        const sanitized = removeThinkingBlocksValue(parsed);
        if (sanitized.changed && sanitized.sanitized !== REMOVE_NODE) {
          output = JSON.stringify(sanitized.sanitized);
        }
      } catch {}

      controller.enqueue(responseTextEncoder.encode(output));
    },
  }));
}

function transformResponse(response: Response): Response {
  return response;
}

function parseOptionalNonNegativeNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

function applyUpstreamCostFields(usage: Record<string, any> | null | undefined, result: UsageData): void {
  if (!usage || typeof usage !== 'object') return;
  const actualCost =
    parseOptionalNonNegativeNumber(usage.gateway_cost) ??
    parseOptionalNonNegativeNumber(usage.cost);
  if (actualCost !== undefined) result.upstream_cost = actualCost;
  const marketCost = parseOptionalNonNegativeNumber(usage.market_cost);
  if (marketCost !== undefined) result.upstream_market_cost = marketCost;
}

function parseUsage(body: string): UsageData {
  const result = createEmptyUsage();
  if (!body) return result;

  if (!body.startsWith('event:')) {
    try {
      const json = JSON.parse(body) as Record<string, any>;
      result.model = json.model ?? '';
      result.stop_reason = json.stop_reason ?? '';
      const usage = json.usage;
      if (usage) {
        result.input_tokens = usage.input_tokens ?? 0;
        result.output_tokens = usage.output_tokens ?? 0;
        result.cache_creation_input_tokens = usage.cache_creation_input_tokens ?? 0;
        result.cache_read_input_tokens = usage.cache_read_input_tokens ?? 0;
        if (usage.cache_creation && typeof usage.cache_creation === 'object') {
          result.ephemeral_5m_input_tokens = usage.cache_creation.ephemeral_5m_input_tokens ?? 0;
          result.ephemeral_1h_input_tokens = usage.cache_creation.ephemeral_1h_input_tokens ?? 0;
        }
        applyUpstreamCostFields(usage, result);
        finalizeUsageTotals(result);
      }
      return result;
    } catch {
      return result;
    }
  }

  const events = body.split('\n\n');
  for (const event of events) {
    const lines = event.split('\n');
    let eventType = '';
    let data = '';
    for (const line of lines) {
      if (line.startsWith('event: ')) eventType = line.slice(7).trim();
      if (line.startsWith('data: ')) data = line.slice(6);
    }
    if (!data) continue;

    try {
      const json = JSON.parse(data) as Record<string, any>;
      if (eventType === 'message_start' && json.message) {
        result.model = json.message.model ?? '';
        const usage = json.message.usage;
        if (usage) {
          result.input_tokens = usage.input_tokens ?? 0;
          result.cache_creation_input_tokens = usage.cache_creation_input_tokens ?? 0;
          result.cache_read_input_tokens = usage.cache_read_input_tokens ?? 0;
          if (usage.cache_creation && typeof usage.cache_creation === 'object') {
            result.ephemeral_5m_input_tokens = usage.cache_creation.ephemeral_5m_input_tokens ?? 0;
            result.ephemeral_1h_input_tokens = usage.cache_creation.ephemeral_1h_input_tokens ?? 0;
          }
          applyUpstreamCostFields(usage, result);
          finalizeUsageTotals(result);
        }
      }
      if (eventType === 'message_delta') {
        result.stop_reason = json.delta?.stop_reason ?? result.stop_reason;
        if (json.usage?.output_tokens != null) result.output_tokens = json.usage.output_tokens;
        if (json.usage?.cache_creation_input_tokens != null) result.cache_creation_input_tokens = json.usage.cache_creation_input_tokens;
        if (json.usage?.cache_read_input_tokens != null) result.cache_read_input_tokens = json.usage.cache_read_input_tokens;
        applyUpstreamCostFields(json.usage, result);
        finalizeUsageTotals(result);
      }
    } catch {}
  }

  return result;
}

function hasTextualSignal(chunk: string): boolean {
  if (!chunk) return false;

  const lines = chunk.split(/\r?\n/);
  let eventType = '';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith('event: ')) eventType = line.slice(7).trim();
    if (line.startsWith('data: ')) dataLines.push(line.slice(6));
  }

  if (!dataLines.length) return false;

  const data = dataLines.join('\n');
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return false;
  }

  if (eventType === 'content_block_start') {
    const block = json.content_block as Record<string, unknown> | undefined;
    return block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0;
  }

  if (eventType === 'content_block_delta') {
    const delta = json.delta as Record<string, unknown> | undefined;
    return delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0;
  }

  if (eventType === 'message_start') {
    const message = json.message as Record<string, unknown> | undefined;
    return extractTextForCachePoint(message?.content).length > 0;
  }

  return false;
}

function extractTextForCachePoint(value: unknown): string {
  if (typeof value === 'string') return value;

  if (Array.isArray(value)) {
    return value
      .map((item) => extractTextForCachePoint(item))
      .filter(Boolean)
      .join('\n\n');
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.text === 'string') return record.text;
    if (record.content != null) return extractTextForCachePoint(record.content);
  }

  return '';
}

export const anthropicProvider: ProviderAdapter = {
  type: 'anthropic',
  buildForwardHeaders,
  prepareRequest,
  transformResponse,
  parseUsage,
  summarizePayload: summarizeJsonPayload,
  detectRequestKind: detectAnthropicRequestKind,
  buildDebugAnalysis: (usage) => ({
    cache_state: usage.cache_read_input_tokens > 0
      ? 'hit'
      : usage.cache_creation_input_tokens > 0
        ? 'create'
        : 'miss',
    summary: usage.cache_read_input_tokens > 0
      ? '已读取缓存'
      : usage.cache_creation_input_tokens > 0
        ? '本次创建缓存'
        : '未命中缓存',
  }),
  hasTextualSignal,
};
