import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  ensureLocalDb, normalizeReasoningEffort, resetLocalDbToFreshInstall, saveLocalDb
} from '../../server/db/localDatabase';
import { atomicWriteJsonFile, getSettingsFilePath } from '../../server/db/settingsStore';
import { encryptVaultSnapshot } from '../../server/db/cryptoAndModels';
import { createSnapshotImportHandler } from '../../server/routes/snapshotImport';

function fixture(t: TestContext) {
  const parent = path.resolve('.test-data');
  fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, 'settings-store-'));
  const dbFile = path.join(directory, 'workspace.json');
  const previous = process.env.LOCAL_DB_PATH;
  // Exercise Windows-native absolute paths as well as the app's POSIX relative paths.
  process.env.LOCAL_DB_PATH = dbFile;
  t.after(() => {
    if (previous === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, dbFile, settingsFile: getSettingsFilePath(dbFile) };
}

function readJson(filename: string) {
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

test('legacy settings migrate without moving chat, memory, vault or navigation data', (t) => {
  const { dbFile, settingsFile } = fixture(t);
  const legacy = ensureLocalDb();
  legacy.engineSettings.activeModelId = 'local-model';
  legacy.engineSettings.customGgufModels = ['local-model'];
  legacy.engineSettings.defaultTemperature = 0.6;
  legacy.engineSettings.ttsSpeed = 1.2;
  legacy.engineSettings.accentTheme = 'violet';
  legacy.engineSettings.uiDensity = 'compact';
  legacy.engineSettings.branding = { appName: 'Private app', appMonogram: 'PA', appSubtitle: 'Local' };
  legacy.engineSettings.modelConfigs = {
    'local-model': { contextSize: 4096, gpuLayers: 0, flashAttention: false, threads: 1 }
  };
  legacy.memoryEmbeddingConfig.embeddingBatchSize = 1024;
  legacy.uiState = { darkMode: false, sidebarCollapsed: true, activeSessionId: legacy.sessions[0].id, activeTab: 'memory' };
  legacy.vaultMasterHash = 'unchanged-hash';
  legacy.vaultLocked = true;
  legacy.messagesBySession[legacy.sessions[0].id] = [
    { id: 'm1', sessionId: legacy.sessions[0].id, role: 'user', content: 'Keep my chat', timestamp: 'now' }
  ];
  legacy.memories = [{ id: 'memory', key: 'Rule', fact: 'Keep my memory', category: 'constraint', isActive: true }];
  fs.writeFileSync(dbFile, JSON.stringify(legacy));
  fs.unlinkSync(settingsFile);
  const before = fs.readFileSync(dbFile, 'utf8');

  const migrated = ensureLocalDb();
  assert.deepEqual(migrated.engineSettings, legacy.engineSettings);
  assert.deepEqual(migrated.memoryEmbeddingConfig, legacy.memoryEmbeddingConfig);
  assert.deepEqual(migrated.uiState, legacy.uiState);
  assert.deepEqual(migrated.messagesBySession, legacy.messagesBySession);
  assert.deepEqual(migrated.memories, legacy.memories);
  assert.equal(migrated.vaultMasterHash, 'unchanged-hash');
  assert.equal(migrated.vaultLocked, true);
  assert.equal(fs.readFileSync(dbFile, 'utf8'), before, 'migration must not rewrite or discard workspace data');
  const settings = readJson(settingsFile);
  assert.deepEqual(Object.keys(settings).sort(), ['engineSettings', 'memoryEmbeddingConfig', 'schemaVersion', 'uiPreferences']);
  assert.deepEqual(settings.engineSettings, migrated.engineSettings);
  assert.deepEqual(settings.memoryEmbeddingConfig, migrated.memoryEmbeddingConfig);
  assert.deepEqual(settings.uiPreferences, { darkMode: false, sidebarCollapsed: true });
});

test('settings sidecar is authoritative across a fresh process restart, even with a stale workspace snapshot', (t) => {
  const { dbFile, settingsFile } = fixture(t);
  const db = ensureLocalDb();
  const stale = structuredClone(db);
  db.engineSettings.defaultTemperature = 0.4;
  db.engineSettings.ttsSpeed = 1.3;
  db.memoryEmbeddingConfig.embeddingBatchSize = 1024;
  db.uiState.darkMode = false;
  saveLocalDb(db);
  fs.writeFileSync(dbFile, JSON.stringify(stale));
  const moduleUrl = pathToFileURL(path.resolve('server/db/localDatabase.ts')).href;
  const loader = pathToFileURL(path.resolve('node_modules/tsx/dist/loader.mjs')).href;
  const result = spawnSync(process.execPath, ['--import', loader, '--input-type=module', '-e',
    `const {ensureLocalDb}=await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify(ensureLocalDb()));`
  ], { cwd: process.cwd(), env: { ...process.env }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const restored = JSON.parse(result.stdout);
  assert.equal(restored.engineSettings.defaultTemperature, 0.4);
  assert.equal(restored.engineSettings.ttsSpeed, 1.3);
  assert.equal(restored.memoryEmbeddingConfig.embeddingBatchSize, 1024);
  assert.equal(restored.uiState.darkMode, false);
  assert.equal(restored.uiState.activeSessionId, stale.uiState.activeSessionId);
  assert.equal(readJson(settingsFile).engineSettings.defaultTemperature, 0.4);

  fs.unlinkSync(dbFile);
  assert.equal(ensureLocalDb().engineSettings.defaultTemperature, 0.4, 'provisioning a missing workspace must retain settings');
});

test('encrypted import updates settings and reset clears settings at the selected database path', (t) => {
  const { settingsFile } = fixture(t);
  let db = ensureLocalDb();
  const snapshot = structuredClone(db);
  snapshot.engineSettings.defaultTemperature = 0.3;
  snapshot.engineSettings.reasoningEffort = normalizeReasoningEffort('off');
  snapshot.memoryEmbeddingConfig.embeddingBatchSize = 1024;
  snapshot.uiState.darkMode = false;
  const handler = createSnapshotImportHandler(() => db, (next) => { db = next; });
  let status = 200;
  handler({
    body: { envelope: encryptVaultSnapshot(JSON.stringify(snapshot), 'test-passphrase'), passphrase: 'test-passphrase' }
  }, {
    setHeader() {},
    status(code) { status = code; },
    json() {}
  });
  assert.equal(status, 200);
  assert.equal(readJson(settingsFile).engineSettings.defaultTemperature, 0.3);
  assert.equal(ensureLocalDb().engineSettings.reasoningEffort, 'off');
  assert.equal(ensureLocalDb().uiState.darkMode, false);
  assert.equal(ensureLocalDb().memoryEmbeddingConfig.embeddingBatchSize, 1024);

  const fresh = resetLocalDbToFreshInstall();
  assert.notEqual(fresh.engineSettings.defaultTemperature, 0.3);
  assert.equal(fresh.engineSettings.reasoningEffort, 'medium');
  assert.deepEqual(ensureLocalDb(), fresh);
  assert.deepEqual(readJson(settingsFile).engineSettings, fresh.engineSettings);
});

test('path changes copy settings alongside the workspace and survive restart and reset', (t) => {
  const { directory, settingsFile, dbFile } = fixture(t);
  const db = ensureLocalDb();
  db.engineSettings.defaultTemperature = 0.5;
  saveLocalDb(db);
  const movedFile = path.join(directory, 'nested', 'selected.json');
  db.engineSettings.databaseFilePath = path.relative(process.cwd(), movedFile).split(path.sep).join('/');
  db.engineSettings.defaultTemperature = 0.7;
  saveLocalDb(db);
  assert.equal(readJson(settingsFile).engineSettings.defaultTemperature, 0.5, 'source database is retained');
  assert.equal(readJson(getSettingsFilePath(movedFile)).engineSettings.defaultTemperature, 0.7);
  assert.equal(readJson(`${dbFile}.location.json`).databaseFilePath, db.engineSettings.databaseFilePath);
  assert.equal(ensureLocalDb().engineSettings.defaultTemperature, 0.7);
  assert.equal(ensureLocalDb().engineSettings.databaseFilePath, db.engineSettings.databaseFilePath);
  const reset = resetLocalDbToFreshInstall();
  assert.equal(reset.engineSettings.databaseFilePath, db.engineSettings.databaseFilePath);
  assert.deepEqual(ensureLocalDb(), reset);
  assert.deepEqual(readJson(getSettingsFilePath(movedFile)).engineSettings, reset.engineSettings);
});

test('invalid settings fail explicitly without resetting or overwriting existing bytes', (t) => {
  const { settingsFile, dbFile } = fixture(t);
  const db = ensureLocalDb();
  const workspaceBefore = fs.readFileSync(dbFile, 'utf8');
  for (const corrupt of ['{broken', 'null', '{"schemaVersion":2}', JSON.stringify({
    ...readJson(settingsFile), schemaVersion: 1, uiPreferences: []
  })]) {
    fs.writeFileSync(settingsFile, corrupt);
    assert.throws(() => ensureLocalDb(), { message: 'Failed to load local database; existing data was not reset' });
    assert.throws(() => saveLocalDb(db), { message: 'Failed to persist local database to disk' });
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), corrupt);
    assert.equal(fs.readFileSync(dbFile, 'utf8'), workspaceBefore);
  }
  // Only an explicit factory reset is allowed to replace corrupt settings.
  resetLocalDbToFreshInstall();
  assert.equal(readJson(settingsFile).schemaVersion, 1);
});

test('failed atomic settings replacement reports failure and preserves the old file without retrying', (t) => {
  const { directory, settingsFile } = fixture(t);
  const db = ensureLocalDb();
  const before = fs.readFileSync(settingsFile, 'utf8');
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (source: fs.PathLike, destination: fs.PathLike) => {
    if (destination === settingsFile) {
      attempts++;
      throw new Error('injected rename failure');
    }
    return rename(source, destination);
  });
  db.engineSettings.defaultTemperature = 0.2;
  assert.throws(() => saveLocalDb(db), { message: 'Failed to persist local database to disk' });
  assert.equal(attempts, 1);
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), before);
  assert.equal(ensureLocalDb().engineSettings.defaultTemperature, JSON.parse(before).engineSettings.defaultTemperature);
  assert.equal(fs.readdirSync(directory).some((name) => name.endsWith('.tmp')), false);
});

test('saved model configs honor current logical CPU availability and every selectable reasoning level survives reload', (t) => {
  const { settingsFile } = fixture(t);
  const db = ensureLocalDb();
  t.mock.method(os, 'availableParallelism', () => 2);
  db.engineSettings.modelConfigs = {
    model: { contextSize: 4096, gpuLayers: 0, flashAttention: false, threads: 9999 }
  };
  for (const level of ['off', 'low', 'medium', 'high']) {
    db.engineSettings.reasoningEffort = normalizeReasoningEffort(level);
    db.sessions[0].reasoningEffort = normalizeReasoningEffort(level);
    saveLocalDb(db);
    assert.equal(readJson(settingsFile).engineSettings.modelConfigs.model.threads, 2);
    assert.equal(ensureLocalDb().engineSettings.reasoningEffort, level);
    assert.equal(ensureLocalDb().sessions[0].reasoningEffort, level);
  }
});

test('reserved sidecar filenames and non-file settings targets cannot be overwritten as workspaces', (t) => {
  const { settingsFile, dbFile } = fixture(t);
  const db = ensureLocalDb();
  const before = fs.readFileSync(settingsFile, 'utf8');
  db.engineSettings.databaseFilePath = path.relative(process.cwd(), settingsFile).split(path.sep).join('/');
  assert.throws(() => saveLocalDb(db));
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), before);
  assert.throws(() => atomicWriteJsonFile(path.dirname(dbFile), {}), (error) =>
    error instanceof Error && error.message.includes('regular file'));
});
