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

test('chat dynamically embeds parallel probes, receives evidence, refines recall, and answers without user tool selection', async (t) => {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'dynamic-memory-'));
  const previousModels = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = directory;
  fs.writeFileSync(path.join(directory, 'dynamic-chat.gguf'), ggufFixture());
  fs.writeFileSync(path.join(directory, 'nomic-embed-test.gguf'), ggufFixture('nomic-bert', true));
  t.after(() => {
    if (previousModels === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previousModels;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const db = structuredClone(ensureLocalDb());
  db.memoryEmbeddingConfig.embeddingModel = 'nomic-embed-test.gguf';
  db.engineSettings.modelConfigs = { 'dynamic-chat': { contextSize: 8192, gpuLayers: 0, flashAttention: false, threads: 2 } };
  db.engineSettings.maxTokens = 512;
  db.engineSettings.modelTtlSeconds = 60;
  db.sessions.push({
    id: 'archived',
    title: 'Previous project context',
    providerId: 'llamacpp',
    modelId: 'dynamic-chat',
    temperature: 0.3,
    enabledPluginIds: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    messageCount: 1
  });
  db.messagesBySession.archived = [{
    id: 'archived-user',
    sessionId: 'archived',
    role: 'user',
    content: 'My preferred units are metric.',
    createdAt: '2026-01-01T00:00:00.000Z'
  }];
  const queries: string[] = [];
  const handles: string[] = [];
  const probe: NonNullable<Parameters<typeof executeModelToolCallOnServer>[3]> = async (_db, options) => {
    queries.push(options.query);
    assert.ok(options.maxTokens && options.maxTokens > 0);
    const handle = `M${options.handleStart ?? 1}`;
    handles.push(handle);
    return {
      query: options.query, queryCuid: `query-${queries.length}`, model: 'nomic-embed-test.gguf', dimensions: 768,
      totalIndexedRecords: 3, searchedRecords: 3,
      hits: [{
        cuid: `record-${handle}`, sourceKey: `memory:${handle}`, recordType: 'memory_directive', originRole: 'persistent_rule',
        title: options.query, text: `Evidence: ${options.query}`, cosineScore: 0.9, hybridScore: 0.9, createdAt: new Date(0).toISOString()
      }],
      formattedContext: `[${handle}] Evidence: ${options.query}`,
      references: [{ handle, cuid: `record-${handle}`, title: options.query, recordType: 'memory_directive', cosineScore: 0.9 }],
      estimatedTokens: 10, durationMs: 1
    };
  };
  const payloads: Array<Record<string, unknown>> = [];
  let directAnswer = false;
  let repeatProbe = false;
  const fakeFetch: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/tokenize')) return Response.json({}, { status: 404 });
    assert.ok(String(input).endsWith('/v1/chat/completions'));
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    payloads.push(body);
    const names = (body.tools as Array<{ function: { name: string } }>).map((tool) => tool.function.name);
    assert.deepEqual(names, ['memory_probe', 'system_context', 'precision_calculator']);
    assert.equal(body.reasoning_effort, 'medium');
    const call = (id: string, query: string) => ({
      id, type: 'function', function: { name: 'memory_probe', arguments: JSON.stringify({ query }) }
    });
    if (repeatProbe) {
      return Response.json({ choices: [{ message: { tool_calls: [call(`repeat-${payloads.length}`, 'units')] } }] });
    }
    if (!directAnswer && payloads.length <= 2) {
      return Response.json({ choices: [{ message: { tool_calls: payloads.length === 1
        ? [call('probe-units', 'units'), call('probe-preferences', 'preferences')]
        : [call('probe-refined', 'specific units preference')] } }] });
    }
    return new Response('data: {"choices":[{"delta":{"content":"Use the recalled units and preferences."}}]}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  };
  t.mock.method(globalThis, 'fetch', fakeFetch);
  const handler = createChatHandler(() => db,
    async (modelId, ttlSeconds = 60) => ({
      success: true, modelId, modelPath: path.join(directory, 'dynamic-chat.gguf'), ttlSeconds, command: '', executedAt: ''
    }), undefined, undefined,
    (name, args, localDb, _probe, options) => executeModelToolCallOnServer(name, args, localDb, probe, options));
  const prompt = 'Recall my units and preferences.';
  const run = async () => {
    let response = '';
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false, setHeader() {}, flushHeaders() {},
      write(chunk: string) { response += chunk; },
      end() { this.writableEnded = true; }
    });
    await handler({ body: {
      sessionId: 'dynamic', modelId: 'dynamic-chat', prompt, temperature: 0.3,
      thinkingEnabled: true, reasoningEffort: 'medium', webSearchEnabled: false,
      structuredEnvelope: buildProgrammaticPromptEnvelope({ sessionId: 'dynamic', modelId: 'dynamic-chat', prompt, temperature: 0.3 }),
      messages: [{ id: 'latest', role: 'user', content: prompt }]
    } }, res);
    return response.split('\n').filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)) as Record<string, unknown>);
  };
  const events = await run();
  assert.equal(events.some((event) => event.type === 'error'), false, JSON.stringify(events));
  assert.equal(events.at(-1)?.type, 'done');
  assert.equal(payloads.length, 3, 'model may refine retrieval after the first two independent probes');
  assert.deepEqual(queries, [
    prompt,
    'units',
    'preferences',
    'specific units preference'
  ], 'server recall runs before model-directed refinements');
  assert.equal(new Set(handles).size, 4, 'automatic, concurrent, and later probes must not reuse handles');
  const secondRound = payloads[1].messages as Array<{ role: string; tool_call_id?: string; content: string }>;
  assert.deepEqual(secondRound.filter((message) => message.role === 'tool').map((message) => message.tool_call_id),
    ['probe-units', 'probe-preferences']);
  assert.ok(secondRound.some((message) => message.role === 'tool' && message.content.includes('Evidence: units')));
  const thirdRound = payloads[2].messages as Array<{ role: string; tool_call_id?: string; content: string }>;
  assert.ok(thirdRound.some((message) => message.tool_call_id === 'probe-refined' && message.content.includes('specific units preference')));
  assert.equal(events.filter((event) => event.phase === 'memory_retrieval').length, 4);
  assert.ok(events.some((event) => event.type === 'chunk' && String(event.text).includes('recalled units')));
  directAnswer = true;
  payloads.length = 0;
  queries.length = 0;
  const direct = await run();
  assert.equal(direct.at(-1)?.type, 'done');
  assert.equal(payloads.length, 1);
  assert.deepEqual(queries, [prompt], 'automatic server recall still runs when archived context exists');
  repeatProbe = true;
  payloads.length = 0;
  queries.length = 0;
  const repeated = await run();
  assert.ok(repeated.some((event) => event.type === 'error' && String(event.error).includes('repeated tool calls')));
  assert.equal(repeated.some((event) => event.type === 'done'), false, 'a repeated probe must not produce an empty successful answer');
  assert.deepEqual(queries, [prompt, 'units'], 'automatic recall is separate from the repeated model tool call');
});
