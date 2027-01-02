import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { octoVectorDb } from '../../src/utils/memory/octoVectorDatabase';
import { OctoVectorDatabase } from '../../src/utils/memory/octoVectorDatabase';
import type { VectorDbRecord } from '../../src/utils/memory/octoVectorTypes';
import type { MemoryRetrievalHit } from '../../src/utils/memory/memoryVectorIndex';


import {
  EmbeddingRetrieval,
  type EmbeddingModel
} from '../../server/llamacpp/embeddingRetrieval';
import type { AuxiliaryLlamaServer } from '../../server/llamacpp/auxiliaryServer';
import { inferProjectScope, probeOctoMemoryWithModel } from '../../server/llamacpp/octoMemoryRetrieval';
import { LLMCPOrchestrator } from '../../src/orchestrators';
import { MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';

test('memory retrieval infers an explicit project scope from saved chat titles', () => {
  assert.equal(
    inferProjectScope('RED COMET thread project timeline and Redis trade-offs', [
      { title: 'Blue Harbor checkpoint', sessionTitle: 'Project BLUE HARBOR' },
      { title: 'Red Comet checkpoint', sessionTitle: 'Project RED COMET' }
    ]),
    'red comet'
  );
  assert.equal(inferProjectScope('general architecture trade-offs', []), null);
});

test('Octo Heart memory probe uses configured neural retrieval and origin weights', async (t) => {
  const records: VectorDbRecord[] = [
    {
      cuid: 'c1abcde12345',
      sourceKey: 'memory:rule',
      recordType: 'memory_directive',
      originRole: 'persistent_rule',
      title: 'Architecture Rule',
      text: 'Keep local embeddings isolated from the reasoning model.',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      sourceActive: true
    },
    {
      cuid: 'c1abcde12346',
      sourceKey: 'turn:session:assistant',
      recordType: 'conversation_turn',
      originRole: 'assistant_synthesis',
      sessionId: 'session',
      sessionTitle: 'Earlier Chat',
      role: 'assistant',
      title: 'Earlier Chat (Assistant)',
      text: 'The current turn uses an assistant summary.',
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      sourceActive: true
    }
  ];
  t.mock.method(octoVectorDb, 'getAllRecords', () => records);
  const model: EmbeddingModel = {
    fileName: 'nomic-embed-text-v1.5.Q8_0.gguf',
    fullPath: 'models/nomic-embed-text-v1.5.Q8_0.gguf',
    revision: 'model-revision'
  };
  let observedDocuments: string[] = [];
  const retriever = {
    search: async (options: { documents: Array<{ id: string }>; dimensions: number }, selectedModel: EmbeddingModel) => {
      assert.equal(selectedModel.fileName, model.fileName);
      assert.equal(options.dimensions, 768);
      observedDocuments = options.documents.map((document) => document.id);
      return options.documents.map((document, index) => ({
        chunkId: `${document.id}_c0`,
        docId: document.id,
        docTitle: document.id,
        category: 'test',
        chunkIndex: 0,
        text: '',
        similarityScore: index === 0 ? 0.5 : 0.5
      })) as MemoryRetrievalHit[];
    }
  };

  const result = await probeOctoMemoryWithModel({
    query: 'Which embedding architecture is active?',
    topK: 2,
    minCosineScore: 0.1
  }, model, 768, 512, retriever);

  assert.deepEqual(observedDocuments, records.map((record) => record.cuid));
  assert.equal(result.model, model.fileName);
  assert.equal(result.dimensions, 768);
  assert.equal(result.hits[0].cuid, records[0].cuid);
  assert.ok(result.hits[0].hybridScore > result.hits[1].hybridScore);
  assert.ok(result.formattedContext.includes('Keep local embeddings isolated'));
});

test('Importance only breaks ties and never outranks a clearly closer semantic match', async (t) => {
  const base = { recordType: 'conversation_turn' as const, originRole: 'assistant_synthesis' as const, role: 'assistant' as const,
    sessionId: 's', sessionTitle: 'Chat', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', sourceActive: true };
  const records: VectorDbRecord[] = [
    { ...base, cuid: 'cstory000001', sourceKey: 'turn:s:story', title: 'Chat (Assistant)', text: 'The dragon roars in the cavern.', importance: 5 },
    { ...base, cuid: 'cfact0000001', sourceKey: 'turn:s:fact', title: 'Chat (Assistant)', text: 'You live in Michigan.', importance: 2 }
  ];
  t.mock.method(octoVectorDb, 'getAllRecords', () => records);
  const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'm.gguf', revision: 'r' };
  const cosine: Record<string, number> = { cstory000001: 0.71, cfact0000001: 0.81 };
  const retriever = {
    search: async (options: { documents: Array<{ id: string }> }) => options.documents.map((document) => ({
      chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.id, category: 'test', chunkIndex: 0, text: '',
      similarityScore: cosine[document.id]
    })) as MemoryRetrievalHit[]
  };
  const result = await probeOctoMemoryWithModel({ query: 'where do I live?', topK: 2, minCosineScore: 0.1 }, model, 768, 512, retriever);
  assert.equal(result.hits[0].cuid, 'cfact0000001');
});

test('Chat context injects probed Nomic memory', async () => {
  const orchestrator = new LLMCPOrchestrator();
  const session = orchestrator.storageOrchestrator.createFreshInstallSnapshot().sessions[0];
  const turn = await orchestrator.orchestrateTurn({
    rawPrompt: 'How does the Octo Heart retrieve context?',
    session,
    messages: [],
    memories: [],
    activeProviderId: 'llamacpp',
    activeModelId: 'test-model',
    probedMemoryContext: 'Relevant previous conversation: the embedder is separate.',
    skipLocalMemoryProbe: true
  });

  assert.ok(turn.assembledContext.composedSystemPrompt.includes('the embedder is separate'));
  assert.equal('ragMatches' in turn.assembledContext, false);
  assert.equal('vaultMatches' in turn.assembledContext, false);
});

test('Embedding retrieval batches document vectors and reuses the indexed vectors', async () => {
  let stopCount = 0;
  const sendPayloads: object[] = [];
  const server: AuxiliaryLlamaServer = {
    baseUrl: 'http://127.0.0.1:12345',
    apiKey: 'test',
    stop: async () => { stopCount++; }
  };
  const retrieval = new EmbeddingRetrieval(
    async () => server,
    async (_server, payload) => {
      sendPayloads.push(payload);
      const input = (payload as { input: string | string[] }).input;
      const inputs = Array.isArray(input) ? input : [input];
      return {
        data: inputs.map((_text, index) => ({ index, embedding: [1, 0, 0, 0] }))
      };
    }
  );
  const model: EmbeddingModel = {
    fileName: 'local-embed.gguf',
    fullPath: 'models/local-embed.gguf',
    revision: '1:1'
  };
  const options = {
    query: 'blue archive',
    documents: [
      { id: 'one', title: 'Blue archive', category: 'test', content: 'blue archive notes' },
      { id: 'two', title: 'Green archive', category: 'test', content: 'green archive notes' }
    ],
    model: model.fileName,
    dimensions: 4,
    batchSize: 2,
    normalize: true,
    chunkSize: 120,
    chunkOverlap: 0,
    topK: 2,
    minScore: 0,
    metric: 'cosine' as const,
    hybridDenseWeight: 0.5
  };
  let indexedCount = 0;
  const first = await retrieval.search({
    ...options,
    onIndexedVectors: (vectors) => { indexedCount = vectors.length; }
  }, model);
  assert.equal(first.length, 2);
  assert.equal(indexedCount, 2);
  assert.equal(sendPayloads.length, 2, 'two document vectors share one batch, followed by one query');
  assert.ok(Array.isArray((sendPayloads[0] as { input: unknown }).input));

  await retrieval.search(options, model);
  assert.equal(sendPayloads.length, 3, 'second query only embeds the new search text');
  assert.equal(stopCount, 2);
});

test('Octo Heart persists model embeddings and their metadata', () => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-neural-test-'));
  try {
    const filePath = path.join(dir, 'vectors.json');
    const database = new OctoVectorDatabase({ filePath });
    const record = database.embedAndWrite({
      sourceKey: 'memory:neural',
      recordType: 'memory_directive',
      title: 'Embedding Model',
      text: 'Use a separate local model for semantic retrieval.'
    });
    assert.ok(record);
    const vector = Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0);
    assert.equal(database.updateNeuralEmbeddings('nomic-embed.gguf', 'revision-1', [{
      sourceKey: record.sourceKey,
      vector
    }]), 1);

    const restored = new OctoVectorDatabase({ filePath });
    const persisted = restored.getAllRecords()[0];
    assert.equal(persisted.embeddingModel, 'nomic-embed.gguf');
    assert.equal(persisted.embeddingRevision, 'revision-1');
    assert.equal(persisted.embeddingVector?.length, 768);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('Archived assistant answers outrank the user questions that asked for them', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-rank-test-'));
  try {
    const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
    const at = '2026-01-01T00:00:00.000Z';
    database.syncFromStores({
      sessions: [{ id: 's1', title: 'Battery research' }] as never,
      messagesBySession: {
        s1: [
          { id: 'q1', role: 'user', content: 'Dig deeper on QuantumScape: what did they announce about their QSE-5 cells and Cobra separator process?', createdAt: at },
          { id: 'a1', role: 'assistant', content: 'QSE-5 Cell Specifications: pouch cell, capacity 5.6 Ah, energy 21.6 Wh at 3.84V nominal. Cobra separator process enables faster production.', createdAt: at },
          { id: 'f1', role: 'user', content: 'My favorite tea is lapsang souchong. What do you think of it?', createdAt: at },
          { id: 'a2', role: 'assistant', content: 'Lapsang souchong is a smoky black tea that pairs well with savory food.', createdAt: at }
        ]
      } as never
    });

    test('A direct identity statement survives stronger generic question matches', async (t) => {
      fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
      const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-identity-rank-test-'));
      try {
        const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
        database.syncFromStores({
          sessions: [
            { id: 'identity', title: 'Introduction of Nate' },
            { id: 'noise', title: 'Unrelated questions' }
          ] as never,
          messagesBySession: {
            identity: [{ id: 'name', role: 'user', content: 'My name is Nate.', createdAt: '2026-01-01T00:00:00.000Z' }],
            noise: [
              { id: 'question', role: 'user', content: 'What is the command name to repair the image?', createdAt: '2026-01-02T00:00:00.000Z' },
              { id: 'other', role: 'user', content: 'What is 10 times 500?', createdAt: '2026-01-02T00:00:00.000Z' }
            ]
          } as never
        });
        const byKey = new Map(database.getAllRecords().map((record) => [record.sourceKey, record]));
        assert.equal(byKey.get('turn:identity:name')?.importance, 3, 'a personal-name statement is high-value recall data');
        const similarities: Record<string, number> = {
          [byKey.get('turn:identity:name')!.cuid]: 0.38,
          [byKey.get('turn:noise:question')!.cuid]: 0.82,
          [byKey.get('turn:noise:other')!.cuid]: 0.66
        };
        t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
        const retriever = {
          search: async (options: { documents: Array<{ id: string }> }) => options.documents.map((document) => ({
            chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.id, category: 'test', chunkIndex: 0,
            text: '', similarityScore: similarities[document.id] ?? 0
          })) as MemoryRetrievalHit[]
        };
        const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic.gguf', revision: 'r1' };
        const result = await probeOctoMemoryWithModel(
          {
            query: 'What is the user personal name? Prior statements "my name is" or "call me".',
            topK: 3,
            minCosineScore: 0.28
          },
          model,
          768,
          512,
          retriever
        );
        assert.ok(result.hits.some((hit) => hit.sourceKey === 'turn:identity:name'),
          'the fixed relative cutoff must not hide the direct identity fact behind generic questions');
      } finally {
        fs.rmSync(dir, { recursive: true });
      }
    });
    const byKey = new Map(database.getAllRecords().map((record) => [record.sourceKey, record]));
    const question = byKey.get('turn:s1:q1')!;
    const fact = byKey.get('turn:s1:f1')!;
    assert.equal(question.importance, 1, 'a turn made only of questions stores no fact and rates lowest');
    assert.ok((fact.importance ?? 0) > 1, 'a turn that states a fact keeps a higher importance even if it also asks something');

    // Similarities observed live from Nomic for "QuantumScape QSE-5 cell capacity and energy".
    const similarity: Record<string, number> = {
      [question.cuid]: 0.694,
      [byKey.get('turn:s1:a1')!.cuid]: 0.832,
      [fact.cuid]: 0.6,
      [byKey.get('turn:s1:a2')!.cuid]: 0.6
    };
    t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
    const retriever = {
      search: async (options: { documents: Array<{ id: string }> }) => options.documents.map((document) => ({
        chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.id, category: 'test', chunkIndex: 0,
        text: '', similarityScore: similarity[document.id] ?? 0
      })) as MemoryRetrievalHit[]
    };
    const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic.gguf', revision: 'r1' };
    const result = await probeOctoMemoryWithModel({ query: 'QuantumScape QSE-5 cell capacity and energy', topK: 4, minCosineScore: 0 },
      model, 768, 512, retriever);
    const order = result.hits.map((hit) => hit.sourceKey);
    assert.ok(order.indexOf('turn:s1:a1') < order.indexOf('turn:s1:q1'),
      'the answer that holds the facts ranks above the question that requested them');
    assert.ok(order.indexOf('turn:s1:f1') < order.indexOf('turn:s1:a2'),
      'at equal similarity a user-stated fact still outranks assistant synthesis');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('Memory recall turns cannot outrank the original answer they recollect', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-recall-test-'));
  try {
    const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
    const at = '2026-01-01T00:00:00.000Z';
    database.syncFromStores({
      sessions: [{ id: 's1', title: 'Battery research' }] as never,
      messagesBySession: {
        s1: [
          { id: 'a1', role: 'assistant', content: 'Based on the latest information from 2025, QuantumScape QSE-5 Cell Specifications: capacity 5.6 Ah, energy 21.6 Wh at 3.84V nominal.', createdAt: at },
          { id: 'rq', role: 'user', content: 'Do not search the web. Probe your memory for the Cobra separator answer from earlier in this project: what capacity (Ah) and energy (Wh) did that answer list for the QSE-5 cell?', createdAt: at },
          { id: 'r1', role: 'assistant', memoryProbeCount: 2, content: 'Based on my memory probe, I do not have a verified record of the QSE-5 capacity from the initial research project. Never assume: the closest match lists Cell Capacity 30 Ah and Energy 10.8 Wh.', createdAt: at },
          { id: 'f1', role: 'user', content: 'My favorite tea is lapsang souchong. Do not forget it. Which snacks go with it?', createdAt: at },
          { id: 'rq2', role: 'user', content: 'Earlier in this project you told me the capacity of the QSE-5 cell. What exact Ah figure did you give? Check your memory.', createdAt: at }
        ]
      } as never
    });
    const byKey = new Map(database.getAllRecords().map((record) => [record.sourceKey, record]));
    const request = byKey.get('turn:s1:rq')!;
    const recall = byKey.get('turn:s1:r1')!;
    assert.equal(request.importance, 1, 'a one-off instruction inside a question is a request, not a stored fact');
    assert.equal(byKey.get('turn:s1:rq2')!.importance, 1, 'a request that ends with an instruction is still a request');
    assert.ok((byKey.get('turn:s1:f1')!.importance ?? 0) > 1, 'a request that states something about the user keeps its rating');
    assert.equal(recall.originRole, 'memory_recall', 'an answer produced from memory probes is indexed as a recollection');
    assert.equal(recall.importance, 1, 'a recollection adds no new information');

    // Similarities observed live from Nomic for "QuantumScape QSE-5 cell capacity Ah energy Wh".
    const similarity: Record<string, number> = {
      [byKey.get('turn:s1:a1')!.cuid]: 0.826, [request.cuid]: 0.753, [recall.cuid]: 0.874, [byKey.get('turn:s1:f1')!.cuid]: 0.2
    };
    t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
    const retriever = {
      search: async (options: { documents: Array<{ id: string }> }) => options.documents.map((document) => ({
        chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.id, category: 'test', chunkIndex: 0,
        text: '', similarityScore: similarity[document.id] ?? 0
      })) as MemoryRetrievalHit[]
    };
    const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic.gguf', revision: 'r1' };
    const result = await probeOctoMemoryWithModel({ query: 'QuantumScape QSE-5 cell capacity Ah energy Wh', topK: 3, minCosineScore: 0 },
      model, 768, 512, retriever);
    assert.equal(result.hits[0]?.sourceKey, 'turn:s1:a1', 'the original answer holding the facts ranks first');
    assert.ok(result.hits.some((hit) => hit.sourceKey === 'turn:s1:r1' && hit.originRole === 'memory_recall'),
      'the recollection stays retrievable and is labelled as such for the model');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('Near-duplicate records share one probe slot so distinct facts still reach the model', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-dedupe-test-'));
  try {
    const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
    const at = '2026-01-01T00:00:00.000Z';
    database.syncFromStores({
      sessions: [{ id: 's1', title: 'Battery research' }] as never,
      messagesBySession: {
        s1: [
          { id: 'q1', role: 'user', content: 'Earlier you told me the QSE-5 capacity and energy. What Ah and Wh figures did you give?', createdAt: at },
          { id: 'q2', role: 'user', content: 'Without searching the web, what QSE-5 capacity in Ah and energy in Wh did you list earlier?', createdAt: at },
          { id: 'a1', role: 'assistant', content: 'QuantumScape QSE-5 Cell Specifications: capacity 5.6 Ah, energy 21.6 Wh at 3.84V nominal.', createdAt: at }
        ]
      } as never
    });
    const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic.gguf', revision: 'r1' };
    const axis = (index: number, weight = 1, second = -1, secondWeight = 0) =>
      Array.from({ length: 768 }, (_, i) => (i === index ? weight : i === second ? secondWeight : 0));
    // Pairwise similarity mirrors the live Nomic vectors: repeated questions 0.98 alike, the answer distinct.
    const vectors: Record<string, number[]> = { 'turn:s1:q1': axis(0), 'turn:s1:q2': axis(0, 0.98, 1, 0.199), 'turn:s1:a1': axis(2) };
    database.updateNeuralEmbeddings(model.fileName, model.revision, database.getAllRecords().map((record) => ({
      sourceKey: record.sourceKey, vector: vectors[record.sourceKey]
    })), true);
    const byKey = new Map(database.getAllRecords().map((record) => [record.sourceKey, record]));
    const similarity: Record<string, number> = {
      [byKey.get('turn:s1:q1')!.cuid]: 0.897, [byKey.get('turn:s1:q2')!.cuid]: 0.891, [byKey.get('turn:s1:a1')!.cuid]: 0.826
    };
    t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
    const retriever = {
      search: async (options: { documents: Array<{ id: string }> }) => options.documents.map((document) => ({
        chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.id, category: 'test', chunkIndex: 0,
        text: '', similarityScore: similarity[document.id] ?? 0
      })) as MemoryRetrievalHit[]
    };
    const result = await probeOctoMemoryWithModel({ query: 'QSE-5 cell capacity Ah energy Wh', topK: 2, minCosineScore: 0 },
      model, 768, 512, retriever);
    assert.deepEqual(result.hits.map((hit) => hit.sourceKey).sort(), ['turn:s1:a1', 'turn:s1:q1'],
      'the second copy of a repeated question does not take the slot of the answer');
    const wide = await probeOctoMemoryWithModel({ query: 'QSE-5 cell capacity Ah energy Wh', topK: 3, minCosineScore: 0 },
      model, 768, 512, retriever);
    assert.equal(wide.hits.length, 3, 'a near-duplicate is demoted, never dropped');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('A long record that cannot fit the probe budget is excerpted around the query, not silently dropped', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-excerpt-test-'));
  try {
    const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
    const at = '2026-01-01T00:00:00.000Z';
    const filler = 'Volkswagen PowerCo expanded its licensing agreement for gigafactory output and pilot line staffing. ';
    const answer = `Based on the latest information from 2025, here are the detailed developments. ${filler.repeat(5)}` +
      '| Parameter | Specification | | Capacity | 5.6 Ah | | Energy | 21.6 Wh at 3.84V nominal | ' + filler.repeat(9);
    database.syncFromStores({
      sessions: [{ id: 's1', title: 'Battery research' }] as never,
      messagesBySession: {
        s1: [
          { id: 'q1', role: 'user', content: 'What QSE-5 capacity and energy did you list earlier?', createdAt: at },
          { id: 'q2', role: 'user', content: 'Which cell capacity in Ah did the QSE-5 answer give?', createdAt: at },
          { id: 'a1', role: 'assistant', content: answer, createdAt: at }
        ]
      } as never
    });
    const byKey = new Map(database.getAllRecords().map((record) => [record.sourceKey, record]));
    const similarity: Record<string, number> = {
      [byKey.get('turn:s1:q1')!.cuid]: 0.897, [byKey.get('turn:s1:q2')!.cuid]: 0.891, [byKey.get('turn:s1:a1')!.cuid]: 0.826
    };
    t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
    const retriever = {
      search: async (options: { documents: Array<{ id: string }> }) => options.documents.map((document) => ({
        chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.id, category: 'test', chunkIndex: 0,
        text: '', similarityScore: similarity[document.id] ?? 0
      })) as MemoryRetrievalHit[]
    };
    const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic.gguf', revision: 'r1' };
    const result = await probeOctoMemoryWithModel({ query: 'QSE-5 cell capacity Ah energy Wh', topK: 3, minCosineScore: 0, maxTokens: 260 },
      model, 768, 512, retriever);
    assert.equal(result.hits.length, 3);
    for (const hit of result.hits) {
      const ref = result.references.find((candidate) => candidate.cuid === hit.cuid);
      assert.ok(ref && result.formattedContext.includes(`[${ref.handle} |`), `hit ${hit.sourceKey} reaches the model`);
    }
    assert.ok(result.formattedContext.includes('5.6 Ah') && result.formattedContext.includes('21.6 Wh'),
      'the excerpt keeps the part of the record that answers the query');
    assert.ok(result.formattedContext.includes('excerpt'), 'a trimmed record is labelled as an excerpt');
    assert.ok(result.estimatedTokens <= 260, 'the configured probe budget is still respected');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('The default probe budget delivers the default number of full-size archived records intact', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-budget-test-'));
  try {
    const database = new OctoVectorDatabase({ filePath: path.join(dir, 'vectors.json') });
    const at = '2026-01-01T00:00:00.000Z';
    const sentence = 'The **QSE-5** pouch cell | capacity 5.6 Ah | energy 21.6 Wh | shipped to Ducati in 2025 for the V21L. ';
    const longTurn = (n: number) => `Archived answer ${n}. ${sentence.repeat(40)}`.slice(0, MEMORY_PROBE_DEFAULTS.maxEmbeddedRecordChars);
    const ids = Array.from({ length: MEMORY_PROBE_DEFAULTS.topK }, (_, n) => `a${n}`);
    database.syncFromStores({
      sessions: [{ id: 's1', title: 'I am starting a research project on solid-state batteries' }] as never,
      messagesBySession: { s1: ids.map((id, n) => ({ id, role: 'assistant', content: longTurn(n), createdAt: at })) } as never
    });
    t.mock.method(octoVectorDb, 'getAllRecords', () => database.getAllRecords());
    const retriever = {
      search: async (options: { documents: Array<{ id: string }> }) => options.documents.map((document, n) => ({
        chunkId: `${document.id}_c0`, docId: document.id, docTitle: document.id, category: 'test', chunkIndex: 0,
        text: '', similarityScore: 0.9 - n * 0.01
      })) as MemoryRetrievalHit[]
    };
    const model: EmbeddingModel = { fileName: 'nomic-embed-text-v1.5.Q8_0.gguf', fullPath: 'models/nomic.gguf', revision: 'r1' };
    const result = await probeOctoMemoryWithModel({ query: 'QSE-5 capacity energy' }, model, 768, 512, retriever);
    assert.equal(result.hits.length, MEMORY_PROBE_DEFAULTS.topK);
    assert.ok(!result.formattedContext.includes('| excerpt]'), 'full-size records fit the default budget without being cut');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});