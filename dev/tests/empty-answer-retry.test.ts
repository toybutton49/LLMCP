import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createChatHandler } from '../../server/routes/chatRoutes';
import { executeModelToolCallOnServer } from '../../server/routes/chatToolEnricher';
import { ensureLocalDb } from '../../server/db/localDatabase';
import { buildProgrammaticPromptEnvelope } from '../../src/utils/structuredChatEnvelope';
import { ggufFixture } from './gguf-fixture';

test('an empty reply after memory recall is retried once without tools instead of failing the turn', async (t) => {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'empty-answer-'));
  const previousModels = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = directory;
  fs.writeFileSync(path.join(directory, 'empty-chat.gguf'), ggufFixture());
  fs.writeFileSync(path.join(directory, 'nomic-embed-test.gguf'), ggufFixture('nomic-bert', true));
  t.after(() => {
    if (previousModels === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previousModels;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const db = structuredClone(ensureLocalDb());
  db.memoryEmbeddingConfig.embeddingModel = 'nomic-embed-test.gguf';
  db.engineSettings.modelConfigs = { 'empty-chat': { contextSize: 8192, gpuLayers: 0, flashAttention: false, threads: 2 } };
  db.engineSettings.maxTokens = 512;
  const probe: NonNullable<Parameters<typeof executeModelToolCallOnServer>[3]> = async (_db, options) => ({
    query: options.query, queryCuid: 'query-1', model: 'nomic-embed-test.gguf', dimensions: 768,
    totalIndexedRecords: 1, searchedRecords: 1,
    hits: [{ cuid: 'record-1', sourceKey: 'memory:1', recordType: 'memory_directive', originRole: 'persistent_rule',
      title: 'Port', text: 'Postgres runs on 5433.', cosineScore: 0.9, hybridScore: 0.9, createdAt: new Date(0).toISOString() }],
    formattedContext: '[M1] Postgres runs on 5433.',
    references: [{ handle: 'M1', cuid: 'record-1', title: 'Port', recordType: 'memory_directive', cosineScore: 0.9 }],
    estimatedTokens: 10, durationMs: 1
  });
  const sse = (frames: string[]) => new Response(frames.map((frame) => `data: ${frame}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
  // Thinking-only reply with a normal stop: the shape llama.cpp produced in the QA failure.
  const emptyReply = () => sse(['{"choices":[{"delta":{"reasoning_content":"The memory says 5433."}}]}',
    '{"choices":[{"delta":{},"finish_reason":"stop"}]}', '[DONE]']);
  const placeholderReply = () => sse(['{"choices":[{"delta":{"content":"Model Response"}}]}', '[DONE]']);
  const answer = () => sse(['{"choices":[{"delta":{"content":"Postgres uses port 5433."}}]}', '[DONE]']);
  const payloads: Array<Record<string, unknown>> = [];
  let script: Array<() => Response> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/tokenize')) return Response.json({}, { status: 404 });
    payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const next = script[payloads.length - 1];
    assert.ok(next, `unexpected inference request #${payloads.length}`);
    return next();
  });
  const probeCall = () => Response.json({ choices: [{ message: { tool_calls: [{
    id: 'probe-port', type: 'function', function: { name: 'memory_probe', arguments: JSON.stringify({ query: 'postgres port' }) }
  }] } }] });
  const handler = createChatHandler(() => db,
    async (modelId, ttlSeconds = 60) => ({
      success: true, modelId, modelPath: path.join(directory, 'empty-chat.gguf'), ttlSeconds, command: '', executedAt: ''
    }), undefined, undefined,
    (name, args, localDb, _probe, options) => executeModelToolCallOnServer(name, args, localDb, probe, options));
  const prompt = 'Which port does my Postgres use?';
  const run = async (steps: Array<() => Response>) => {
    script = steps;
    payloads.length = 0;
    let response = '';
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false, setHeader() {}, flushHeaders() {},
      write(chunk: string) { response += chunk; },
      end() { this.writableEnded = true; }
    });
    await handler({ body: {
      sessionId: 'empty', modelId: 'empty-chat', prompt, temperature: 0.3,
      thinkingEnabled: true, reasoningEffort: 'medium', webSearchEnabled: false,
      structuredEnvelope: buildProgrammaticPromptEnvelope({ sessionId: 'empty', modelId: 'empty-chat', prompt, temperature: 0.3 }),
      messages: [{ id: 'latest', role: 'user', content: prompt }]
    } }, res);
    return response.split('\n').filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)) as Record<string, unknown>);
  };

  const recovered = await run([probeCall, emptyReply, answer]);
  assert.equal(recovered.some((event) => event.type === 'error'), false, JSON.stringify(recovered));
  assert.equal(recovered.at(-1)?.type, 'done');
  assert.equal(payloads.length, 3);
  assert.ok(payloads[1].tools, 'the round after recall may still use tools');
  assert.equal(payloads[2].tools, undefined, 'the retry after tool results must answer without tools');
  const retryMessages = payloads[2].messages as Array<{ role: string; content: string }>;
  assert.ok(retryMessages.some((message) => message.role === 'tool' && message.content.includes('5433')), 'the retry keeps the recalled evidence');
  assert.ok(recovered.some((event) => event.type === 'status' && event.phase === 'retry'));
  assert.ok(recovered.some((event) => event.type === 'chunk' && String(event.text).includes('Postgres uses port 5433.')));

  const placeholder = await run([probeCall, placeholderReply, answer]);
  assert.equal(placeholder.at(-1)?.type, 'done', JSON.stringify(placeholder));
  assert.ok(placeholder.some((event) => event.type === 'status' && event.phase === 'retry'));
  assert.ok(placeholder.some((event) => event.type === 'chunk' && String(event.text).includes('Postgres uses port 5433.')));
  assert.ok((payloads[2].messages as Array<{ content?: string }>).some((message) =>
    String(message.content || '').includes('do not answer with the placeholder')), 'the retry tells the model why the placeholder was rejected');

  const firstRound = await run([emptyReply, answer]);
  assert.equal(firstRound.at(-1)?.type, 'done', JSON.stringify(firstRound));
  assert.ok(payloads[1].tools, 'without tool results yet, the retry keeps tools available');
  const retryOptions = payloads[1] as { chat_template_kwargs?: { enable_thinking?: boolean } };
  assert.equal(retryOptions.chat_template_kwargs?.enable_thinking, false, 'an empty reasoning-only round retries without hidden reasoning');

  const persistent = await run([probeCall, emptyReply, emptyReply]);
  assert.equal(payloads.length, 3, 'an empty reply is retried exactly once');
  assert.ok(persistent.some((event) => event.type === 'error' && String(event.error).includes('Inference returned no answer')));
  assert.equal(persistent.some((event) => event.type === 'done'), false);
});
