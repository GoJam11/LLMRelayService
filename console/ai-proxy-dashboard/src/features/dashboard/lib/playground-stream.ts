/**
 * Pure stream & JSON response parsers for the Console Playground.
 * Kept dependency-free so both the React frontend and Bun unit tests can import it directly.
 */

export type PlaygroundProtocol = "openai" | "anthropic"

export type PlaygroundUsage = {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cachedTokens?: number
  upstreamCost?: number
  marketCost?: number
}

export type PlaygroundParsedDelta = {
  contentDelta?: string
  reasoningDelta?: string
  responseModel?: string
  finishReason?: string
  usage?: PlaygroundUsage
  errorMessage?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asNonNegativeNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : undefined
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
  }
  return undefined
}

function extractErrorMessage(record: Record<string, unknown>): string | undefined {
  const err = record.error
  if (typeof err === "string" && err.trim()) return err.trim()
  const errRecord = asRecord(err)
  if (errRecord && typeof errRecord.message === "string" && errRecord.message.trim()) {
    return errRecord.message.trim()
  }
  if (typeof record.message === "string" && record.type === "error" && record.message.trim()) {
    return record.message.trim()
  }
  return undefined
}

function extractOpenAiUsage(usage: Record<string, unknown>): PlaygroundUsage {
  const promptDetails = asRecord(usage.prompt_tokens_details) ?? asRecord(usage.input_tokens_details)
  const inputTokens = asNonNegativeNumber(usage.prompt_tokens) ?? asNonNegativeNumber(usage.input_tokens)
  const outputTokens = asNonNegativeNumber(usage.completion_tokens) ?? asNonNegativeNumber(usage.output_tokens)
  const totalTokens = asNonNegativeNumber(usage.total_tokens) ??
    (inputTokens != null || outputTokens != null ? (inputTokens ?? 0) + (outputTokens ?? 0) : undefined)
  const cachedTokens = asNonNegativeNumber(promptDetails?.cached_tokens)
  const upstreamCost = asNonNegativeNumber(usage.gateway_cost) ?? asNonNegativeNumber(usage.cost)
  const marketCost = asNonNegativeNumber(usage.market_cost)
  return {
    ...(inputTokens != null ? { inputTokens } : {}),
    ...(outputTokens != null ? { outputTokens } : {}),
    ...(totalTokens != null ? { totalTokens } : {}),
    ...(cachedTokens != null ? { cachedTokens } : {}),
    ...(upstreamCost != null ? { upstreamCost } : {}),
    ...(marketCost != null ? { marketCost } : {}),
  }
}

export function parseOpenAiChunk(data: unknown): PlaygroundParsedDelta {
  const record = asRecord(data)
  if (!record) return {}

  const errorMessage = extractErrorMessage(record)
  if (errorMessage) return { errorMessage }

  const result: PlaygroundParsedDelta = {}
  if (typeof record.model === "string" && record.model) {
    result.responseModel = record.model
  }

  const choices = Array.isArray(record.choices) ? record.choices : []
  const firstChoice = asRecord(choices[0])
  if (firstChoice) {
    if (typeof firstChoice.finish_reason === "string" && firstChoice.finish_reason) {
      result.finishReason = firstChoice.finish_reason
    }
    const delta = asRecord(firstChoice.delta)
    const message = asRecord(firstChoice.message)
    const contentSource = delta ?? message
    if (contentSource) {
      if (typeof contentSource.content === "string" && contentSource.content.length > 0) {
        result.contentDelta = contentSource.content
      } else if (Array.isArray(contentSource.content)) {
        const text = contentSource.content
          .map((part) => {
            const p = asRecord(part)
            return p && typeof p.text === "string" ? p.text : ""
          })
          .join("")
        if (text) result.contentDelta = text
      }
      const reasoning =
        typeof contentSource.reasoning_content === "string"
          ? contentSource.reasoning_content
          : typeof contentSource.reasoning === "string"
            ? contentSource.reasoning
            : undefined
      if (reasoning) result.reasoningDelta = reasoning
    }
  }

  const usage = asRecord(record.usage)
  if (usage) {
    const parsedUsage = extractOpenAiUsage(usage)
    if (Object.keys(parsedUsage).length > 0) {
      result.usage = parsedUsage
    }
  }

  return result
}

export function parseAnthropicChunk(eventType: string, data: unknown): PlaygroundParsedDelta {
  const record = asRecord(data)
  if (!record) return {}

  const errorMessage = extractErrorMessage(record)
  if (errorMessage) return { errorMessage }

  const resolvedType = eventType || (typeof record.type === "string" ? record.type : "")
  const result: PlaygroundParsedDelta = {}

  if (resolvedType === "message_start") {
    const message = asRecord(record.message)
    if (message) {
      if (typeof message.model === "string" && message.model) {
        result.responseModel = message.model
      }
      const usage = asRecord(message.usage)
      if (usage) {
        const inputTokens = asNonNegativeNumber(usage.input_tokens)
        const cachedTokens = asNonNegativeNumber(usage.cache_read_input_tokens)
        const upstreamCost = asNonNegativeNumber(usage.gateway_cost) ?? asNonNegativeNumber(usage.cost)
        const marketCost = asNonNegativeNumber(usage.market_cost)
        result.usage = {
          ...(inputTokens != null ? { inputTokens } : {}),
          ...(cachedTokens != null ? { cachedTokens } : {}),
          ...(upstreamCost != null ? { upstreamCost } : {}),
          ...(marketCost != null ? { marketCost } : {}),
        }
      }
    }
    return result
  }

  if (resolvedType === "content_block_delta") {
    const delta = asRecord(record.delta)
    if (delta) {
      if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
        result.contentDelta = delta.text
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
        result.reasoningDelta = delta.thinking
      }
    }
    return result
  }

  if (resolvedType === "message_delta") {
    const delta = asRecord(record.delta)
    if (delta && typeof delta.stop_reason === "string" && delta.stop_reason) {
      result.finishReason = delta.stop_reason
    }
    const usage = asRecord(record.usage)
    if (usage) {
      const outputTokens = asNonNegativeNumber(usage.output_tokens)
      const cachedTokens = asNonNegativeNumber(usage.cache_read_input_tokens)
      const upstreamCost = asNonNegativeNumber(usage.gateway_cost) ?? asNonNegativeNumber(usage.cost)
      const marketCost = asNonNegativeNumber(usage.market_cost)
      result.usage = {
        ...(outputTokens != null ? { outputTokens } : {}),
        ...(cachedTokens != null ? { cachedTokens } : {}),
        ...(upstreamCost != null ? { upstreamCost } : {}),
        ...(marketCost != null ? { marketCost } : {}),
      }
    }
    return result
  }

  // Non-streaming Anthropic Messages JSON response
  if (typeof record.model === "string" && record.model) {
    result.responseModel = record.model
  }
  if (typeof record.stop_reason === "string" && record.stop_reason) {
    result.finishReason = record.stop_reason
  }
  if (Array.isArray(record.content)) {
    const textParts: string[] = []
    const thinkingParts: string[] = []
    for (const block of record.content) {
      const b = asRecord(block)
      if (!b) continue
      if (b.type === "text" && typeof b.text === "string") textParts.push(b.text)
      if (b.type === "thinking" && typeof b.thinking === "string") thinkingParts.push(b.thinking)
    }
    if (textParts.length > 0) result.contentDelta = textParts.join("")
    if (thinkingParts.length > 0) result.reasoningDelta = thinkingParts.join("")
  }
  const usage = asRecord(record.usage)
  if (usage) {
    const inputTokens = asNonNegativeNumber(usage.input_tokens)
    const outputTokens = asNonNegativeNumber(usage.output_tokens)
    const cachedTokens = asNonNegativeNumber(usage.cache_read_input_tokens)
    const upstreamCost = asNonNegativeNumber(usage.gateway_cost) ?? asNonNegativeNumber(usage.cost)
    const marketCost = asNonNegativeNumber(usage.market_cost)
    result.usage = {
      ...(inputTokens != null ? { inputTokens } : {}),
      ...(outputTokens != null ? { outputTokens } : {}),
      ...(inputTokens != null || outputTokens != null ? { totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0) } : {}),
      ...(cachedTokens != null ? { cachedTokens } : {}),
      ...(upstreamCost != null ? { upstreamCost } : {}),
      ...(marketCost != null ? { marketCost } : {}),
    }
  }

  return result
}

export function mergePlaygroundUsage(prev: PlaygroundUsage | undefined, next: PlaygroundUsage | undefined): PlaygroundUsage | undefined {
  if (!prev && !next) return undefined
  const merged: PlaygroundUsage = { ...(prev ?? {}), ...(next ?? {}) }
  if (merged.totalTokens == null && (merged.inputTokens != null || merged.outputTokens != null)) {
    merged.totalTokens = (merged.inputTokens ?? 0) + (merged.outputTokens ?? 0)
  }
  return merged
}

export async function consumePlaygroundResponse(
  response: Response,
  protocol: PlaygroundProtocol,
  callbacks: {
    onDelta: (delta: PlaygroundParsedDelta) => void
    onFirstToken?: () => void
    onRawText?: (raw: string) => void
  },
): Promise<{ status: number; requestId: string | null; error?: string }> {
  const requestId = response.headers.get("x-lrs-request-id")
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? ""

  if (!response.ok) {
    const raw = await response.text().catch(() => "")
    callbacks.onRawText?.(raw)
    let message = `HTTP ${response.status}`
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      message = extractErrorMessage(parsed) ?? message
    } catch {
      if (raw.trim()) message = `${message}: ${raw.trim().slice(0, 300)}`
    }
    return { status: response.status, requestId, error: message }
  }

  if (!contentType.includes("text/event-stream") || !response.body) {
    const raw = await response.text()
    callbacks.onRawText?.(raw)
    try {
      const json = JSON.parse(raw) as unknown
      const delta = protocol === "anthropic" ? parseAnthropicChunk("", json) : parseOpenAiChunk(json)
      if (delta.contentDelta || delta.reasoningDelta) {
        callbacks.onFirstToken?.()
      }
      callbacks.onDelta(delta)
      if (delta.errorMessage) {
        return { status: response.status, requestId, error: delta.errorMessage }
      }
    } catch {
      return { status: response.status, requestId, error: raw.slice(0, 300) || "Invalid JSON response" }
    }
    return { status: response.status, requestId }
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let rawAll = ""
  let sawFirstToken = false
  let streamError: string | undefined

  const processEventBlock = (block: string) => {
    const lines = block.split(/\r?\n/)
    let eventType = ""
    const dataLines: string[] = []
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventType = line.slice(6).trim()
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    if (dataLines.length === 0) return
    const dataStr = dataLines.join("\n").trim()
    if (!dataStr || dataStr === "[DONE]") return
    try {
      const parsed = JSON.parse(dataStr) as unknown
      const delta = protocol === "anthropic"
        ? parseAnthropicChunk(eventType, parsed)
        : parseOpenAiChunk(parsed)
      if (!sawFirstToken && (delta.contentDelta || delta.reasoningDelta)) {
        sawFirstToken = true
        callbacks.onFirstToken?.()
      }
      if (delta.errorMessage) {
        streamError = delta.errorMessage
      }
      callbacks.onDelta(delta)
    } catch {
      // Ignore malformed SSE chunks
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      const chunk = decoder.decode(value, { stream: true })
      rawAll += chunk
      buffer += chunk
      while (true) {
        const match = /\r?\n\r?\n/.exec(buffer)
        if (!match || match.index == null) break
        const eventBlock = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        processEventBlock(eventBlock)
      }
    }
    const tail = decoder.decode()
    if (tail) {
      rawAll += tail
      buffer += tail
    }
    if (buffer.trim()) {
      processEventBlock(buffer)
    }
  } finally {
    callbacks.onRawText?.(rawAll)
  }

  return {
    status: response.status,
    requestId,
    ...(streamError ? { error: streamError } : {}),
  }
}
