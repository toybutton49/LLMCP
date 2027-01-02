import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { EmbeddingModel } from '../../server/llamacpp/embeddingRetrieval';
import { probeOctoMemoryWithModel } from '../../server/llamacpp/octoMemoryRetrieval';
import { OctoVectorDatabase, octoVectorDb } from '../../src/utils/memory/octoVectorDatabase';
import type { VectorDbRecord } from '../../src/utils/memory/octoVectorTypes';
import type { MemoryRetrievalHit } from '../../src/utils/memory/memoryVectorIndex';

import { buildProgrammaticPromptEnvelope } from '../../src/utils/structuredChatEnvelope';
import { parseChatPromptRequest } from '../../server/routes/chatPromptRequest';

test('chat requests reject client-supplied memory payloads and ignore removed document payloads', () => {
  const prompt = 'Keep memory active.';
  const structuredEnvelope = buildProgrammaticPromptEnvelope({
    sessionId: 'session-1',
    modelId: 'local-model',
    prompt
  });
  const request = {
    sessionId: 'session-1',
    modelId: 'local-model',
    prompt,
    structuredEnvelope,
    messages: [{ role: 'user', content: prompt }],
    temperature: structuredEnvelope.temperature,
    thinkingEnabled: structuredEnvelope.thinkingEnabled,
    reasoningEffort: structuredEnvelope.reasoningEffort
  };
  assert.equal(parseChatPromptRequest(request).sessionId, 'session-1');
  for (const field of ['memoryEnabled', 'memoryContext', 'probedMemoryContext', 'skipMemoryProbe', 'memories']) {
    assert.throws(() => parseChatPromptRequest({ ...request, [field]: false }), /cannot include client-supplied memory context/);
  }
  const withLegacyDocs = parseChatPromptRequest({ ...request, ragDocuments: [{ content: 'ignored' }], vaultFiles: [] });
  assert.equal('ragDocuments' in withLegacyDocs, false);
  assert.equal('vaultFiles' in withLegacyDocs, false);
});

test('neural memory context respects its token budget for an oversized first hit', async (t) => {
  const record: VectorDbRecord = {
    cuid: 'c1abcde12345',
    sourceKey: 'memory:oversized',
    recordType: 'memory_directive',
    originRole: 'persistent_rule',
    title: 'Large rule',
    text: 'Important rule content',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sourceActive: true
  };
  t.mock.method(octoVectorDb, 'getAllRecords', () => [record]);
  const model: EmbeddingModel = {
    fileName: 'nomic-embed-text-v1.5.Q8_0.gguf',
    fullPath: 'models/nomic-embed-text-v1.5.Q8_0.gguf',
    revision: 'model-revision'
  };
  const result = await probeOctoMemoryWithModel({
    query: 'important rule',
    minCosineScore: 0,
    maxTokens: 1
  }, model, 768, 512, {
    search: async () => [{
      chunkId: 'c1abcde12345_c0',
      docId: record.cuid,
      docTitle: record.title,
      category: 'test',
      chunkIndex: 0,
      text: record.text,
      similarityScore: 0.9
    }] as MemoryRetrievalHit[]
  });

  assert.equal(result.hits.length, 1);
  assert.equal(result.formattedContext, '');
  assert.equal(result.estimatedTokens, 0);
});

test('an oversized memory hit does not prevent a smaller relevant hit from fitting', async (t) => {
    const now = new Date().toISOString();
    const records: VectorDbRecord[] = [
      { cuid: 'c1abcde12345', sourceKey: 'memory:large', recordType: 'memory_directive', originRole: 'persistent_rule',
        title: 'Large', text: 'Long content. '.repeat(200), sourceActive: true, createdAt: now, updatedAt: now },
      { cuid: 'c1abcde67890', sourceKey: 'memory:small', recordType: 'memory_directive', originRole: 'persistent_rule',
        title: 'Small', text: 'The archive code is SILVER-492.', sourceActive: true, createdAt: now, updatedAt: now }
    ];
    t.mock.method(octoVectorDb, 'getAllRecords', () => records);
    const result = await probeOctoMemoryWithModel({ query: 'archive code', minCosineScore: 0, maxTokens: 100, topK: 2 },
      { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic-embed-text-v1.5.Q8_0.gguf', revision: 'test' },
      768, 512, { search: async () => records.map((record, index) => ({
        chunkId: `${record.cuid}_c0`, docId: record.cuid, docTitle: record.title,
        category: 'test', chunkIndex: 0, text: record.text, similarityScore: 0.95 - index * 0.05
      })) });
    assert.ok(result.formattedContext.includes('SILVER-492'));
    assert.ok(result.estimatedTokens <= 100);
});

test('tight recall budgets return ranked evidence instead of dividing every hit into an unusable fragment', async (t) => {
  const now = new Date().toISOString();
  const records: VectorDbRecord[] = Array.from({ length: 5 }, (_, i) => ({
    cuid: `c1fragment${i}`, sourceKey: `memory:fragment-${i}`, recordType: 'memory_directive',
    originRole: 'persistent_rule', title: `Observatory engineering calibration specification ${i}`,
    text: i === 0 ? 'Original calibration code is cobalt-orchid-731.' : 'Unrelated engineering log '.repeat(30),
    createdAt: now, updatedAt: now, sourceActive: true
  }));
  t.mock.method(octoVectorDb, 'getAllRecords', () => records);
  const result = await probeOctoMemoryWithModel({
    query: 'original calibration code', minCosineScore: 0, maxTokens: 100, topK: 5
  }, { fileName: 'nomic-embed-test.gguf', fullPath: 'unused', revision: 'r1' }, 768, 512, {
    search: async () => records.map((record, i) => ({
      chunkId: `${record.cuid}_c0`, docId: record.cuid, docTitle: record.title,
      category: 'test', chunkIndex: 0, text: record.text, similarityScore: 0.99 - i * 0.05
    }))
  });
  assert.ok(result.formattedContext.includes('cobalt-orchid-731'));
  assert.ok(result.references.some((reference) => reference.cuid === records[0].cuid));
  assert.ok(result.estimatedTokens <= 100);
});

test('a strong semantic hit prunes the weak tail instead of filling topK with unrelated records', async (t) => {
  const now = new Date().toISOString();
  const records: VectorDbRecord[] = ['Strong launch codename is Sapphire Harbor.',
    'Unrelated CSV parser discussion.', 'Unrelated UI architecture discussion.'].map((text, i) => ({
      cuid: `c1relative${i}`, sourceKey: `memory:relative-${i}`, recordType: 'memory_directive',
      originRole: 'persistent_rule', title: `Record ${i}`, text, createdAt: now, updatedAt: now, sourceActive: true
    }));
  t.mock.method(octoVectorDb, 'getAllRecords', () => records);
  const result = await probeOctoMemoryWithModel({
    query: 'launch codename', minCosineScore: 0, maxTokens: 500, topK: 8
  }, { fileName: 'nomic-embed-test.gguf', fullPath: 'unused', revision: 'r1' }, 768, 512, {
    search: async () => [
      { chunkId: 'strong_c0', docId: records[0].cuid, docTitle: records[0].title, category: 'test', chunkIndex: 0, text: records[0].text, similarityScore: 0.9 },
      { chunkId: 'weak_csv_c0', docId: records[1].cuid, docTitle: records[1].title, category: 'test', chunkIndex: 0, text: records[1].text, similarityScore: 0.4 },
      { chunkId: 'weak_ui_c0', docId: records[2].cuid, docTitle: records[2].title, category: 'test', chunkIndex: 0, text: records[2].text, similarityScore: 0.35 }
    ]
  });
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].cuid, records[0].cuid);
});

test('inactive conversation records, including deleted-chat turns, stay out of memory search', async (t) => {
  const now = new Date().toISOString();
  const records: VectorDbRecord[] = [
    { cuid: 'c1abcde12345', sourceKey: 'turn:current:message', recordType: 'conversation_turn',
      originRole: 'user', title: 'Current', text: 'The revised archive code is SILVER-492.',
      sourceActive: true, createdAt: now, updatedAt: now },
    { cuid: 'c1abcde67890', sourceKey: 'turn:current:message:chunk:1', recordType: 'conversation_turn',
      originRole: 'user', title: 'Superseded', text: 'The obsolete archive code was BRONZE-100.',
      sourceActive: false, createdAt: now, updatedAt: now },
    { cuid: 'c1abcde98765', sourceKey: 'turn:deleted:message:chunk:1', recordType: 'conversation_turn',
      originRole: 'user', title: 'Archived', text: 'The deleted chat contains COPPER-234.',
      sourceActive: false, createdAt: now, updatedAt: now }
  ];
  t.mock.method(octoVectorDb, 'getAllRecords', () => records);
  const result = await probeOctoMemoryWithModel({ query: 'archive code', minCosineScore: 0, maxTokens: 500 },
    { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic-embed-text-v1.5.Q8_0.gguf', revision: 'test' },
    768, 512, { search: async (request) => request.documents.map((document) => ({
      chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.title,
      category: 'test', chunkIndex: 0, text: document.content, similarityScore: 0.9
    })) });
  assert.ok(result.formattedContext.includes('SILVER-492'));
  assert.ok(!result.formattedContext.includes('COPPER-234'), 'a deleted chat turn must not remain searchable');
  assert.ok(!result.formattedContext.includes('BRONZE-100'));
});

test('stale embedding snapshots do not overwrite changed vector records', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-stale-embedding-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
  const original = database.embedAndWrite({
    sourceKey: 'memory:mutable',
    recordType: 'memory_directive',
    title: 'Mutable rule',
    text: 'Original content for embedding.'
  });
  assert.ok(original);
  database.embedAndWrite({
    sourceKey: 'memory:mutable',
    recordType: 'memory_directive',
    title: 'Mutable rule',
    text: 'Updated content after the embedding request began.'
  });

  const updated = database.updateNeuralEmbeddings('nomic-embed.gguf', 'revision-1', [{
    sourceKey: 'memory:mutable',
    vector: [1, 0],
    expectedHash: 'hash-from-the-old-record-snapshot'
  }]);

  assert.equal(updated, 0);
  assert.equal(database.getAllRecords()[0].embeddingVector, undefined);
});
