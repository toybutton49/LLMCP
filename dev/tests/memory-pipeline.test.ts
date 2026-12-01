import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_SESSIONS } from '../../src/data/seedData';
import { MemoryOrchestrator } from '../../src/orchestrators/memoryOrchestrator';
import { createCuid, isCuid } from '../../src/utils/memory/cuid';
import { octoVectorDb } from '../../src/utils/memory/octoVectorDatabase';
import { probeWorkspaceMemory } from '../../server/llamacpp/octoMemoryRetrieval';
import { embeddingRetrieval } from '../../server/llamacpp/embeddingRetrieval';
import { executeModelToolCallOnServer } from '../../server/routes/chatToolEnricher';
import type { LocalDatabaseSchema } from '../../server/db/localDatabase';

test('real CPU Nomic memory stores and probes CUID-tagged 768-dimensional long-turn chunks', { timeout: 180000 }, async (t) => {
  fs.mkdirSync('.test-data', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('.test-data', 'live-memory-pipeline-'));
  const previousPath = process.env.LLMCP_VECTOR_DB_PATH;
  process.env.LLMCP_VECTOR_DB_PATH = path.join(root, 'vectors.json');
  t.after(async () => {
    await embeddingRetrieval.close();
    if (previousPath === undefined) delete process.env.LLMCP_VECTOR_DB_PATH;
    else process.env.LLMCP_VECTOR_DB_PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const response = await fetch('http://127.0.0.1:3000/api/local-db');
  assert.equal(response.status, 200);
  const { memoryEmbeddingConfig } = await response.json() as LocalDatabaseSchema;
  assert.equal(memoryEmbeddingConfig.embeddingDimensions, 768);
  const session = { ...INITIAL_SESSIONS[0], id: createCuid(), title: 'Isolated memory QA' };
  const memory = new MemoryOrchestrator().addMemory([], {
    key: 'QA constraint', fact: 'Never omit validation when processing fixtures.',
    category: 'constraint', isActive: true, importance: 5
  })[0];
  const localDb = {
    memoryEmbeddingConfig,
    memories: [memory],
    sessions: [session],
    messagesBySession: { [session.id]: [{
      id: 'long-turn', sessionId: session.id, role: 'user' as const,
      content: 'Earlier background for the test archive. '.repeat(120) +
        'The final recall code for the test archive is SILVER-492.',
      timestamp: new Date().toISOString(), tokenCount: 1200
    }] }
  } as LocalDatabaseSchema;
  const query = 'What is the final recall code for the test archive?';
  const result = await probeWorkspaceMemory(localDb, { query, topK: 6, minCosineScore: 0, maxTokens: 2000 });
  assert.ok(result.hits.some((hit) => hit.text.includes('SILVER-492')));
  const records = octoVectorDb.getAllRecords();
  assert.ok(records.length > 2);
  assert.ok(records.every((record) => isCuid(record.cuid) && record.embeddingVector?.length === 768));
  assert.equal(records.find((record) => record.sourceKey === `memory:${memory.id}`)?.cuid, memory.cuid);
  assert.equal(records.find((record) => record.sourceKey === `memory:${memory.id}`)?.importance, 5);
  const cuids = records.map((record) => record.cuid);
  const tiny = await probeWorkspaceMemory(localDb, { query, topK: 1, minCosineScore: 0, maxTokens: 1 });
  assert.equal(tiny.formattedContext, '');
  assert.deepEqual(octoVectorDb.getAllRecords().map((record) => record.cuid), cuids);
  const invocation = await executeModelToolCallOnServer('memory_probe', { query, topK: 6 }, localDb,
    probeWorkspaceMemory, { memoryProbeMaxTokens: 2000 });
  assert.ok(invocation.outputSummary.includes('SILVER-492'));
  console.log(`Verified ${records.length} CUID-tagged records, 768 dimensions, stable persisted vectors, importance and model-tool retrieval.`);
});
