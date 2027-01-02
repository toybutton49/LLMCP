import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getNeuralEmbeddingHash, octoVectorDb, OctoVectorDatabase } from '../../src/utils/memory/octoVectorDatabase';
import { isCuid, createCuid } from '../../src/utils/memory/cuid';
import { VECTOR_DB_FILE_VERSION, VECTOR_RECORD_KEYS, VectorSchemaError } from '../../src/utils/memory/octoVectorSchema';
import { MEMORY_EMBEDDING_DEFAULTS, MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { INITIAL_SESSIONS, type WorkspaceMessage } from '../../src/data/seedData';

import {
  type EmbeddingSearchOptions,
  type EmbeddingModel
} from '../../server/llamacpp/embeddingRetrieval';
import { probeOctoMemoryWithModel } from '../../server/llamacpp/octoMemoryRetrieval';
import type { MemoryRetrievalHit } from '../../src/utils/memory/memoryVectorIndex';

test('long conversation turns retain their tail in bounded vector records with stable CUIDs', (t) => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'long-vector-turn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
  const session = { ...INITIAL_SESSIONS[0], id: 'long-session' };
  const message: WorkspaceMessage = {
    id: 'long-message', sessionId: session.id, role: 'user',
    content: 'Earlier background text. '.repeat(180) + 'The final recall code is SILVER-492.',
    timestamp: new Date().toISOString(), tokenCount: 1000
  };
  const stores = { sessions: [session], messagesBySession: { [session.id]: [message] } };
  database.syncFromStores(stores);
  const records = database.getAllRecords();
  assert.ok(records.some((record) => record.text.includes('SILVER-492')));
  assert.ok(records.every((record) => record.text.length <= MEMORY_PROBE_DEFAULTS.maxEmbeddedRecordChars));
  const cuids = records.map((record) => record.cuid);
  assert.equal(new Set(cuids).size, records.length);
  database.syncFromStores(stores);
  assert.deepEqual(database.getAllRecords().map((record) => record.cuid), cuids);
});

test('conversation turns are stored with an importance rating that ranks directives above small talk', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'turn-importance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  const session = { ...INITIAL_SESSIONS[0], id: 'importance-session' };
  const at = new Date().toISOString();
  const messages: WorkspaceMessage[] = [
    { id: 'rule', sessionId: session.id, role: 'user', content: 'Never deploy to production on Fridays, that is a hard rule.', timestamp: at },
    { id: 'chat', sessionId: session.id, role: 'assistant', content: 'Sounds good, happy to chat about the weather today.', timestamp: at }
  ];
  database.syncFromStores({ sessions: [session], messagesBySession: { [session.id]: messages } });
  const reloaded = new OctoVectorDatabase({ filePath }).getAllRecords();
  const rule = reloaded.find((record) => record.sourceKey.endsWith(':rule'));
  const chat = reloaded.find((record) => record.sourceKey.endsWith(':chat'));
  assert.ok(rule && chat);
  assert.equal(typeof rule.importance, 'number');
  assert.equal(typeof chat.importance, 'number');
  assert.ok(rule.importance! > chat.importance!);
});

test('archived turns stored before importance rating are rated on load without losing their vectors', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'turn-importance-backfill-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const session = { ...INITIAL_SESSIONS[0], id: 'deleted-session' };
  const at = new Date().toISOString();
  const messages: WorkspaceMessage[] = [
    { id: 'rule', sessionId: session.id, role: 'user', content: 'Never deploy to production on Fridays, that is a hard rule.', timestamp: at },
    { id: 'chat', sessionId: session.id, role: 'assistant', content: 'Sounds good, happy to chat about the weather today.', timestamp: at }
  ];
  const writer = new OctoVectorDatabase({ filePath });
  writer.syncFromStores({ sessions: [session], messagesBySession: { [session.id]: messages } });

  // Simulate records written by an older build: no importance rating, but a cached Nomic vector.
  const file = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const vector = Array.from({ length: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions }, (_, i) => (i === 0 ? 1 : 0));
  for (const record of file.records) {
    record.importance = null;
    record.embeddingVector = vector;
    record.embeddingModel = 'nomic-embed-text-v1.5.Q8_0.gguf';
    record.embeddingRevision = 'test-revision';
    record.embeddingHash = getNeuralEmbeddingHash(record);
    record.embeddingNormalized = true;
  }
  fs.writeFileSync(filePath, JSON.stringify(file));

  const loaded = new OctoVectorDatabase({ filePath });
  loaded.persistToDisk();
  const reloaded = new OctoVectorDatabase({ filePath }).getAllRecords();
  const rule = reloaded.find((record) => record.sourceKey.endsWith(':rule'));
  const chat = reloaded.find((record) => record.sourceKey.endsWith(':chat'));
  assert.ok(rule && chat);
  assert.equal(rule.sourceActive, true, 'remaining chat turns stay active while the chat still exists');
  assert.equal(typeof rule.importance, 'number', 'unrated archived turns must be rated');
  assert.equal(typeof chat.importance, 'number', 'unrated archived turns must be rated');
  assert.ok(rule.importance! > chat.importance!);
  for (const record of [rule, chat]) {
    assert.deepEqual(record.embeddingVector, vector, 'rating must not discard the cached Nomic vector');
    assert.equal(record.embeddingHash, getNeuralEmbeddingHash(record));
  }
});

test('vectorized memory CUID survives write, upsert, reload, and neural probe', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-memory-cuid-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  const firstWrite = database.embedAndWrite({
    sourceKey: 'memory:cuid-roundtrip',
    recordType: 'memory_directive',
    title: 'CUID round trip',
    text: 'Keep the memory record identifiable across indexing and probes.'
  });
  assert.ok(firstWrite);
  assert.ok(isCuid(firstWrite.cuid));

  const updated = database.embedAndWrite({
    sourceKey: firstWrite.sourceKey,
    recordType: 'memory_directive',
    title: 'CUID round trip',
    text: 'Keep the updated memory record identifiable across indexing and probes.'
  });
  assert.ok(updated);
  assert.equal(updated.cuid, firstWrite.cuid, 'updating the same source preserves its CUID');

  database.persistToDisk();
  const reloaded = new OctoVectorDatabase({ filePath });
  const persistedRecord = reloaded.getAllRecords()[0];
  assert.equal(persistedRecord.cuid, firstWrite.cuid);
  assert.equal(persistedRecord.text, updated.text);
  t.mock.method(octoVectorDb, 'getAllRecords', () => [persistedRecord]);
  t.mock.method(octoVectorDb, 'updateNeuralEmbeddings', (
    model: string,
    revision: string,
    embeddings: Array<{ sourceKey: string; vector: number[] }>,
    normalized: boolean | undefined
  ) => database.updateNeuralEmbeddings(model, revision, embeddings, normalized));

  const model: EmbeddingModel = {
    fileName: 'nomic-embed-text-v1.5.Q8_0.gguf',
    fullPath: 'models/nomic-embed-text-v1.5.Q8_0.gguf',
    revision: 'model-revision'
  };
  const retriever = {
    search: async (options: EmbeddingSearchOptions, selectedModel: EmbeddingModel) => {
      assert.equal(selectedModel.fileName, model.fileName);
      assert.equal(options.documents[0].id, firstWrite.cuid);
      options.onIndexedVectors?.([{ docId: firstWrite.cuid, vector: [1, 0, 0, 0] }]);
      return [{
        chunkId: `${firstWrite.cuid}_c0`,
        docId: firstWrite.cuid,
        docTitle: 'CUID round trip',
        category: 'test',
        chunkIndex: 0,
        text: updated.text,
        similarityScore: 0.9
      }] as MemoryRetrievalHit[];
    }
  };

  const result = await probeOctoMemoryWithModel({
    query: 'Which memory record should stay identifiable?',
    scope: 'memories',
    topK: 1
  }, model, 4, 32, retriever);
  assert.equal(result.hits[0].cuid, firstWrite.cuid);

  const persistedAfterProbe = new OctoVectorDatabase({ filePath }).getAllRecords()[0];
  assert.equal(persistedAfterProbe.cuid, firstWrite.cuid);
  assert.equal(persistedAfterProbe.embeddingModel, model.fileName);
  assert.equal(persistedAfterProbe.embeddingVector?.length, 4);
});

test('the probe hands the model short record handles instead of cUIDs and maps each handle back to its cUID', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'probe-handles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
  const codename = database.embedAndWrite({
    sourceKey: 'turn:s1:a', recordType: 'conversation_turn', role: 'user', sessionId: 's1', sessionTitle: 'Launch planning',
    title: 'Launch planning (User)', text: 'My project codename is BLUE HERON and the budget is $48,250.'
  });
  const engineer = database.embedAndWrite({
    sourceKey: 'turn:s1:b', recordType: 'conversation_turn', role: 'user', sessionId: 's1', sessionTitle: 'Launch planning',
    title: 'Launch planning (User)', text: 'The lead engineer on BLUE HERON is Priya Natarajan.'
  });
  assert.ok(codename && engineer);
  t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
  t.mock.method(octoVectorDb, 'updateNeuralEmbeddings', () => 0);
  const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic.gguf', revision: 'r' };
  const retriever = {
    search: async () => [codename, engineer].map((record, index) => ({
      chunkId: `${record.cuid}_c0`, docId: record.cuid, docTitle: record.title, category: 'user',
      chunkIndex: 0, text: record.text, similarityScore: 0.9 - index * 0.1
    })) as MemoryRetrievalHit[]
  };

  const result = await probeOctoMemoryWithModel({ query: 'BLUE HERON project facts', scope: 'conversations', topK: 2, handleStart: 3 },
    model, 4, 32, retriever);
  assert.equal(result.formattedContext.includes(codename.cuid), false, 'raw cUIDs never reach the model');
  assert.equal(result.formattedContext.includes(engineer.cuid), false, 'raw cUIDs never reach the model');
  assert.ok(result.formattedContext.includes('[M3 '), 'handles continue from handleStart');
  assert.ok(result.formattedContext.includes('[M4 '));
  assert.ok(result.formattedContext.indexOf('BLUE HERON and the budget') > result.formattedContext.indexOf('[M3 '));
  assert.deepEqual(result.references.map((ref) => [ref.handle, ref.cuid]), [['M3', codename.cuid], ['M4', engineer.cuid]]);
  assert.equal(result.references[0].title, 'Launch planning (User)');
});
test('a memory\'s vector file is readable JSON, retains its cUID, and skips unchanged syncs', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-memory-sync-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  const memory = {
    id: 'mem_1', cuid: createCuid(), key: 'Coffee', fact: 'The user takes oat milk in coffee.',
    category: 'preference' as const, isActive: true
  };
  database.syncFromStores({ memories: [memory] });
  assert.equal(database.getAllRecords()[0].cuid, memory.cuid);

  const writtenAt = fs.statSync(filePath).mtimeMs;
  await new Promise((resolve) => setTimeout(resolve, 25));
  database.syncFromStores({ memories: [memory] });
  assert.equal(fs.statSync(filePath).mtimeMs, writtenAt, 'an unchanged sync must not rewrite the vector file');
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.equal(raw, JSON.stringify(JSON.parse(raw), null, 2), 'vector files use the same two-space indentation as workspace databases');

  database.syncFromStores({ memories: [{ ...memory, fact: 'The user takes black coffee.' }] });
  assert.ok(fs.statSync(filePath).mtimeMs > writtenAt, 'a changed memory is persisted');
});

test('legacy v1 vector files migrate to Nomic-only current-schema records and text edits clear stale embeddings', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-legacy-migration-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const legacyVector = new Array<number>(384).fill(0.05);
  const embedded = {
    cuid: createCuid(), sourceKey: 'memory:embedded', recordType: 'memory_directive', originRole: 'persistent_rule',
    title: 'Coffee', text: 'The user takes oat milk in coffee.',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
  };
  const plain = {
    cuid: createCuid(), sourceKey: 'turn:s1:m1', recordType: 'conversation_turn', originRole: 'user', role: 'user',
    sessionId: 's1', title: 'Chat (User)', text: 'We talked about the garden irrigation schedule.',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
  };
  const nomicFields = {
    embeddingVector: [0.6, 0.8], embeddingModel: 'nomic-embed-text-v1.5.Q8_0.gguf', embeddingRevision: 'rev-1',
    embeddingHash: getNeuralEmbeddingHash({ title: embedded.title, originRole: 'persistent_rule', text: embedded.text }),
    embeddingNormalized: true
  };
  fs.writeFileSync(filePath, JSON.stringify({
    version: 1, model: 'deterministic-384', dimensions: 384, updatedAt: '2026-01-01T00:00:00.000Z',
    records: [
      { ...embedded, ...nomicFields, vector: legacyVector, dimensions: 384, model: 'deterministic-384' },
      { ...plain, vector: legacyVector, dimensions: 384, model: 'deterministic-384' }
    ]
  }));

  const database = new OctoVectorDatabase({ filePath });
  const loaded = new Map(database.getAllRecords().map((record) => [record.sourceKey, record]));
  assert.equal(loaded.size, 2);
  assert.equal(loaded.get(embedded.sourceKey)?.cuid, embedded.cuid);
  assert.equal(loaded.get(plain.sourceKey)?.cuid, plain.cuid);
  assert.deepEqual(loaded.get(embedded.sourceKey)?.embeddingVector, nomicFields.embeddingVector);
  assert.equal(loaded.get(embedded.sourceKey)?.embeddingHash, nomicFields.embeddingHash);
  assert.equal(loaded.get(plain.sourceKey)?.embeddingVector, undefined);
  for (const record of loaded.values()) {
    for (const legacyKey of ['vector', 'model', 'dimensions']) {
      assert.equal(Object.hasOwn(record, legacyKey), false, `legacy ${legacyKey} field is dropped on load`);
    }
  }

  database.persistToDisk();
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.equal(raw, JSON.stringify(JSON.parse(raw), null, 2), 'legacy vector files are indented when persisted');
  assert.equal(raw.includes('deterministic'), false, 'no deterministic model string is persisted');
  const persisted = JSON.parse(raw) as Record<string, unknown> & { records: Array<Record<string, unknown>> };
  assert.equal(persisted.version, VECTOR_DB_FILE_VERSION);
  assert.equal(persisted.embeddingModel, nomicFields.embeddingModel);
  assert.equal(persisted.dimensions, 2);
  assert.equal(Object.hasOwn(persisted, 'model'), false);
  assert.equal(persisted.records.length, 2);
  for (const record of persisted.records) {
    assert.equal(Object.hasOwn(record, 'vector'), false);
    assert.equal(Object.hasOwn(record, 'model'), false);
    assert.equal(Object.hasOwn(record, 'dimensions'), false);
  }
  const reloaded = new OctoVectorDatabase({ filePath }).getAllRecords()
    .find((record) => record.sourceKey === embedded.sourceKey);
  assert.equal(reloaded?.cuid, embedded.cuid);
  assert.deepEqual(reloaded?.embeddingVector, nomicFields.embeddingVector);

  const sameText = database.embedAndWrite({
    sourceKey: embedded.sourceKey, recordType: 'memory_directive', title: embedded.title, text: embedded.text
  });
  assert.equal(sameText?.cuid, embedded.cuid, 'an unchanged directive keeps its cUID');
  assert.deepEqual(sameText?.embeddingVector, nomicFields.embeddingVector, 'metadata-only updates keep the Nomic embedding');

  const changed = database.embedAndWrite({
    sourceKey: embedded.sourceKey, recordType: 'memory_directive', title: embedded.title,
    text: 'The user now takes black coffee.'
  });
  assert.ok(changed);
  assert.equal(changed.cuid, embedded.cuid);
  assert.equal(changed.text, 'The user now takes black coffee.');
  for (const field of ['embeddingVector', 'embeddingModel', 'embeddingRevision', 'embeddingHash', 'embeddingNormalized']) {
    assert.equal(Object.hasOwn(changed, field), false, `changed text clears ${field} so Nomic re-embeds it`);
  }
  assert.equal(Object.hasOwn(changed, 'vector'), false);
});

test('deleting a chat forgets its turn records while a deactivated directive that still exists stays stored', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-forget-chat-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  const memory = {
    id: 'm-keep', key: 'Locker', fact: 'The spare key is in locker 19.', category: 'project' as const, isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  const messages = {
    s1: [{ id: 'u1', role: 'user', content: 'Remember the warehouse code VIOLET-7342 for later.', timestamp: '2026-01-01T00:00:00.000Z' }]
  };
  database.syncFromStores({ memories: [memory], messagesBySession: messages as never, sessions: [] });
  assert.equal(database.getAllRecords().length, 2);

  // Chat deleted and memory deactivated: the turn is forgotten; the still-existing directive stays inactive.
  database.syncFromStores({ memories: [{ ...memory, isActive: false }], messagesBySession: {}, sessions: [] });
  const afterDelete = new OctoVectorDatabase({ filePath }).getAllRecords();
  assert.equal(afterDelete.some((record) => record.sourceKey === 'turn:s1:u1'), false, 'deleted chat turns must leave the vector store');
  assert.equal(afterDelete.some((record) => record.text.includes('VIOLET-7342')), false, 'deleted chat text must not remain on disk');
  const directive = afterDelete.find((record) => record.sourceKey === 'memory:m-keep');
  assert.ok(directive, 'a deactivated directive that still exists is kept');
  assert.equal(directive.sourceActive, false);
  assert.equal(afterDelete.length, 1);

  // Re-activating the directive restores the same record and cUID.
  database.syncFromStores({ memories: [memory], sessions: [] });
  const reattached = database.getAllRecords().find((record) => record.sourceKey === 'memory:m-keep');
  assert.equal(reattached?.sourceActive, true);
  assert.equal(reattached?.cuid, directive.cuid);

  for (const method of ['clear', 'delete', 'deleteRecord', 'remove', 'removeRecord', 'prune']) {
    assert.equal(typeof (database as unknown as Record<string, unknown>)[method], 'undefined', `no ${method} API exists`);
  }
});

test('vector database file has a fixed key structure, defaults to 768 dimensions, and rejects foreign fields', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-schema-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  database.embedAndWrite({ sourceKey: 'memory:a', recordType: 'memory_directive', title: 'A', text: 'First fact to keep.' });
  database.embedAndWrite({ sourceKey: 'turn:s:1', recordType: 'conversation_turn', role: 'user', sessionId: 's', title: 'B', text: 'Second turn to keep.' });
  database.persistToDisk();

  const persisted = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown> & { records: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(persisted), ['version', 'embeddingModel', 'dimensions', 'updatedAt', 'records']);
  assert.equal(persisted.dimensions, 768);
  assert.equal(MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions, 768);
  for (const record of persisted.records) {
    assert.deepEqual(Object.keys(record), [...VECTOR_RECORD_KEYS], 'every record carries the identical key set');
  }

  const tampered = structuredClone(persisted);
  (tampered.records[0] as Record<string, unknown>).injected = 'x';
  fs.writeFileSync(filePath, JSON.stringify(tampered));
  assert.throws(() => new OctoVectorDatabase({ filePath }).getAllRecords(), /outside the schema: injected/);

  const wrongType = structuredClone(persisted);
  (wrongType.records[0] as Record<string, unknown>).sourceActive = 'yes';
  fs.writeFileSync(filePath, JSON.stringify(wrongType));
  assert.throws(() => new OctoVectorDatabase({ filePath }).getAllRecords(), /sourceActive/);

  const extraHeader = { ...persisted, notes: 'x' };
  fs.writeFileSync(filePath, JSON.stringify(extraHeader));
  assert.throws(() => new OctoVectorDatabase({ filePath }).getAllRecords(), VectorSchemaError);

  // Mutable data: the same structure accepts edited values.
  const edited = structuredClone(persisted);
  (edited.records[0] as Record<string, unknown>).text = 'Edited fact value.';
  fs.writeFileSync(filePath, JSON.stringify(edited));
  assert.equal(new OctoVectorDatabase({ filePath }).getAllRecords()[0].text, 'Edited fact value.');
});