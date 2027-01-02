import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_SESSIONS, type WorkspaceMessage } from '../../src/data/seedData';
import { OctoVectorDatabase, octoVectorDb } from '../../src/utils/memory/octoVectorDatabase';
import { createCuid } from '../../src/utils/memory/cuid';
import { MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { probeOctoMemoryWithModel } from '../../server/llamacpp/octoMemoryRetrieval';
import type { EmbeddingModel } from '../../server/llamacpp/embeddingRetrieval';
import type { MemoryRetrievalHit } from '../../src/utils/memory/memoryVectorIndex';

const MODEL: EmbeddingModel = {
  fileName: 'nomic-embed-text-v1.5.Q8_0.gguf',
  fullPath: 'models/nomic-embed-text-v1.5.Q8_0.gguf',
  revision: 'forget-chat-test'
};

function makeSession(id: string, title: string) {
  return { ...INITIAL_SESSIONS[0], id, title };
}

function makeMessage(sessionId: string, id: string, content: string): WorkspaceMessage {
  return { id, sessionId, role: 'user', content, timestamp: '2026-01-01T00:00:00.000Z' };
}

function recordTexts(database: OctoVectorDatabase): string[] {
  return database.getAllRecords().map((record) => record.text);
}

async function probeRecords(database: OctoVectorDatabase, query: string, t: TestContext) {
  t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
  t.mock.method(octoVectorDb, 'updateNeuralEmbeddings', () => 0);
  return probeOctoMemoryWithModel(
    { query, minCosineScore: 0, maxTokens: 500, topK: 8 },
    MODEL,
    4,
    32,
    {
      search: async (request) => request.documents.map((document) => ({
        chunkId: `${document.id}_c0`,
        docId: document.id,
        docTitle: document.title,
        category: 'test',
        chunkIndex: 0,
        text: document.content,
        similarityScore: 0.9
      })) as MemoryRetrievalHit[]
    }
  );
}

test('deleting one chat forgets only that chat, keeps the other chat searchable, and does not resurrect on a later sync', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'forget-one-chat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  const deleted = makeSession('chat-delete', 'Delete me');
  const kept = makeSession('chat-keep', 'Keep me');
  const memory = {
    id: 'directive-keep', cuid: createCuid(), key: 'Locker', fact: 'The spare key is in locker 19.',
    category: 'project' as const, isActive: true, createdAt: '2026-01-01T00:00:00.000Z'
  };
  const deletedTurn = makeMessage(deleted.id, 'gone-1', 'The deleted vault code is CRIMSON-9182 and must not stay searchable.');
  const keptTurn = makeMessage(kept.id, 'keep-1', 'The surviving archive phrase is AMBER-4410 and must remain searchable.');
  const longTurn = makeMessage(
    deleted.id,
    'gone-long',
    'Earlier deleted background. '.repeat(180) + 'The chunked deleted tail is CRIMSON-9182.'
  );

  database.syncFromStores({
    sessions: [deleted, kept],
    messagesBySession: {
      [deleted.id]: [deletedTurn, longTurn],
      [kept.id]: [keptTurn]
    },
    memories: [memory]
  });
  database.embedAndWrite({
    sourceKey: `tool:${deleted.id}:legacy`,
    recordType: 'conversation_turn',
    role: 'tool',
    sessionId: deleted.id,
    title: 'Deleted tool',
    text: 'Deleted chat tool output CRIMSON-9182.'
  });
  database.embedAndWrite({
    sourceKey: `tool:${kept.id}:legacy`,
    recordType: 'conversation_turn',
    role: 'tool',
    sessionId: kept.id,
    title: 'Kept tool',
    text: 'Kept chat tool output AMBER-4410.'
  });
  database.persistToDisk();

  const keptTurnRecord = database.getAllRecords().find((record) => record.sourceKey === `turn:${kept.id}:keep-1`);
  const keptDirective = database.getAllRecords().find((record) => record.sourceKey === 'memory:directive-keep');
  assert.ok(keptTurnRecord && keptDirective);
  assert.ok(database.getAllRecords().some((record) => record.sourceKey.startsWith(`turn:${deleted.id}:gone-long:chunk:`)));

  database.syncFromStores({
    sessions: [kept],
    messagesBySession: { [kept.id]: [keptTurn] },
    memories: [memory]
  });

  const afterDelete = new OctoVectorDatabase({ filePath }).getAllRecords();
  assert.equal(afterDelete.some((record) => record.sessionId === deleted.id), false, 'deleted chat records must leave disk');
  assert.equal(afterDelete.some((record) => record.text.includes('CRIMSON-9182')), false, 'deleted chat text must not remain on disk');
  assert.equal(afterDelete.some((record) => record.sourceKey.startsWith(`turn:${deleted.id}:`)), false);
  assert.equal(afterDelete.some((record) => record.sourceKey === `tool:${deleted.id}:legacy`), false);
  const survivingTurn = afterDelete.find((record) => record.sourceKey === `turn:${kept.id}:keep-1`);
  const survivingTool = afterDelete.find((record) => record.sourceKey === `tool:${kept.id}:legacy`);
  const survivingDirective = afterDelete.find((record) => record.sourceKey === 'memory:directive-keep');
  assert.equal(survivingTurn?.cuid, keptTurnRecord.cuid, 'surviving chat CUIDs stay stable');
  assert.ok(survivingTool, 'the other chat tool record survives');
  assert.equal(survivingDirective?.cuid, keptDirective.cuid);
  assert.equal(survivingDirective?.sourceActive, true);

  const search = await probeRecords(database, 'vault archive phrase', t);
  assert.equal(search.hits.some((hit) => hit.text.includes('CRIMSON-9182')), false, 'probe cannot return deleted chat text');
  assert.equal(search.formattedContext.includes('CRIMSON-9182'), false);
  assert.ok(search.hits.some((hit) => hit.text.includes('AMBER-4410')), 'the other chat remains searchable');

  database.syncFromStores({
    sessions: [kept],
    messagesBySession: { [kept.id]: [keptTurn] },
    memories: [memory]
  });
  const afterLaterSync = new OctoVectorDatabase({ filePath }).getAllRecords();
  assert.equal(afterLaterSync.some((record) => record.text.includes('CRIMSON-9182')), false, 'a later sync must not resurrect deleted records');
  assert.ok(afterLaterSync.some((record) => record.sourceKey === `turn:${kept.id}:keep-1`));
});

test('already-orphaned deleted-chat records are removed on the next live vector sync', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'forget-orphaned-chat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const writer = new OctoVectorDatabase({ filePath });
  const gone = makeSession('chat-orphan', 'Orphaned chat');
  const kept = makeSession('chat-still-here', 'Still here');
  writer.syncFromStores({
    sessions: [gone, kept],
    messagesBySession: {
      [gone.id]: [makeMessage(gone.id, 'orphan-1', 'The orphaned deleted chat still holds COBALT-2201.')],
      [kept.id]: [makeMessage(kept.id, 'live-1', 'The remaining chat still holds JADE-3302.')]
    }
  });
  writer.embedAndWrite({
    sourceKey: `tool:${gone.id}:orphan-tool`,
    recordType: 'conversation_turn',
    role: 'tool',
    sessionId: gone.id,
    title: 'Orphan tool',
    text: 'Orphaned tool output COBALT-2201.'
  });
  writer.persistToDisk();

  const leftover = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { records: Array<Record<string, unknown>> };
  for (const record of leftover.records) {
    if (record.sessionId === gone.id) record.sourceActive = false;
  }
  fs.writeFileSync(filePath, JSON.stringify(leftover, null, 2));

  const database = new OctoVectorDatabase({ filePath });
  assert.ok(database.getAllRecords().some((record) => record.text.includes('COBALT-2201')), 'the leftover orphan starts on disk');
  database.syncFromStores({
    sessions: [kept],
    messagesBySession: { [kept.id]: [makeMessage(kept.id, 'live-1', 'The remaining chat still holds JADE-3302.')] }
  });
  const afterSync = new OctoVectorDatabase({ filePath }).getAllRecords();
  assert.equal(afterSync.some((record) => record.text.includes('COBALT-2201')), false, 'orphaned deleted-chat records must be forgotten on sync');
  assert.ok(afterSync.some((record) => record.text.includes('JADE-3302')));
});

test('workspace reset forgets cleared chat records and a later sync does not restore them', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'forget-reset-chats-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  const session = makeSession('chat-reset', 'Reset chat');
  const memory = {
    id: 'reset-directive', key: 'Reset rule', fact: 'Keep this saved directive distinct from chat turns.',
    category: 'constraint' as const, isActive: true
  };
  database.syncFromStores({
    sessions: [session],
    messagesBySession: { [session.id]: [makeMessage(session.id, 'reset-1', 'Reset chat text QUARTZ-5505 must not stay searchable.')] },
    memories: [memory]
  });
  assert.ok(recordTexts(database).some((text) => text.includes('QUARTZ-5505')));

  const fresh = makeSession('chat-fresh', 'New Chat');
  database.syncFromStores({
    sessions: [fresh],
    messagesBySession: { [fresh.id]: [] },
    memories: []
  });
  const afterReset = new OctoVectorDatabase({ filePath }).getAllRecords();
  assert.equal(afterReset.some((record) => record.text.includes('QUARTZ-5505')), false, 'workspace reset must not leave chat records on disk');
  const leftoverDirective = afterReset.find((record) => record.sourceKey === 'memory:reset-directive');
  if (leftoverDirective) assert.equal(leftoverDirective.sourceActive, false);

  database.syncFromStores({
    sessions: [fresh],
    messagesBySession: { [fresh.id]: [] },
    memories: []
  });
  assert.equal(
    new OctoVectorDatabase({ filePath }).getAllRecords().some((record) => record.text.includes('QUARTZ-5505')),
    false,
    'a later reset sync must not resurrect cleared chat records'
  );
});

test('a deactivated directive that still exists is not treated as a deleted chat', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'forget-deactivated-directive-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
  const session = makeSession('chat-live', 'Live chat');
  const memory = {
    id: 'directive-live', cuid: createCuid(), key: 'Quiet rule',
    fact: 'The hidden locker combination is ONYX-7707.',
    category: 'project' as const, isActive: true
  };
  database.syncFromStores({
    sessions: [session],
    messagesBySession: { [session.id]: [makeMessage(session.id, 'live-1', 'This live chat still holds PEARL-8808.')] },
    memories: [memory]
  });
  const original = database.getAllRecords().find((record) => record.sourceKey === 'memory:directive-live');
  assert.ok(original);

  database.syncFromStores({
    sessions: [session],
    messagesBySession: { [session.id]: [makeMessage(session.id, 'live-1', 'This live chat still holds PEARL-8808.')] },
    memories: [{ ...memory, isActive: false }]
  });
  const deactivated = database.getAllRecords().find((record) => record.sourceKey === 'memory:directive-live');
  assert.ok(deactivated, 'a deactivated directive that still exists stays stored');
  assert.equal(deactivated.sourceActive, false);
  assert.equal(deactivated.cuid, original.cuid);
  assert.ok(database.getAllRecords().some((record) => record.text.includes('PEARL-8808')));

  const search = await probeRecords(database, 'locker combination live chat', t);
  assert.equal(search.hits.some((hit) => hit.text.includes('ONYX-7707')), false, 'inactive directives stay out of active retrieval');
  assert.ok(search.hits.some((hit) => hit.text.includes('PEARL-8808')));
});

test('edited source text updates the existing surviving record and keeps its CUID', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'forget-edit-surviving-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
  const session = makeSession('chat-edit', 'Edited chat');
  database.syncFromStores({
    sessions: [session],
    messagesBySession: { [session.id]: [makeMessage(session.id, 'edit-1', 'The original surviving phrase is TOPAZ-1010.')] }
  });
  const original = database.getAllRecords().find((record) => record.sourceKey === `turn:${session.id}:edit-1`);
  assert.ok(original);
  database.syncFromStores({
    sessions: [session],
    messagesBySession: { [session.id]: [makeMessage(session.id, 'edit-1', 'The edited surviving phrase is TOPAZ-2020.')] }
  });
  const updated = database.getAllRecords().find((record) => record.sourceKey === `turn:${session.id}:edit-1`);
  assert.equal(updated?.cuid, original.cuid);
  assert.equal(updated?.text.includes('TOPAZ-2020'), true);
  assert.equal(updated?.text.includes('TOPAZ-1010'), false);
  assert.ok(updated!.text.length <= MEMORY_PROBE_DEFAULTS.maxEmbeddedRecordChars);
});
