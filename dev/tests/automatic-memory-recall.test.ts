import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DEFAULT_BRANDING } from '../../src/data/seedData';
import { MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { buildProgrammaticPromptEnvelope } from '../../src/utils/structuredChatEnvelope';
import { normalizeMemoryEmbeddingConfig, normalizeUiState, type LocalDatabaseSchema } from '../../server/db/localDatabase';
import { createChatHandler } from '../../server/routes/chatRoutes';
import { buildAutomaticMemoryQuery, hasAutomaticMemoryCandidates } from '../../server/llamacpp/automaticMemoryRecall';
import { ggufFixture } from './gguf-fixture';

test('automatic recall queries archived chat before the small model answers', async (t) => {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const models = fs.mkdtempSync(path.join(root, 'automatic-memory-'));
  const previousModels = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = models;
  fs.writeFileSync(path.join(models, 'small-chat.gguf'), ggufFixture());
  fs.writeFileSync(
    path.join(models, 'nomic-embed-text-v1.5.Q8_0.gguf'),
    ggufFixture('nomic-bert', true)
  );
  t.after(() => {
    if (previousModels === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previousModels;
    fs.rmSync(models, { recursive: true, force: true });
  });

  const db: LocalDatabaseSchema = {
    schemaVersion: 9,
    uiState: normalizeUiState({ activeSessionId: 'current' }),
    engineSettings: {
      activeProviderId: 'llamacpp',
      activeModelId: 'small-chat',
      llamaCppBaseUrl: 'http://127.0.0.1:8080',
      defaultTemperature: 0.3,
      topP: 0.9,
      maxTokens: 256,
      repeatPenalty: 1.1,
      modelConfigs: {
        'small-chat': { contextSize: 4096, gpuLayers: 8, flashAttention: true, threads: 2 }
      },
      customGgufModels: [],
      preferredLocalPort: 3000,
      branding: DEFAULT_BRANDING
    },
    memoryEmbeddingConfig: normalizeMemoryEmbeddingConfig({
      embeddingModel: 'nomic-embed-text-v1.5.Q8_0.gguf'
    }),
    sessions: [
      { id: 'introduction', title: 'Introduction of Nate', providerId: 'llamacpp', modelId: 'small-chat',
        temperature: 0.3, enabledPluginIds: [], updatedAt: '2026-01-01T00:00:00.000Z', messageCount: 2 },
      { id: 'current', title: 'Identity recall', providerId: 'llamacpp', modelId: 'small-chat',
        temperature: 0.3, enabledPluginIds: [], updatedAt: '2026-01-02T00:00:00.000Z', messageCount: 1 }
    ],
    messagesBySession: {
      introduction: [
        { id: 'name', sessionId: 'introduction', role: 'user', content: 'My name is Nate.',
          createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'welcome', sessionId: 'introduction', role: 'assistant', content: 'It is nice to meet you, Nate.',
          createdAt: '2026-01-01T00:00:01.000Z' }
      ],
      current: []
    },
    memories: []
  };

  const activeIds = new Set(['question']);
  assert.equal(hasAutomaticMemoryCandidates(db, 'current', activeIds), true);
  assert.equal(
    hasAutomaticMemoryCandidates(
      { messagesBySession: { current: [{ id: 'old' }, { id: 'hot' }] } } as never,
      'current',
      new Set(['hot'])
    ),
    true,
    'token- or turn-evicted messages from the current session require automatic recall'
  );
  const identityQuery = buildAutomaticMemoryQuery('What is my name?');
  assert.ok(identityQuery.includes('"my name is ..."'));
  assert.ok(identityQuery.includes('Prefer direct user statements'));

  let recallOptions: {
    query: string;
    topK: number;
    maxTokens?: number;
    currentSessionId?: string;
    activeMessageIds?: string[];
  } | undefined;
  const payloads: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/tokenize')) return Response.json({}, { status: 404 });
    const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    payloads.push(payload);
    return new Response(
      'data: {"choices":[{"delta":{"content":"Your name is Nate."}}]}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    );
  });

  const handler = createChatHandler(
    () => db,
    async (modelId, ttlSeconds = 1800) => ({
      success: true,
      modelId,
      modelPath: path.join(models, 'small-chat.gguf'),
      ttlSeconds,
      command: '',
      executedAt: ''
    }),
    undefined,
    undefined,
    async (name, args, _localDb, _probe, options) => {
      assert.equal(name, 'memory_probe', 'the preflight performs server-owned memory retrieval');
      recallOptions = {
        query: String(args.query),
        topK: Number(args.topK),
        maxTokens: options?.memoryProbeMaxTokens,
        currentSessionId: options?.currentSessionId,
        activeMessageIds: options?.activeMessageIds
      };
      return {
        pluginId: 'memory_probe',
        pluginName: 'Memory Probe',
        inputSummary: `Automatic recall: "${identityQuery}"`,
        outputSummary:
          'The user previously stated: [M1 | Turn from "Introduction of Nate" (user) | 2026-01-01 | relevance 0.94]\nMy name is Nate.',
        durationMs: 1,
        memoryProbe: {
          query: identityQuery,
          scope: 'all',
          searchedRecords: 2,
          totalIndexedRecords: 2,
          hits: 1,
          references: [{ handle: 'M1', cuid: 'cuid-name', title: 'Introduction of Nate' }]
        }
      };
    }
  );

  let response = '';
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false,
    setHeader() {},
    flushHeaders() {},
    write(chunk: string) { response += chunk; },
    end() { this.writableEnded = true; }
  });
  await handler({
    body: {
      sessionId: 'current',
      modelId: 'small-chat',
      prompt: 'What is my name?',
      structuredEnvelope: buildProgrammaticPromptEnvelope({
        sessionId: 'current',
        modelId: 'small-chat',
        prompt: 'What is my name?',
        temperature: 0.3
      }),
      messages: [{ id: 'question', role: 'user', content: 'What is my name?' }],
      temperature: 0.3,
      thinkingEnabled: true,
      reasoningEffort: 'medium',
      webSearchEnabled: false
    }
  }, res);

  assert.deepEqual(recallOptions, {
    query: identityQuery,
    topK: MEMORY_PROBE_DEFAULTS.automaticTopK,
    maxTokens: MEMORY_PROBE_DEFAULTS.automaticMaxTokens,
    currentSessionId: 'current',
    activeMessageIds: []
  });
  assert.equal(payloads.length, 1);
  const systemPrompt = (payloads[0].messages as Array<{ role: string; content: string }>)[0].content;
  assert.ok(systemPrompt.includes('Retrieved Memory Context'));
  assert.ok(systemPrompt.includes('My name is Nate.'));
  assert.ok(response.includes('Your name is Nate.'));
  assert.ok(response.includes('"phase":"memory_retrieval"'));
});
