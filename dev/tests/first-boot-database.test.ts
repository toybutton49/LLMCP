import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ensureLocalDb, normalizeMemoryEmbeddingConfig, readMemoryEmbeddingConfigSource, saveLocalDb, stripLegacyWorkspaceFields } from '../../server/db/localDatabase';
import { MEMORY_EMBEDDING_DEFAULTS } from '../../src/data/runtimeDefaults';

const LEGACY_KEYS = ['ragConfig', 'ragDocuments', 'vaultFiles', 'vaultMatrixColumns', 'fileRepoMigrationCompleted'];
const LEGACY_AUTH_KEYS = ['vaultMasterHash', 'vaultLocked'];

test('first boot provisions an empty private workspace database', () => {
  const testRoot = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(testRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(testRoot, 'first-boot-'));
  const absolutePath = path.join(directory, 'workspace.json');
  const previousPath = process.env.LOCAL_DB_PATH;
  process.env.LOCAL_DB_PATH = absolutePath;
  try {
    const database = ensureLocalDb();
    assert.equal(fs.existsSync(absolutePath), true);
    assert.deepEqual(database.messagesBySession[database.sessions[0].id], []);
    assert.deepEqual(database.memories, []);
    assert.equal(database.memoryEmbeddingConfig.embeddingDimensions, 768);
    for (const key of LEGACY_KEYS) assert.equal(key in database, false, `${key} is not provisioned`);
    assert.equal(database.sessions.length, 1);
    assert.equal(database.sessions[0].messageCount, 0);
  } finally {
    if (previousPath === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previousPath;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('database environment accepts Windows and absolute workspace paths without falling back', (t) => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'database-env-'));
  const previous = process.env.LOCAL_DB_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const configured of [path.join(dir, 'absolute.json'), path.relative(process.cwd(), path.join(dir, 'relative.json'))]) {
    process.env.LOCAL_DB_PATH = configured;
    const db = ensureLocalDb();
    assert.equal(db.memories.length, 0);
    assert.equal(db.sessions.length, 1);
    assert.ok(fs.existsSync(path.resolve(configured)));
    assert.equal(db.engineSettings.databaseFilePath, path.relative(process.cwd(), path.resolve(configured)).split(path.sep).join('/'));
  }
  process.env.LOCAL_DB_PATH = path.resolve(process.cwd(), '..', 'must-not-open.json');
  assert.throws(() => ensureLocalDb(), (error) => error instanceof Error &&
    error.message === 'Failed to load local database; existing data was not reset' &&
    error.cause instanceof Error && error.cause.message.includes('Invalid LOCAL_DB_PATH'));
});

test('legacy workspace database migrates embedding settings and drops document library fields', (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'legacy-migration-'));
  const dbPath = path.join(dir, 'workspace.json');
  const previousPath = process.env.LOCAL_DB_PATH;
  t.after(() => {
    if (previousPath === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previousPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.LOCAL_DB_PATH = dbPath;
  const legacy = {
    schemaVersion: 9,
    vaultMasterHash: 'kept-master-hash',
    vaultLocked: false,
    engineSettings: { activeModelId: 'chat-model', ragStorageDirectory: '.local-data/file-repo' },
    ragConfig: {
      embeddingModel: 'nomic-embed-text-v1.5.Q8_0.gguf',
      embeddingBatchSize: 1024,
      normalizeEmbeddings: false,
      minScore: 0.3,
      chunkSize: 420,
      chunkOverlap: 60,
      topK: 3,
      similarityMetric: 'cosine',
      ocrModel: 'GLM-OCR.gguf'
    },
    ragDocuments: [{ id: 'doc-1', title: 'Spec', category: 'Docs', content: 'legacy document' }],
    vaultFiles: [{ id: 'file-1', fileName: 'invoice.txt', content: 'legacy file' }],
    vaultMatrixColumns: ['fileName'],
    fileRepoMigrationCompleted: true,
    sessions: [{ id: 'session-1', title: 'Kept chat', enabledPluginIds: ['vector_rag_search', 'system_context'] }],
    messagesBySession: { 'session-1': [{ id: 'm1', sessionId: 'session-1', role: 'user', content: 'hello' }] },
    memories: [{ id: 'memory-1', key: 'Rule', fact: 'Kept memory', category: 'constraint', isActive: true }]
  };
  fs.writeFileSync(dbPath, JSON.stringify(legacy));

  const db = ensureLocalDb();
  assert.deepEqual(db.memoryEmbeddingConfig, {
    embeddingModel: 'nomic-embed-text-v1.5.Q8_0.gguf',
    embeddingDimensions: 768,
    embeddingBatchSize: 1024,
    normalizeEmbeddings: true,
    hybridDenseWeight: MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight,
    minScore: MEMORY_EMBEDDING_DEFAULTS.minScore
  });
  for (const key of LEGACY_KEYS) assert.equal(key in db, false, `${key} is dropped on load`);
  assert.equal('ragStorageDirectory' in db.engineSettings, false);
  for (const key of LEGACY_AUTH_KEYS) {
    assert.equal(key in db, false, `${key} is dropped on load`);
  }
  assert.deepEqual(db.sessions[0].enabledPluginIds, [], 'Legacy context selection is removed now that it is an internal tool');
  assert.equal(db.messagesBySession['session-1'][0].content, 'hello');
  assert.equal(db.memories[0].fact, 'Kept memory');

  db.engineSettings.databaseFilePath = path.relative(process.cwd(), dbPath).split(path.sep).join('/');
  saveLocalDb(db);
  const persisted = JSON.parse(fs.readFileSync(dbPath, 'utf8')) as Record<string, unknown>;
  for (const key of LEGACY_KEYS) assert.equal(key in persisted, false, `${key} is not written back`);
  for (const key of LEGACY_AUTH_KEYS) assert.equal(key in persisted, false, `${key} is not written back`);
  assert.equal((persisted.memoryEmbeddingConfig as { embeddingModel: string }).embeddingModel, 'nomic-embed-text-v1.5.Q8_0.gguf');
});

test('legacy workspace helpers prefer the new config and strip every legacy field', () => {
  assert.equal(
    normalizeMemoryEmbeddingConfig({ minScore: MEMORY_EMBEDDING_DEFAULTS.legacyStrictMinScore }).minScore,
    MEMORY_EMBEDDING_DEFAULTS.minScore,
    'the old 0.45 cutoff migrates to the Nomic-compatible default'
  );
  assert.deepEqual(
    normalizeMemoryEmbeddingConfig({
      normalizeEmbeddings: false,
      hybridDenseWeight: 0,
      minScore: 0.79
    }),
    {
      embeddingModel: '',
      embeddingDimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions,
      embeddingBatchSize: MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize,
      normalizeEmbeddings: true,
      hybridDenseWeight: MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight,
      minScore: MEMORY_EMBEDDING_DEFAULTS.minScore
    },
    'retrieval ranking is a fixed application invariant'
  );
  const legacyOnly = { ragConfig: { embeddingModel: 'legacy.gguf' } };
  assert.deepEqual(readMemoryEmbeddingConfigSource(legacyOnly), { embeddingModel: 'legacy.gguf' });
  assert.deepEqual(
    readMemoryEmbeddingConfigSource({ memoryEmbeddingConfig: { embeddingModel: 'current.gguf' }, ragConfig: { embeddingModel: 'legacy.gguf' } }),
    { embeddingModel: 'current.gguf' }
  );
  const stripped = stripLegacyWorkspaceFields({
    memories: [], ragConfig: {}, ragDocuments: [], vaultFiles: [], vaultMatrixColumns: [], fileRepoMigrationCompleted: true,
    engineSettings: { activeModelId: 'chat', ragStorageDirectory: '.local-data/file-repo' }
  });
  assert.deepEqual(stripped, { memories: [], engineSettings: { activeModelId: 'chat' } });
});
