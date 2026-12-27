import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import app from '../src/index';
import { createProvider, deleteProvider, refreshRoutingConfigCache } from '../src/config';
import { clearConsoleRequests, getConsoleRequest } from '../src/console-store';
import { waitForPendingConsoleLogTasks } from '../src/console-log-tasks';
import {
  consumePlaygroundResponse,
  mergePlaygroundUsage,
  parseAnthropicChunk,
  parseOpenAiChunk,
} from '../console/ai-proxy-dashboard/src/features/dashboard/lib/playground-stream';

const TOKEN = 'playground-test-token';
const CH_OAI = 'pg-openai';
const CH_ANTH = 'pg-anthropic';

let prevApiKey: string | undefined;
let prevFetch: typeof fetch;
let sessionCookie = '';

async function loginCookie(): Promise<string> {
  const res = await app.request('/__console/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ password: TOKEN }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}

beforeAll(async () => {
  prevApiKey = process.env.GATEWAY_API_KEY;
  prevFetch = globalThis.fetch;
  process.env.GATEWAY_API_KEY = TOKEN;

  await clearConsoleRequests();
  await createProvider({
    channelName: CH_OAI,
    builtinProvider: null,
    type: 'openai',
    targetBaseUrl: 'https://mock-openai.example.com/v1',
    models: ['pg-model-oai'],
    auth: { header: 'authorization', value: 'sk-mock-oai' },
  });
  await createProvider({
    channelName: CH_ANTH,
    builtinProvider: null,
    type: 'anthropic',
    targetBaseUrl: 'https://mock-anthropic.example.com',
    models: ['pg-model-anth'],
    auth: { header: 'x-api-key', value: 'sk-mock-anth' },
  });
  await refreshRoutingConfigCache();
  sessionCookie = await loginCookie();
});

beforeEach(async () => {
  await clearConsoleRequests();
});

afterAll(async () => {
  globalThis.fetch = prevFetch;
  await clearConsoleRequests();
  try {
    await deleteProvider(CH_OAI);
  } catch {}
  try {
    await deleteProvider(CH_ANTH);
  } catch {}
  await refreshRoutingConfigCache();
  if (prevApiKey === undefined) delete process.env.GATEWAY_API_KEY;
  else process.env.GATEWAY_API_KEY = prevApiKey;
});

describe('playground stream parsers', () => {
  it('parses OpenAI streaming text, reasoning, usage, and upstream cost', () => {
    const r1 = parseOpenAiChunk({
      model: 'deepseek-flash',
      choices: [{ delta: { reasoning_content: 'Think...' } }],
    });
    expect(r1.responseModel).toBe('deepseek-flash');
    expect(r1.reasoningDelta).toBe('Think...');

    const r2 = parseOpenAiChunk({
      choices: [{ delta: { content: 'Hello' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        prompt_tokens_details: { cached_tokens: 4 },
        gateway_cost: 0.0001,
        market_cost: 0.001,
      },
    });
    expect(r2.contentDelta).toBe('Hello');
    expect(r2.finishReason).toBe('stop');
    expect(r2.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cachedTokens: 4,
      upstreamCost: 0.0001,
      marketCost: 0.001,
    });
  });

  it('parses Anthropic SSE events and merges usage', () => {
    const start = parseAnthropicChunk('message_start', {
      message: {
        model: 'claude-sonnet-4.6',
        usage: { input_tokens: 25, cache_read_input_tokens: 10 },
      },
    });
    const think = parseAnthropicChunk('content_block_delta', {
      delta: { type: 'thinking_delta', thinking: 'Step 1' },
    });
    const text = parseAnthropicChunk('content_block_delta', {
      delta: { type: 'text_delta', text: 'OK' },
    });
    const end = parseAnthropicChunk('message_delta', {
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 7 },
    });
    expect(start.responseModel).toBe('claude-sonnet-4.6');
    expect(think.reasoningDelta).toBe('Step 1');
    expect(text.contentDelta).toBe('OK');
    expect(end.finishReason).toBe('end_turn');
    expect(mergePlaygroundUsage(start.usage, end.usage)).toEqual({
      inputTokens: 25,
      cachedTokens: 10,
      outputTokens: 7,
      totalTokens: 32,
    });
  });
});

describe('POST /__console/api/playground/chat', () => {
  it('enforces auth and validates request payload', async () => {
    const unauth = await app.request('/__console/api/playground/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'pg-model-oai', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(unauth.status).toBe(401);

    const missingModel = await app.request('/__console/api/playground/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({ model: '', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(missingModel.status).toBe(400);

    const missingChannel = await app.request('/__console/api/playground/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        targetMode: 'channel_model',
        model: 'pg-model-oai',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    expect(missingChannel.status).toBe(400);
  });

  it('routes OpenAI non-streaming and SSE streaming through the gateway and returns x-lrs-request-id', async () => {
    globalThis.fetch = (async (input: any, init: any) => {
      const rawBody = input instanceof Request
        ? await input.clone().text()
        : init?.body instanceof ReadableStream || init?.body instanceof ArrayBuffer || ArrayBuffer.isView(init?.body)
          ? await new Response(init.body).text()
          : String(init?.body ?? '{}');
      const parsed = JSON.parse(rawBody || '{}');
      if (parsed.stream) {
        const sse = [
          'data: {"id":"cmpl_1","model":"pg-model-oai","choices":[{"delta":{"reasoning_content":"ponder"}}]}',
          'data: {"id":"cmpl_1","model":"pg-model-oai","choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":2,"total_tokens":10}}',
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return Response.json({
        id: 'cmpl_2',
        model: 'pg-model-oai',
        choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 6, completion_tokens: 1, total_tokens: 7 },
      });
    }) as typeof fetch;

    const nonStreamRes = await app.request('/__console/api/playground/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        targetMode: 'channel_model',
        channelName: CH_OAI,
        model: 'pg-model-oai',
        protocol: 'openai',
        stream: false,
        system: 'Be concise',
        messages: [{ role: 'user', content: 'Say OK' }],
        extraParams: { model: 'should-be-ignored', temperature: 0.2 },
      }),
    });
    expect(nonStreamRes.status).toBe(200);
    const reqId = nonStreamRes.headers.get('x-lrs-request-id');
    expect(reqId).toBeTruthy();

    let nonStreamContent = '';
    const consumedNonStream = await consumePlaygroundResponse(nonStreamRes, 'openai', {
      onDelta: (d) => { nonStreamContent += d.contentDelta ?? ''; },
    });
    expect(consumedNonStream.error).toBeUndefined();
    expect(nonStreamContent).toBe('OK');

    const streamRes = await app.request('/__console/api/playground/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        targetMode: 'route',
        model: 'pg-model-oai',
        protocol: 'openai',
        stream: true,
        messages: [{ role: 'user', content: 'Say OK' }],
      }),
    });
    expect(streamRes.status).toBe(200);
    let streamText = '';
    let streamThink = '';
    let firstTokenSeen = false;
    const consumedStream = await consumePlaygroundResponse(streamRes, 'openai', {
      onFirstToken: () => { firstTokenSeen = true; },
      onDelta: (d) => {
        streamText += d.contentDelta ?? '';
        streamThink += d.reasoningDelta ?? '';
      },
    });
    expect(firstTokenSeen).toBe(true);
    expect(streamThink).toBe('ponder');
    expect(streamText).toBe('OK');
    expect(consumedStream.requestId).toBeTruthy();

    await waitForPendingConsoleLogTasks();
    const logged = await getConsoleRequest(reqId!);
    expect(logged?.record.route_prefix).toBe(CH_OAI);
    expect(logged?.record.request_model).toBe('pg-model-oai');
  });

  it('routes Anthropic messages through the gateway cleanly', async () => {
    globalThis.fetch = (async () =>
      Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'pg-model-anth',
        stop_reason: 'end_turn',
        content: [
          { type: 'thinking', thinking: 'checking' },
          { type: 'text', text: 'Anthropic OK' },
        ],
        usage: { input_tokens: 12, output_tokens: 4 },
      })) as typeof fetch;

    const res = await app.request('/__console/api/playground/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify({
        targetMode: 'channel_model',
        channelName: CH_ANTH,
        model: 'pg-model-anth',
        protocol: 'anthropic',
        stream: false,
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    });
    expect(res.status).toBe(200);
    let text = '';
    let thinking = '';
    const consumed = await consumePlaygroundResponse(res, 'anthropic', {
      onDelta: (d) => {
        text += d.contentDelta ?? '';
        thinking += d.reasoningDelta ?? '';
      },
    });
    expect(consumed.requestId).toBeTruthy();
    expect(thinking).toBe('checking');
    expect(text).toBe('Anthropic OK');
  });
});
