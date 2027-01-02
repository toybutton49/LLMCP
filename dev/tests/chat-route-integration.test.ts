import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Socket } from 'node:net';
import { DEFAULT_BRANDING } from '../../src/data/seedData';
import { normalizeMemoryEmbeddingConfig, normalizeUiState, type LocalDatabaseSchema } from '../../server/db/localDatabase';
import { createChatHandler } from '../../server/routes/chatRoutes';
import { describeMemoryProbeStatus, executeModelToolCallOnServer } from '../../server/routes/chatToolEnricher';
import type { ContextOffloadStatus } from '../../server/llamacpp/contextOffloadManager';
import { getSysContextMetadata } from '../../src/tools/plugins/systemContextTool';
import { octoVectorDb } from '../../src/utils/memory/octoVectorDatabase';
import { LLMCPOrchestrator } from '../../src/orchestrators';
import { buildChatContextPayload } from '../../src/hooks/modelLoadCommand';
import { buildProgrammaticPromptEnvelope } from '../../src/utils/structuredChatEnvelope';
import { ggufFixture } from './gguf-fixture';
test('chat route streams a tool round followed by the model answer', async (t) => {
  const testRoot = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(testRoot, { recursive: true });
  const modelDir = fs.mkdtempSync(path.join(testRoot, 'chat-route-models-'));
  const modelFile = path.join(modelDir, 'chat-route-test.gguf');
  const embeddingModelFile = path.join(modelDir, 'nomic-embed-text-v1.5.Q8_0.gguf');
  const previousDbPath = process.env.LOCAL_DB_PATH;
  const previousModelsDir = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = path.relative(process.cwd(), modelDir);
  fs.writeFileSync(modelFile, ggufFixture());
  fs.writeFileSync(embeddingModelFile, ggufFixture('nomic-bert', true));
  t.after(() => {
    if (previousDbPath === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previousDbPath;
    if (previousModelsDir === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previousModelsDir;
    fs.rmSync(modelDir, { recursive: true, force: true });
  });
  const db: LocalDatabaseSchema = {
    schemaVersion: 9,
    engineSettings: {
      activeProviderId: 'llamacpp',
      activeModelId: 'chat-route-test',
      llamaCppBaseUrl: 'http://127.0.0.1:8080',
      defaultTemperature: 0.3,
      topP: 0.9,
      maxTokens: 512,
      repeatPenalty: 1.1,
      modelConfigs: {
        'chat-route-test': {
          contextSize: 4096,
          gpuLayers: 6,
          flashAttention: true,
          threads: 4
        }
      },
      customGgufModels: [],
      preferredLocalPort: 3000,
      branding: DEFAULT_BRANDING,
      databaseFilePath: path.join(modelDir, 'test-db.json')
    },
    memoryEmbeddingConfig: normalizeMemoryEmbeddingConfig({ embeddingModel: path.basename(embeddingModelFile) }),
    sessions: [],
    messagesBySession: {},
    memories: [],
    uiState: normalizeUiState(null)
  };
  const memoryProbeCalls: Array<{ query: string; scope?: string; topK?: number; maxTokens?: number; currentSessionId?: string; activeMessageIds?: string[] }> = [];
  const fakeProbe: NonNullable<Parameters<typeof executeModelToolCallOnServer>[3]> =
    async (_localDb, options) => {
      memoryProbeCalls.push({ query: options.query, scope: options.scope, topK: options.topK, maxTokens: options.maxTokens,
        ...(options.currentSessionId ? { currentSessionId: options.currentSessionId, activeMessageIds: options.activeMessageIds } : {}) });
      return {
        query: options.query,
        queryCuid: 'cuid_query_test',
        model: 'nomic-embed-text-v1.5.Q8_0.gguf',
        dimensions: 768,
        totalIndexedRecords: 1,
        searchedRecords: 1,
        hits: [{
          cuid: 'cuid_memory_test',
          sourceKey: 'memory:mem-test',
          recordType: 'memory_directive',
          originRole: 'persistent_rule',
          title: 'Workspace rule',
          text: 'Keep context local.', cosineScore: 0.91,
          hybridScore: 1.14, createdAt: new Date(0).toISOString()
        }],
        formattedContext: '[M1 | Directive "Workspace rule" | 1970-01-01 | relevance 1.14]\nKeep context local.',
        references: [{ handle: 'M1', cuid: 'cuid_memory_test', title: 'Workspace rule', recordType: 'memory_directive', cosineScore: 0.91 }],
        estimatedTokens: 10,
        durationMs: 2
      };
    };
  const probeArgs = { query: 'saved workspace rules', scope: 'memories', topK: 2 };
  const previousProbeLimit = process.env.MEMORY_PROBE_MAX_TOKENS;
  process.env.MEMORY_PROBE_MAX_TOKENS = '900';
  let memoryInvocation: Awaited<ReturnType<typeof executeModelToolCallOnServer>>;
  try {
    memoryInvocation = await executeModelToolCallOnServer('memory_probe', probeArgs, db, fakeProbe);
    await executeModelToolCallOnServer('memory_probe', probeArgs, db, fakeProbe, { memoryProbeMaxTokens: 321 });
    await executeModelToolCallOnServer('memory_probe', probeArgs, db, fakeProbe,
      { currentSessionId: 'sess-live', activeMessageIds: ['m-hot-1', 'm-hot-2'] });
  } finally {
    if (previousProbeLimit === undefined) delete process.env.MEMORY_PROBE_MAX_TOKENS;
    else process.env.MEMORY_PROBE_MAX_TOKENS = previousProbeLimit;
  }
  assert.deepEqual(memoryProbeCalls, [
    { query: 'saved workspace rules', scope: 'memories', topK: 2, maxTokens: 900 },
    { query: 'saved workspace rules', scope: 'memories', topK: 2, maxTokens: 321 },
    { query: 'saved workspace rules', scope: 'memories', topK: 2, maxTokens: 900, currentSessionId: 'sess-live', activeMessageIds: ['m-hot-1', 'm-hot-2'] }
  ], 'the configured probe limit, the per-round context budget, and the hot-window exclusion all reach the probe');
  assert.ok(memoryInvocation.outputSummary.includes('nomic-embed-text-v1.5.Q8_0.gguf'));
  assert.ok(memoryInvocation.outputSummary.includes('[M1 | Directive'), 'the model sees the record by its short handle');
  assert.ok(memoryInvocation.outputSummary.includes('Synthesize the requested answer now'),
    'a successful probe tells the model to answer instead of starting an unbounded recall loop');
  assert.equal(memoryInvocation.outputSummary.includes('cuid_memory_test'), false, 'the raw cUID stays out of the model context');
  assert.deepEqual(memoryInvocation.memoryProbe?.references, [{ handle: 'M1', cuid: 'cuid_memory_test', title: 'Workspace rule' }], 'handle-to-cUID map');
  assert.ok(memoryInvocation.outputSummary.includes('Keep context local.'));
  const emptyScope = await executeModelToolCallOnServer('memory_probe', probeArgs, db, async (_localDb, options) => ({
    query: options.query, queryCuid: 'cuid_query_empty', model: 'nomic-embed-text-v1.5.Q8_0.gguf', dimensions: 768,
    totalIndexedRecords: 12, searchedRecords: 0, hits: [], formattedContext: '', references: [], estimatedTokens: 0, durationMs: 1
  }));
  assert.ok(emptyScope.outputSummary.includes('0 of 12'), 'the model learns how many records the scope actually searched');
  assert.ok(emptyScope.outputSummary.includes('scope "all"'), 'an empty scope points the model at the full memory');
  assert.deepEqual(emptyScope.memoryProbe, { query: 'saved workspace rules', scope: 'all', requestedScope: 'memories', searchedRecords: 0, totalIndexedRecords: 12, hits: 0, references: [] },
    'the route receives structured probe stats for the search that actually ran');
  // A narrowed scope that misses must not hide archived chat turns: the probe widens to all memory.
  const widenCalls: Array<string | undefined> = [];
  const widened = await executeModelToolCallOnServer('memory_probe', { query: 'sulfide peak conductivity', scope: 'memories' }, db,
    async (_localDb, options) => {
      widenCalls.push(options.scope);
      const archived = options.scope === 'memory_context';
      return {
        query: options.query, queryCuid: 'cuid_query_widen', model: 'nomic-embed-text-v1.5.Q8_0.gguf', dimensions: 768,
        totalIndexedRecords: 206, searchedRecords: archived ? 206 : 1,
        hits: archived ? [{
          cuid: 'cuid_archived_turn', sourceKey: 'message:m-3', recordType: 'conversation_turn', originRole: 'assistant_synthesis',
          title: 'Archived turn', text: 'Sulfide peak conductivity 10^-3 S/cm', cosineScore: 0.8, hybridScore: 0.8,
          createdAt: new Date(0).toISOString()
        }] : [],
        formattedContext: archived ? '[M1 | Turn from "Archived" (assistant) | 1970-01-01 | relevance 0.80]\nSulfide peak conductivity 10^-3 S/cm' : '',
        references: archived ? [{ handle: 'M1', cuid: 'cuid_archived_turn', title: 'Archived turn', recordType: 'conversation_turn', cosineScore: 0.8 }] : [],
        estimatedTokens: archived ? 12 : 0, durationMs: 1
      };
    });
  assert.deepEqual(widenCalls, ['memories', 'memory_context'], 'a missed narrow scope retries across all memory');
  assert.ok(widened.outputSummary.includes('Sulfide peak conductivity 10^-3 S/cm'), 'archived chat turns reach the model after widening');
  assert.ok(widened.outputSummary.includes('"memories"') && widened.outputSummary.includes('"all"'),
    'the model is told the scope was widened');
  assert.deepEqual(widened.memoryProbe, { query: 'sulfide peak conductivity', scope: 'all', requestedScope: 'memories', searchedRecords: 206, totalIndexedRecords: 206, hits: 1, references: [{ handle: 'M1', cuid: 'cuid_archived_turn', title: 'Archived turn' }] });
  assert.ok(describeMemoryProbeStatus(widened.memoryProbe!).includes('widened from memories'),
    'the status log reports the widening');
  assert.ok(!describeMemoryProbeStatus(emptyScope.memoryProbe!).includes('retrieved relevant'),
    'a probe with no hits must not be reported as a successful retrieval');
  assert.ok(describeMemoryProbeStatus(memoryInvocation.memoryProbe!).includes('1 of 1'));
  assert.ok(describeMemoryProbeStatus(memoryInvocation.memoryProbe!).includes('"saved workspace rules"'),
    'the probe status shows the query the model sent');
  const budgetLimited = await executeModelToolCallOnServer('memory_probe', probeArgs, db, async (_localDb, options) => ({
    query: options.query, queryCuid: 'cuid_query_budget', model: 'nomic-embed-text-v1.5.Q8_0.gguf', dimensions: 768,
    totalIndexedRecords: 1, searchedRecords: 1, hits: [{
      cuid: 'cuid_budget', sourceKey: 'memory:budget', recordType: 'memory_directive', originRole: 'persistent_rule',
      title: 'Long rule', text: 'A relevant rule', cosineScore: 0.9, hybridScore: 0.9,
      createdAt: new Date(0).toISOString()
    }], formattedContext: '', references: [], estimatedTokens: 0, durationMs: 1
  }));
  assert.ok(budgetLimited.outputSummary.includes('context budget'));
  assert.ok(!budgetLimited.outputSummary.includes('No records met the configured retrieval threshold.'));
  t.mock.method(octoVectorDb, 'syncFromStores', () => ({ indexedCount: 0, totalRecords: 0 }));
  t.mock.method(octoVectorDb, 'embedAndWrite', () => null);
  t.mock.method(octoVectorDb, 'persistToDisk', () => {});
  const payloads: Array<Record<string, unknown>> = [];
  let publishOffloadStatus: ((status: ContextOffloadStatus) => void) | undefined;
  let offloadUnsubscribeCount = 0;
  const offloadManager = {
    subscribeStatus(listener: (status: ContextOffloadStatus) => void) {
      publishOffloadStatus = listener;
      listener({
        state: 'idle',
        thresholdPercent: 90,
        staleRecords: 0,
        indexedRecords: 0,
        lastUpdatedAt: new Date().toISOString()
      });
      return () => { offloadUnsubscribeCount++; };
    }
  };
  let mode: 'tool' | 'file' | 'unauthorized' | 'unreachable' | 'answer' | 'multi-round' | 'narrated-tool' | 'truncated' = 'tool';
  t.mock.method(globalThis, 'fetch', async (url: string | URL | globalThis.Request, init?: RequestInit) => {
    if (String(url).endsWith('/tokenize')) {
      return new Response('not found', { status: 404 });
    }
    payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    publishOffloadStatus?.({
      state: 'indexing',
      thresholdPercent: 90,
      staleRecords: 3,
      indexedRecords: 0,
      lastUpdatedAt: new Date().toISOString()
    });
    publishOffloadStatus?.({
      state: 'idle',
      thresholdPercent: 90,
      staleRecords: 0,
      indexedRecords: 3,
      lastUpdatedAt: new Date().toISOString()
    });
    if (mode === 'unreachable') throw new Error('test inference unavailable');
    if (mode === 'truncated') {
      return new Response('data: {"choices":[{"delta":{"content":"partial answer"}}]}\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    }
    if (mode === 'narrated-tool' && payloads.length === 1) {
      return new Response(
        'data: {"choices":[{"delta":{"content":"I will check the clock."}}]}\n\n' +
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tool-narrated","function":{"name":"system_context","arguments":"{}"}}]}}]}\n\n' +
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n' +
        'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    }
    if (mode === 'narrated-tool') {
      return new Response(
        'data: {"choices":[{"delta":{"content":"The answer."}}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    }
    if (mode === 'multi-round' && payloads.length <= 4) {
      return Response.json({
        usage: { prompt_tokens: 80, completion_tokens: 10 },
        choices: [{ message: {
          reasoning_content: 'Reasoning budget consumed by tool planning. '.repeat(20),
          tool_calls: [{
          id: `tool-${payloads.length}`,
          function: {
            name: 'system_context',
            arguments: JSON.stringify({ section: `round-${payloads.length}` })
          }
        }] } }]
      });
    }
    if ((payloads.length === 1 && mode !== 'answer') || mode === 'unauthorized') {
      return Response.json({
        choices: [{ message: { tool_calls: [{
          id: 'tool-1',
          function: {
            name: mode === 'unauthorized' ? 'unknown_tool' : mode === 'file' ? 'agent_file_ops' : 'system_context',
            arguments: mode === 'file' ? JSON.stringify({ action: 'write', fileName: 'note.txt', content: 'reviewed content' }) : '{}'
          }
        }] } }]
      });
    }
    return new Response(
      'data: {"choices":[{"delta":{"reasoning_content":"Thinking"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"The answer."}}]}\n\n' +
      'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    );
  });
  const req = {
    socket: new Socket(),
    body: {
      sessionId: 'chat-test',
      modelId: 'chat-route-test',
      prompt: 'What time is it?',
      structuredEnvelope: buildProgrammaticPromptEnvelope({
        sessionId: 'chat-test',
        modelId: 'chat-route-test',
        prompt: 'What time is it?',
        temperature: 0.3,
        thinkingEnabled: true,
        reasoningEffort: 'medium',
        enabledTools: ['system_context']
      }),
      messages: [{ role: 'user', content: 'What time is it?' }],
      preparedSystemPrompt: '',
      enabledPluginIds: ['system_context'],
      temperature: 0.3,
      thinkingEnabled: true,
      reasoningEffort: 'medium',
      webSearchEnabled: true,
      forceWebGrounding: false
    }
  };
  let receivedLoadOptions: { contextSize?: number; gpuLayers?: number; threads?: number; flashAttention?: boolean } | undefined;
  let loadCount = 0;
  let failGrounding = true;
  const groundingQueries: string[] = [];
  const handler = createChatHandler(() => db, async (modelId, ttlSeconds = 1800, options) => {
    loadCount++;
    receivedLoadOptions = options;
    return {
      success: true,
      modelId,
      modelPath: modelFile,
      ttlSeconds,
      command: '',
      executedAt: new Date().toISOString()
    };
  }, async (input) => {
    const query = typeof input === 'string' ? input : input.query;
    groundingQueries.push(query);
    if (failGrounding) throw new Error('Built-in web grounding failed: simulated network error');
    return {
      pluginId: 'web_search',
      outputSummary: 'Current verified result.',
      searchQuery: query,
      formattedContext: '[Web Source: Current Example (https://example.com)]\nCurrent verified result.',
      passages: [{
        id: 'current-result',
        title: 'Current Example',
        url: 'https://example.com',
        excerpt: 'Current verified result.',
        score: 0.9
      }],
      durationMs: 1
    };
  }, offloadManager);
  const runTurn = async () => {
    const body = req.body as Record<string, unknown>;
    const currentMessages = body.messages as Array<{ role: string; content: string }>;
    const latestUserPrompt = [...currentMessages].reverse().find((message) => message.role === 'user')?.content || '';
    body.prompt = latestUserPrompt;
    body.structuredEnvelope = buildProgrammaticPromptEnvelope({
      sessionId: String(body.sessionId),
      modelId: String(body.modelId),
      prompt: latestUserPrompt,
      temperature: Number(body.temperature),
      thinkingEnabled: body.thinkingEnabled === true,
      reasoningEffort: body.reasoningEffort === 'low' || body.reasoningEffort === 'high'
        ? body.reasoningEffort
        : 'medium',
      enabledTools: body.enabledPluginIds as string[]
    });
    let response = '';
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      setHeader: () => {},
      flushHeaders: () => {},
      write: (chunk: string) => {
        response += chunk;
      },
      end() { this.writableEnded = true; }
    });
    await handler(req, res);
    return response.split('\n').filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)) as Record<string, unknown>);
  };
  const events = await runTurn();
  assert.deepEqual(receivedLoadOptions, { contextSize: 4096, gpuLayers: 6, threads: 4, flashAttention: true });
  assert.equal(payloads.length, 2);
  assert.ok(events.some((event) => event.type === 'tool'));
  assert.ok(events.some((event) => event.type === 'status' && String(event.message).includes('Nomic is indexing')));
  assert.ok(events.some((event) => event.type === 'status' && String(event.message).includes('indexing completed')));
  assert.ok(offloadUnsubscribeCount > 0, 'chat stream unsubscribes from offload updates when it ends');
  assert.ok(events.some((event) => event.type === 'chunk' && String(event.text).includes('The answer.')));
  assert.ok(events.some((event) => event.type === 'done'));
  assert.ok(!events.some((event) => String(event.message || '').includes('LLMCP runtime uses')));
  const messages = payloads[1].messages as Array<Record<string, unknown>>;
  assert.ok(messages.some((message) => message.role === 'tool' && message.tool_call_id === 'tool-1'));
  payloads.length = 0;
  mode = 'multi-round';
  const multiRoundEvents = await runTurn();
  assert.equal(payloads.length, 5, 'four tool rounds must be followed by a final answer request');
  assert.equal(multiRoundEvents.filter((event) => event.type === 'tool').length, 4);
  assert.ok(multiRoundEvents.some((event) => event.type === 'chunk' && String(event.text).includes('The answer.')));
  const multiRoundBudgets = payloads.map((payload) => Number(payload.max_tokens));
  assert.ok(multiRoundBudgets.slice(1, 4).every((budget, index) => budget <= multiRoundBudgets[index]), `shared response budget: ${multiRoundBudgets.join(', ')}`);
  assert.ok(multiRoundBudgets[1] < multiRoundBudgets[0], 'each tool round reserves room for the eventual final answer');
  assert.ok(multiRoundBudgets[4] <= Number(db.engineSettings.maxTokens) - 40, 'the final answer receives only unspent turn tokens');
  const reasoningBudgets = payloads.map((payload) => Number(payload.reasoning_budget_tokens));
  assert.ok(
    reasoningBudgets.slice(1).every((budget, index) => budget <= reasoningBudgets[index]),
    `each tool round must consume from one shared reasoning budget: ${reasoningBudgets.join(', ')}`
  );
  payloads.length = 0; mode = 'narrated-tool';
  const narratedEvents = await runTurn();
  const indexOf = (match: (event: Record<string, unknown>) => boolean) => narratedEvents.findIndex(match), resetIndex = indexOf((event) => event.type === 'answer_reset');
  const narrationIndex = indexOf((event) => event.type === 'chunk' && String(event.text).includes('I will check the clock.'));
  assert.ok(narrationIndex >= 0 && narrationIndex < resetIndex && resetIndex < indexOf((event) => String(event.text).includes('The answer.'))
    && narratedEvents.filter((event) => event.type === 'answer_reset').length === 1, 'narration streams, then is reset exactly once before the final answer');
  assert.equal(narratedEvents.reduce((text, event) => event.type === 'answer_reset' ? '' : event.type === 'chunk' ? text + String(event.text) : text, ''),
    'The answer.', 'tool rounds are neither glued nor duplicated in the saved reply');
  payloads.length = 0;
  mode = 'file';
  req.body.enabledPluginIds = ['agent_file_ops'];
  const fileTurn = await runTurn();
  assert.ok(!fileTurn.some((event) => event.type === 'file_approval' || event.type === 'vault_file'));
  assert.ok(!fileTurn.some((event) => event.type === 'tool'));
  assert.equal(fs.existsSync(path.join(modelDir, 'repo', 'note.txt')), false, 'the model cannot write files');
  mode = 'unauthorized';
  const unauthorized = await runTurn();
  assert.ok(unauthorized.some((event) =>
    event.type === 'error' && String(event.error).includes('unauthorized tool')
  ));
  assert.ok(!unauthorized.some((event) => event.type === 'tool'));
  mode = 'unreachable';
  const failed = await runTurn();
  assert.ok(failed.some((event) =>
    event.type === 'error' && String(event.error).includes('test inference unavailable')
  ));
  assert.ok(!failed.some((event) => event.type === 'chunk' || event.type === 'done'));
  mode = 'truncated';
  const truncated = await runTurn();
  assert.ok(truncated.some((event) => event.type === 'chunk' && event.text === 'partial answer'));
  assert.ok(truncated.some((event) => event.type === 'error' && String(event.error).includes('completion marker')));
  assert.ok(!truncated.some((event) => event.type === 'done'));
  mode = 'answer';
  req.body.forceWebGrounding = true;
  const loadCountBeforeGrounding = loadCount;
  const failedGrounding = await runTurn();
  assert.ok(failedGrounding.some((event) =>
    event.type === 'error' && String(event.error).includes('Built-in web grounding failed')
  ));
  assert.ok(!failedGrounding.some((event) => event.type === 'chunk' || event.type === 'done'));
  assert.equal(loadCount, loadCountBeforeGrounding);
  req.body.forceWebGrounding = false;
  failGrounding = false;
  req.body.preparedSystemPrompt = 'Old context says it is Saturday.';
  req.body.messages = [{ role: 'user', content: 'What is the latest news today?' }];
  payloads.length = 0;
  const groundingCountBeforeModelDecides = groundingQueries.length;
  const modelDecides = await runTurn();
  const currentClock = getSysContextMetadata();
  assert.equal(groundingQueries.length, groundingCountBeforeModelDecides,
    'the server must not search the web on its own; the model decides when to call web_search');
  assert.ok(!modelDecides.some((event) => event.type === 'tool' || event.phase === 'web_grounding'));
  const offeredTools = (payloads[0].tools as Array<{ function?: { name?: string } }>).map((tool) => tool.function?.name);
  assert.ok(offeredTools.includes('web_search'), 'web_search is offered to the model when web search is on');
  const modelDecidesSystemPrompt = String(
    (payloads[0].messages as Array<Record<string, unknown>>)[0].content
  );
  assert.ok(modelDecidesSystemPrompt.includes('Current Clock & Evidence Priority'));
  assert.ok(modelDecidesSystemPrompt.includes('live web/tool results take precedence'));
  assert.ok(modelDecidesSystemPrompt.includes(currentClock.sys_date));
  assert.ok(!modelDecidesSystemPrompt.includes('Current verified result.'));
  // The model is told the limits the server actually sends, so it can plan an answer that finishes.
  assert.ok(modelDecidesSystemPrompt.includes('# Response Budget'));
  assert.ok(modelDecidesSystemPrompt.includes(`${payloads[0].max_tokens} tokens`));
  assert.ok(modelDecidesSystemPrompt.includes(`${payloads[0].reasoning_budget_tokens} tokens`));
  // An explicit user "Verify with web" request still grounds the turn before the model answers.
  req.body.forceWebGrounding = true;
  req.body.messages = [{ role: 'user', content: "Search the web for tonight's NFL score" }];
  payloads.length = 0;
  const forced = await runTurn();
  req.body.forceWebGrounding = false;
  assert.ok(forced.some((event) => event.type === 'tool'));
  assert.ok(groundingQueries.at(-1)?.includes(currentClock.sys_date) && !groundingQueries.at(-1)?.includes(currentClock.timezone));
  assert.ok(String((payloads[0].messages as Array<Record<string, unknown>>)[0].content).includes('Current verified result.'));
  req.body.preparedSystemPrompt = '';
  req.body.webSearchEnabled = false;
  req.body.enabledPluginIds = [];
  req.body.messages = [{ role: 'user', content: 'What time is it?' }];
  payloads.length = 0;
  const memoryToolAvailable = await runTurn();
  assert.ok(memoryToolAvailable.some((event) => event.type === 'done'));
  const memoryToolSchemas = payloads[0].tools as Array<{ function?: { name?: string } }>;
  assert.deepEqual(memoryToolSchemas.map((tool) => tool.function?.name), ['memory_probe', 'system_context', 'precision_calculator']);
  assert.equal(memoryToolSchemas.some((tool) => tool.function?.name === 'web_search'), false, 'web remains unavailable when disabled');
  db.memoryEmbeddingConfig.embeddingModel = 'missing-nomic-model.gguf';
  payloads.length = 0;
  const missingEmbeddingModel = await runTurn();
  assert.ok(missingEmbeddingModel.some((event) =>
    event.type === 'error' &&
    event.code === 'EMBEDDING_MODEL_UNAVAILABLE' &&
    typeof event.action === 'string' &&
    String(event.error).includes('Required Nomic embedding model is missing or not selected') &&
    String(event.error).includes('missing-nomic-model.gguf')
  ));
  assert.equal(payloads.length, 0, 'chat inference must not run without the required Nomic model');
  db.memoryEmbeddingConfig.embeddingModel = '';
  payloads.length = 0;
  const noSelectedEmbeddingModel = await runTurn();
  assert.ok(noSelectedEmbeddingModel.some((event) =>
    event.type === 'error' &&
    event.code === 'EMBEDDING_MODEL_REQUIRED' &&
    typeof event.action === 'string' &&
    String(event.error).includes('Required Nomic embedding model is missing or not selected')
  ));
  assert.equal(payloads.length, 0, 'chat inference must not run without a selected Nomic model');
  db.memoryEmbeddingConfig.embeddingModel = path.basename(embeddingModelFile);
  payloads.length = 0;
  const loadCountBeforeMissingChatModel = loadCount;
  fs.unlinkSync(modelFile);
  const missingChatModel = await runTurn();
  assert.ok(missingChatModel.some((event) =>
    event.type === 'error' && String(event.error).includes('No GGUF chat model files were found')
  ));
  assert.ok(!missingChatModel.some((event) => event.type === 'chunk' || event.type === 'done'));
  assert.equal(loadCount, loadCountBeforeMissingChatModel);
  fs.writeFileSync(modelFile, ggufFixture());
  db.engineSettings.activeModelId = 'chat-route-test';
  const orch = new LLMCPOrchestrator();
  const session = orch.storageOrchestrator.createFreshInstallSnapshot().sessions[0];
  const turn = await orch.orchestrateTurn({
    rawPrompt: 'Where is the sapphire archive?',
    session,
    messages: Array.from({ length: 60 }, (_, i) => ({
      id: `m-${i}`, role: i % 2 ? 'assistant' : 'user',
      content: `Earlier turn ${i}: sapphire archive context.`
    })),
    memories: (db.memories = [{
      id: 'm', key: 'Rule', fact: 'Use the secret sapphire protocol.',
      category: 'constraint', isActive: true
    }]),
    activeProviderId: 'llamacpp', activeModelId: 'chat-route-test'
  });
  Object.assign(req.body, buildChatContextPayload(turn), { enabledPluginIds: [], thinkingEnabled: true });
  const contextEvents = await runTurn();
  assert.ok(contextEvents.some((event) => event.type === 'done'));
  const sentMessages = payloads[0].messages as Array<{ role: string; content: string }>;
  const system = sentMessages[0].content;
  assert.ok(system.includes('Use the secret sapphire protocol.'));
  assert.ok(!system.includes('quartz') && !system.includes('File Repo'));
  assert.ok(system.includes('Structured Thinking'));
  assert.ok(sentMessages.length > 21, 'server retains prepared history rather than truncating to 20 messages');
  assert.equal(sentMessages.at(-1)?.content, 'Where is the sapphire archive?');
  const offlineSession = { ...session, webSearchEnabled: false };
  const offlineTurn = await orch.orchestrateTurn({
    rawPrompt: 'Continue the offline story.',
    session: offlineSession,
    messages: [{ id: 'm-off-1', role: 'user', content: 'Start the offline story.' }],
    memories: [],
    activeProviderId: 'llamacpp',
    activeModelId: 'chat-route-test'
  });
  assert.equal(offlineTurn.assembledContext.composedSystemPrompt.includes('Current Clock & Evidence Priority'), false);
  assert.equal(offlineTurn.assembledContext.composedSystemPrompt.includes('Authoritative local clock'), false);
  payloads.length = 0;
  Object.assign(req.body, buildChatContextPayload(offlineTurn), {
    enabledPluginIds: [],
    thinkingEnabled: true,
    webSearchEnabled: false
  });
  const offlineEvents = await runTurn();
  assert.ok(offlineEvents.some((event) => event.type === 'done'));
  const offlineSystem = (payloads[0].messages as Array<{ role: string; content: string }>)[0].content;
  assert.equal(offlineSystem.includes('Current Clock & Evidence Priority'), false);
  assert.equal(offlineSystem.includes('Authoritative local clock'), false);
  db.engineSettings.modelTtlSeconds = 60;
  const calls: string[] = [];
  let releaseLoad!: () => void;
  let notifyStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => { notifyStarted = resolve; });
  const heldLoad = new Promise<void>((resolve) => { releaseLoad = resolve; });
  const queuedHandler = createChatHandler(() => db, async (modelId, ttlSeconds = 1800) => {
    calls.push(modelId);
    if (calls.length === 1) {
      notifyStarted();
      await heldLoad;
    }
    return { success: true, modelId, modelPath: modelFile, ttlSeconds, command: '', executedAt: '' };
  });
  const makeResponse = () => Object.assign(new EventEmitter(), {
    writableEnded: false, setHeader: () => {}, flushHeaders: () => {}, write: () => {},
    end() { this.writableEnded = true; }
  });
  const firstResponse = makeResponse();
  const secondResponse = makeResponse();
  const cancelledResponse = makeResponse();
  const turnRequest = (modelId: string) => {
    const sessionId = `queued-${modelId}`;
    const prompt = 'Hi';
    return {
      socket: new Socket(),
      body: {
        sessionId,
        modelId,
        prompt,
        structuredEnvelope: buildProgrammaticPromptEnvelope({
          sessionId,
          modelId,
          prompt,
          temperature: 0.7,
          enabledTools: []
        }),
        ttlSeconds: 1,
        enabledPluginIds: [],
        temperature: 0.7,
        thinkingEnabled: true,
        reasoningEffort: 'medium',
        messages: [{ role: 'user', content: prompt }]
      }
    };
  };
  const firstTurn = queuedHandler(turnRequest('first-model'), firstResponse);
  await firstStarted;
  const secondTurn = queuedHandler(turnRequest('second-model'), secondResponse);
  const cancelledTurn = queuedHandler(turnRequest('cancelled-model'), cancelledResponse);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['first-model']);
  cancelledResponse.emit('close');
  releaseLoad();
  await Promise.all([firstTurn, secondTurn, cancelledTurn]);
  assert.deepEqual(calls, ['first-model', 'second-model']);
  assert.equal(db.engineSettings.modelTtlSeconds, 60, 'turn TTL must not change the global setting');
});
