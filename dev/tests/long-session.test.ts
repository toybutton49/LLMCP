import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LLMCPOrchestrator } from '../../src/orchestrators';
import { buildChatContextPayload } from '../../src/hooks/modelLoadCommand';
import { OctoVectorDatabase } from '../../src/utils/memory/octoVectorDatabase';

import type { WorkspaceMessage } from '../../src/data/seedData';
import { ensureLocalDb, normalizeMemoryEmbeddingConfig, saveLocalDb } from '../../server/db/localDatabase';
import { getLlamaCppLoadOptions, getMaxCpuThreads, normalizeModelConfigs } from '../../server/db/modelConfigs';

test('long chat sends Nomic-retrieved memory without reinjecting archived history', async () => {
  const orch = new LLMCPOrchestrator();
  const fresh = orch.storageOrchestrator.createFreshInstallSnapshot();
  const session = fresh.sessions[0];
  const messages: WorkspaceMessage[] = Array.from({ length: 100 }, (_, i) => ({
    id: `message-${i}`,
    sessionId: session.id,
    role: i % 2 ? 'assistant' : 'user',
    content: i === 40
      ? 'The quartz nebula blueprint is stored in the indigo observatory.'
      : `Conversation turn ${i} about unrelated project details.`
  }));
  const turn = await orch.orchestrateTurn({
    rawPrompt: 'Where is the quartz nebula blueprint stored?',
    session,
    messages,
    memories: [{
      id: 'memory-1', key: 'Answer style', fact: 'Use concise answers.',
      category: 'constraint', isActive: true
    }],
    activeProviderId: 'llamacpp',
    activeModelId: 'test-model',
    probedMemoryContext: 'Relevant historical turn: the quartz nebula blueprint is stored in the indigo observatory.',
    skipLocalMemoryProbe: true
  });
  const payload = buildChatContextPayload(turn);
  assert.ok(!payload.preparedSystemPrompt.toLowerCase().includes('persona'));
  assert.ok(payload.preparedSystemPrompt.includes('Use concise answers.'));
  assert.ok(!payload.preparedSystemPrompt.includes('Quartz nebula blueprint reference'));
  assert.ok(!payload.preparedSystemPrompt.includes('quartz.txt'));
  assert.equal(payload.preparedSystemPrompt.includes('Preserved Context Summary'), false);
  assert.equal(payload.preparedSystemPrompt.includes('Conversation turn 0 about unrelated project details.'), false);
  assert.ok(payload.preparedSystemPrompt.includes('stored in the indigo observatory'));
  assert.ok(payload.messages.length <= 40);
  assert.equal(payload.messages.at(-1)?.content, 'Where is the quartz nebula blueprint stored?');
  assert.ok(payload.history.some((message) => message.content.includes('turn 99')));

  assert.ok(payload.history.length < messages.length, 'Only the model context is trimmed');
  assert.equal(messages.length, 100, 'Original chat history remains intact for the UI');
});

test('memory embedding settings normalize batch size and default to 768 dimensions', () => {
  assert.equal(normalizeMemoryEmbeddingConfig({}).embeddingModel, '');
  assert.equal(normalizeMemoryEmbeddingConfig({}).embeddingDimensions, 768);
  assert.equal(
    normalizeMemoryEmbeddingConfig({ embeddingModel: 'selected-embedding.gguf' }).embeddingModel,
    'selected-embedding.gguf'
  );
  assert.equal(normalizeMemoryEmbeddingConfig({ embeddingBatchSize: 32 }).embeddingBatchSize, 512);
  assert.deepEqual(
    Object.keys(normalizeMemoryEmbeddingConfig({ chunkOverlap: 0 } as Record<string, unknown>)).sort(),
    ['embeddingBatchSize', 'embeddingDimensions', 'embeddingModel', 'hybridDenseWeight', 'minScore', 'normalizeEmbeddings']
  );
});

test('model runtime settings are bounded and converted for JIT chat loading', () => {
  const config = normalizeModelConfigs({
    'test-model.gguf': {
      contextSize: 50000,
      gpuLayers: 'auto',
      flashAttention: false,
      threads: 100
    }
  })['test-model.gguf'];
  assert.deepEqual(config, {
    contextSize: 32768,
    gpuLayers: 'auto',
    flashAttention: false,
    threads: Math.min(100, getMaxCpuThreads())
  });
  assert.deepEqual(getLlamaCppLoadOptions(config), {
    contextSize: 32768,
    gpuLayers: -1,
    threads: Math.min(100, getMaxCpuThreads()),
    flashAttention: false
  });
});

test('long chat reserves generation space and rejects a prompt that cannot fit', async () => {
  const orch = new LLMCPOrchestrator();
  const session = orch.storageOrchestrator.createFreshInstallSnapshot().sessions[0];
  const boundedTurn = await orch.orchestrateTurn({
    session,
    rawPrompt: 'What is 2 + 2?',
    messages: [],
    memories: [],
    activeProviderId: 'llamacpp',
    activeModelId: 'test',
    maxContextTokens: 4096,
    maxTokens: 4096
  });
  assert.equal(boundedTurn.assembledContext.tokenBudget.isBudgetExceeded, false);
  assert.ok(boundedTurn.inferencePayload.body.max_tokens >= 64);
  assert.ok(boundedTurn.inferencePayload.body.max_tokens < 4096);
  assert.ok(
    boundedTurn.assembledContext.tokenBudget.totalAssembledTokens +
    boundedTurn.inferencePayload.body.max_tokens + 500 <= 4096
  );
  const options = {
    session, memories: [],
    activeProviderId: 'llamacpp' as const, activeModelId: 'test',
    maxContextTokens: 4096, maxTokens: 1024
  };
  const result = await orch.orchestrateTurn({
    ...options, rawPrompt: 'Continue the discussion.',
    messages: Array.from({ length: 60 }, (_, i) => ({
      id: `m-${i}`, role: i % 2 ? 'assistant' as const : 'user' as const,
      content: `Previous discussion ${i} ${'details '.repeat(100)}`
    }))
  });
  assert.ok(result.assembledContext.tokenBudget.headroomTokens >= 1024);
  assert.equal(result.assembledContext.composedSystemPrompt.includes('Preserved Context Summary'), false);
  assert.equal(result.assembledContext.composedSystemPrompt.includes('Previous discussion 0 '), false);
  await assert.rejects(orch.orchestrateTurn({
    ...options, rawPrompt: 'x'.repeat(20000), messages: []
  }), (error: unknown) => error instanceof Error && error.message.includes('exceed the estimated context window'));
});

test('vector synchronization forgets removed conversation records and keeps deactivated directives', () => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'long-session-vectors-'));
  try {
    const db = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
    const fresh = new LLMCPOrchestrator().storageOrchestrator.createFreshInstallSnapshot();
    const session = fresh.sessions[0];
    const message: WorkspaceMessage = {
      id: 'message-1', sessionId: session.id, role: 'user', content: 'A uniquely saved conversation turn.'
    };
    const memory = {
      id: 'memory-1', key: 'Rule', fact: 'Always use the unique directive.',
      category: 'constraint' as const, isActive: true
    };
    db.syncFromStores({
      sessions: [session], messagesBySession: { [session.id]: [message] },
      memories: [memory], persist: false
    });

    db.embedAndWrite({
      sourceKey: `tool:${session.id}:legacy`, recordType: 'conversation_turn', role: 'tool',
      sessionId: session.id, title: 'Legacy tool', text: 'Old tool result contents.'
    });
    assert.equal(db.getAllRecords().length, 3);
    db.syncFromStores({
      sessions: [session], messagesBySession: { [session.id]: [] },
      memories: [{ ...memory, isActive: false }], persist: false
    });
    const afterTurnDelete = db.getAllRecords();
    assert.equal(afterTurnDelete.some((record) => record.sourceKey === `turn:${session.id}:message-1`), false);
    const keptTool = afterTurnDelete.find((record) => record.sourceKey === `tool:${session.id}:legacy`);
    const keptDirective = afterTurnDelete.find((record) => record.sourceKey === 'memory:memory-1');
    assert.ok(keptTool, 'a tool record stays while its chat still exists');
    assert.equal(keptTool.sourceActive, true);
    assert.ok(keptDirective, 'a deactivated directive that still exists is not treated as a deleted chat');
    assert.equal(keptDirective.sourceActive, false);

    db.syncFromStores({
      sessions: [], messagesBySession: {},
      memories: [{ ...memory, isActive: false }], persist: false
    });
    const afterChatDelete = db.getAllRecords();
    assert.equal(afterChatDelete.some((record) => record.sourceKey === `tool:${session.id}:legacy`), false);
    assert.equal(afterChatDelete.find((record) => record.sourceKey === 'memory:memory-1')?.sourceActive, false);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('corrupt or unsupported workspace database is reported without resetting it', () => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'long-session-db-'));
  const dbPath = path.join(dir, 'workspace.json');
  const previous = process.env.LOCAL_DB_PATH;
  try {
    process.env.LOCAL_DB_PATH = dbPath;
    for (const contents of ['{broken', '{"schemaVersion":8,"sessions":[{"id":"keep"}]}']) {
      fs.writeFileSync(dbPath, contents);
      assert.throws(() => ensureLocalDb(), (error: unknown) =>
        error instanceof Error && error.message.includes('Failed to load local database'));
      assert.equal(fs.readFileSync(dbPath, 'utf8'), contents);
    }
    fs.unlinkSync(dbPath);
    const db = ensureLocalDb();
    const blockedPath = path.join(dir, 'directory.json');
    fs.mkdirSync(blockedPath);
    db.engineSettings.databaseFilePath = blockedPath;
    assert.throws(() => saveLocalDb(db), (error: unknown) =>
      error instanceof Error && error.message.includes('Failed to persist local database'));
  } finally {
    if (previous === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previous;
    fs.rmSync(dir, { recursive: true });
  }
});
