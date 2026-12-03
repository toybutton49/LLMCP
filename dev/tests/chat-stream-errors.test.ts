import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { streamOpenAiCompletion } from '../../server/routes/chatStreamingEngine';
import { createChatHandler } from '../../server/routes/chatRoutes';
import { ensureLocalDb, type LocalDatabaseSchema } from '../../server/db/localDatabase';
import { buildProgrammaticPromptEnvelope } from '../../src/utils/structuredChatEnvelope';
import { ggufFixture } from './gguf-fixture';
import { estimateTokenCount } from '../../src/utils/tokens';

test('inference rejects incomplete, malformed and error streams without silently retrying', async (t) => {
  let response = new Response();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; return response; });
  const run = () => streamOpenAiCompletion({
    endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions',
    modelName: 'test', messages: [{ role: 'user', content: 'hello' }],
    allowTools: false, openAiTools: [], temperature: 0.3, topP: 0.9, repeatPenalty: 1.1, maxTokens: 50,
    thinkingEnabled: false, reasoningEffort: 'medium', abortSignal: new AbortController().signal,
    onChunk: () => {}
  });
  const partial = 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n';
  for (const [body, expected] of [
    [partial, 'before the completion marker'],
    [partial + 'data: {bad json}\n\n', 'malformed streaming frame'],
    [partial + 'data: {"error":{"message":"out of memory"}}\n\n', 'out of memory'],
    [partial + 'data: {"choices":[{"finish_reason":"content_filter"}]}\n\ndata: [DONE]\n\n', 'content_filter'],
    ['data: {"choices":[{"delta":{"reasoning_content":"thinking only"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n', 'before producing an answer']
  ]) {
    response = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    await assert.rejects(run(), (error: Error) => error.message.includes(expected));
  }
  response = new Response(partial + 'data: {"choices":[{"delta":{"content":" answer"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  const capped = await run();
  assert.equal(capped.contentText, 'partial answer');
  assert.equal(capped.truncated, true);
  response = new Response(partial + 'data: [DONE]', { headers: { 'content-type': 'text/event-stream' } });
  const complete = await run();
  assert.equal(complete.contentText, 'partial');
  assert.equal(complete.truncated, false);
  const encoder = new TextEncoder();
  response = new Response(new ReadableStream({
    start(controller) {
      for (const chunk of [partial, 'data: [DO', 'NE]\n\n']) controller.enqueue(encoder.encode(chunk));
    }
  }), { headers: { 'content-type': 'text/event-stream' } });
  assert.equal((await run()).contentText, 'partial');
  response = Response.json({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }] });
  const cappedJson = await run();
  assert.equal(cappedJson.contentText, 'partial');
  assert.equal(cappedJson.truncated, true);
  response = Response.json({ choices: [{ finish_reason: 'length', message: { reasoning_content: 'thinking only' } }] });
  await assert.rejects(run(), (error: Error) => error.message.includes('before producing an answer'));
  response = Response.json({ choices: [{ finish_reason: 'length', message: { tool_calls: [{ id: 'c1', function: { name: 'web_search', arguments: '{"q' } }] } }] });
  await assert.rejects(run(), (error: Error) => error.message.includes('while writing a tool call'));
  response = new Response('bad request', { status: 400 });
  const previousRequests = requests;
  await assert.rejects(run(), (error: Error) => error.message.includes('HTTP 400'));
  assert.equal(requests, previousRequests + 1);
});

test('inference keeps slow but steady streams alive and fails only on silence', async (t) => {
  const encoder = new TextEncoder();
  // Mirrors real fetch: aborting the request signal errors the pending call or the body stream.
  let respond: (signal: AbortSignal) => Promise<Response> = async () => new Response();
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => respond(init.signal as AbortSignal));
  const streamOf = (signal: AbortSignal, chunks: string[], gapMs: number, hangAfter = false) =>
    new Response(new ReadableStream({
      async start(controller) {
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        for (const chunk of chunks) {
          await new Promise((resolve) => setTimeout(resolve, gapMs));
          if (signal.aborted) return;
          controller.enqueue(encoder.encode(chunk));
        }
        if (!hangAfter) controller.close();
      }
    }), { headers: { 'content-type': 'text/event-stream' } });
  const run = (abortSignal = new AbortController().signal) => streamOpenAiCompletion({
    endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions',
    modelName: 'test', messages: [{ role: 'user', content: 'hello' }],
    allowTools: false, openAiTools: [], temperature: 0.3, topP: 0.9, repeatPenalty: 1.1, maxTokens: 50,
    thinkingEnabled: false, reasoningEffort: 'medium', abortSignal, onChunk: () => {},
    firstResponseTimeoutMs: 150, idleTimeoutMs: 150
  });
  const token = (text: string) => `data: {"choices":[{"delta":{"content":"${text}"}}]}\n\n`;

  // Total duration (12 x 40ms) far exceeds both limits; each gap stays below the idle limit.
  const words = Array.from({ length: 12 }, (_, i) => token(`w${i} `));
  respond = async (signal) => streamOf(signal, [...words, 'data: [DONE]\n\n'], 40);
  assert.equal((await run()).contentText, words.map((_, i) => `w${i}`).join(' '));

  respond = async (signal) => streamOf(signal, [token('partial')], 10, true);
  await assert.rejects(run(), (error: Error) => error.message.includes('Inference stalled: llama.cpp sent no output'));

  respond = (signal) => new Promise((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  await assert.rejects(run(), (error: Error) => error.message.includes('did not start responding'));

  const user = new AbortController();
  respond = async (signal) => streamOf(signal, [token('partial')], 10, true);
  setTimeout(() => user.abort(), 50);
  await assert.rejects(run(user.signal), (error: Error) => !error.message.includes('stalled'));
});

test('streaming trims model reasoning to the configured turn budget', async (t) => {
  const oversizedReasoning = 'carefully reason about this detail '.repeat(80);
  const reasoningFrames = oversizedReasoning
    .split(' ')
    .filter(Boolean)
    .map((word) => `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: ` ${word}` } }] })}\n\n`)
    .join('');
  t.mock.method(globalThis, 'fetch', async () => new Response(
    reasoningFrames +
    'data: {"choices":[{"delta":{"content":"Concise answer."},"finish_reason":"stop"}]}\n\n' +
    'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  ));
  const result = await streamOpenAiCompletion({
    endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions',
    modelName: 'test',
    messages: [{ role: 'user', content: 'Answer briefly.' }],
    allowTools: false,
    openAiTools: [],
    temperature: 0.3,
    topP: 0.9,
    repeatPenalty: 1.1,
    maxTokens: 256,
    thinkingEnabled: true,
    reasoningEffort: 'low',
    thinkingBudget: 8,
    abortSignal: new AbortController().signal,
    onChunk: () => {}
  });
  const reasoningStart = result.accumulatedText.indexOf('<think>');
  const reasoningEnd = result.accumulatedText.indexOf('</think>');
  const retainedReasoning = result.accumulatedText.slice(reasoningStart + 7, reasoningEnd).trim();
  assert.equal(result.reasoningTruncated, true);
  assert.ok(result.estimatedReasoningTokens <= 8);
  assert.ok(estimateTokenCount(retainedReasoning) <= 8);
  assert.equal(result.contentText, 'Concise answer.');
});

test('streaming trims inline think tags emitted through content deltas', async (t) => {
  const oversizedReasoning = 'carefully reason about this detail '.repeat(80);
  t.mock.method(globalThis, 'fetch', async () => new Response([
    'data: {"choices":[{"delta":{"content":"<thi"}}]}\n\n',
    `data: ${JSON.stringify({ choices: [{ delta: { content: `nk>${oversizedReasoning}</think>` } }] })}\n\n`,
    'data: {"choices":[{"delta":{"content":"Short answer."},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n'
  ].join(''), { headers: { 'content-type': 'text/event-stream' } }));
  const result = await streamOpenAiCompletion({
    endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions',
    modelName: 'test',
    messages: [{ role: 'user', content: 'Answer briefly.' }],
    allowTools: false,
    openAiTools: [],
    temperature: 0.3,
    topP: 0.9,
    repeatPenalty: 1.1,
    maxTokens: 256,
    thinkingEnabled: true,
    reasoningEffort: 'low',
    thinkingBudget: 8,
    abortSignal: new AbortController().signal,
    onChunk: () => {}
  });
  const reasoningStart = result.accumulatedText.indexOf('<think>');
  const reasoningEnd = result.accumulatedText.indexOf('</think>');
  const retainedReasoning = result.accumulatedText.slice(reasoningStart + 7, reasoningEnd).trim();
  assert.equal(result.reasoningTruncated, true);
  assert.ok(estimateTokenCount(retainedReasoning) <= 8);
  assert.equal(result.contentText, 'Short answer.');
});

test('closing the stream persists the generated partial reply for recovery after refresh', async (t) => {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const modelDir = fs.mkdtempSync(path.join(root, 'partial-recovery-'));
  const previousModels = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = modelDir;
  fs.writeFileSync(path.join(modelDir, 'recovery-chat.gguf'), ggufFixture());
  fs.writeFileSync(path.join(modelDir, 'nomic-embed-test.gguf'), ggufFixture('nomic-bert', true));
  t.after(() => {
    if (previousModels === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previousModels;
    fs.rmSync(modelDir, { recursive: true, force: true });
  });

  const db = structuredClone(ensureLocalDb());
  db.memoryEmbeddingConfig.embeddingModel = 'nomic-embed-test.gguf';
  db.engineSettings.modelConfigs = {
    'recovery-chat': { contextSize: 8192, gpuLayers: 0, flashAttention: false, threads: 2 }
  };
  const persisted: LocalDatabaseSchema[] = [];
  const persist = (next: LocalDatabaseSchema) => {
    persisted.push(structuredClone(next));
  };
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/tokenize')) return Response.json({}, { status: 404 });
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(
          'data: {"choices":[{"delta":{"reasoning_content":"Partial reasoning survives without visible answer."}}]}\n\n'
        ));
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true });
      }
    }), { headers: { 'content-type': 'text/event-stream' } });
  });

  const handler = createChatHandler(
    () => db,
    async (modelId, ttlSeconds = 60) => ({
      success: true,
      modelId,
      modelPath: path.join(modelDir, 'recovery-chat.gguf'),
      ttlSeconds,
      command: '',
      executedAt: ''
    }),
    undefined,
    undefined,
    undefined,
    persist
  );
  let output = '';
  const response = Object.assign(new EventEmitter(), {
    writableEnded: false,
    setHeader() {},
    flushHeaders() {},
    write(chunk: string) { output += chunk; },
    end() { this.writableEnded = true; }
  });
  const prompt = 'Write a long answer.';
  const running = handler({
    body: {
      sessionId: 'recovery-session',
      modelId: 'recovery-chat',
      prompt,
      temperature: 0.3,
      thinkingEnabled: true,
      reasoningEffort: 'medium',
      webSearchEnabled: false,
      structuredEnvelope: buildProgrammaticPromptEnvelope({
        sessionId: 'recovery-session',
        modelId: 'recovery-chat',
        prompt,
        temperature: 0.3,
        thinkingEnabled: true
      }),
      messages: [{ id: 'recovery-user', role: 'user', content: prompt }]
    }
  }, response);

  for (let attempt = 0; attempt < 30 && !output.includes('Partial reasoning survives.'); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  response.emit('close');
  await running;

  assert.ok(persisted.length > 0, 'disconnect persistence must run');
  const savedMessages = persisted[0].messagesBySession['recovery-session'];
  assert.ok(savedMessages.some((message) => message.role === 'user' && message.content === prompt));
  const partial = savedMessages.find((message) => message.id.startsWith('assistant_recovery_'));
  assert.ok(partial);
  assert.ok(partial.content.includes('Reply was preserved'));
  assert.equal(partial.content.includes('Partial reasoning survives'), false);
  assert.ok(partial.reasoningContent?.includes('Partial reasoning survives'));
});
