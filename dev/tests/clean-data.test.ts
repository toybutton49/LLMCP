import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { wipeAppData } from '../wipe-data';
import { GENERATION_DEFAULTS, RUNTIME_DEFAULTS } from '../../src/data/runtimeDefaults';
import { TRACE_DEFAULTS } from '../../src/data/traceDefaults';

function write(root: string, relative: string, value: unknown): string {
  const filename = path.resolve(root, relative);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, typeof value === 'string' ? value : JSON.stringify(value));
  return filename;
}

async function unusedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-wipe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', { name: 'llmcp-wipe-fixture', type: 'module' });
  write(root, 'server.ts', '// isolated fixture');
  const env: NodeJS.ProcessEnv = {
    PORT: String(await unusedPort()),
    LOCAL_DB_PATH: RUNTIME_DEFAULTS.localDbPath,
    LLMCP_MODELS_DIR: path.join(root, 'models'),
    LLMCP_VECTOR_DB_PATH: ''
  };
  return { root, env };
}

function workspace(databaseFilePath: string) {
  return {
    schemaVersion: 9,
    vaultMasterHash: 'private vault hash',
    vaultLocked: true,
    engineSettings: { databaseFilePath, defaultTemperature: 0.3 },
    sessions: [{ id: 'private-session', title: 'Private conversation' }],
    messagesBySession: { 'private-session': [{ role: 'user', content: 'Private prompt' }] },
    memories: [{ id: 'private-memory', key: 'Private directive', fact: 'Private user data' }]
  };
}

test('one wipe removes default, selected, historical, and test user data without backups or fresh databases', async (t) => {
  const { root, env } = await fixture(t);
  env.LLMCP_MODELS_DIR = path.join(root, '.local-data', 'weights');
  const selected = path.join('storage', 'selected.json');
  const removed = [
    write(root, RUNTIME_DEFAULTS.localDbPath, workspace(RUNTIME_DEFAULTS.localDbPath)),
    write(root, `${RUNTIME_DEFAULTS.localDbPath}.location.json`, { databaseFilePath: selected }),
    write(root, `${RUNTIME_DEFAULTS.localDbPath}.settings.json`, { engineSettings: { defaultTemperature: 0.9 } }),
    write(root, '.local-data/llmcp-db.bak.json', 'private backup'),
    write(root, '.local-data/octo-vector-db.json', 'corrupt private vector data'),
    write(root, '.local-data/legacy-vault/private.txt', 'private document'),
    write(root, selected, workspace(selected)),
    write(root, `${selected}.settings.json`, { engineSettings: { preferredLocalPort: Number(env.PORT) } }),
    write(root, `${selected}.settings.json.123.456.1.tmp`, 'private temporary settings'),
    write(root, `${selected}.location.json`, { databaseFilePath: selected }),
    write(root, 'storage/selected.bak.json', 'private backup'),
    write(root, `storage/${TRACE_DEFAULTS.fileName}`, 'private trace'),
    write(root, `storage/${TRACE_DEFAULTS.fileName}.uuid.tmp`, 'private trace temp'),
    write(root, 'storage/octo-vector-db.json', 'private vector data'),
    write(root, 'storage/octo-vector-db.json.123.backup.json', 'private vector backup'),
    write(root, 'storage/octo-vector-db.json.123.cleanup.tmp', 'private vector temp'),
    write(root, 'archives/renamed-workspace.json', workspace('archives/renamed-workspace.json')),
    write(root, 'archives/renamed-workspace.bak.json', 'private historical backup'),
    write(root, 'archives/renamed-workspace.json.settings.json', 'private historical settings'),
    write(root, 'archives/copied-vectors.json', { version: 4, dimensions: 768, records: [{ text: 'private memory' }] }),
    write(root, 'archives/copied-directives.json', [{ id: 'memory-id', key: 'Private', fact: 'Private directive' }]),
    write(root, 'archives/copied-traces.json', { generation: 'private', traces: [{ prompt: 'private prompt' }] }),
    write(root, 'archives/copied-vault.json', { encryptedVault: true, ciphertextHex: 'private export' }),
    write(root, 'archives/llmcp-chat-debug-export.json', 'private debug export'),
    write(root, 'llmcp-local-db-export.json', 'private workspace export'),
    write(root, 'llmcp-memories-export.json', 'private memory export'),
    write(root, 'llmcp-runtime-logs-export.json', 'private log export'),
    write(root, 'private.aes.json', 'private encrypted export'),
    write(root, 'runtime.log', 'private prompt in console output'),
    write(root, 'llmcp-router-old/models.ini', 'old private settings'),
    write(root, '.ocr-old/extracted.txt', 'legacy private extraction'),
    write(root, '.test-data/previous-run/llmcp-db.json', 'private test workspace'),
    write(root, '.test-data/previous-run/vectors.json', 'private test memory'),
    write(root, 'dev/test-data/private.json', 'private development data'),
    write(root, 'test-results/private-screenshot.png', 'private screenshot'),
    write(root, '.playwright-cli/private-page.yml', 'private browser capture')
  ];
  const preserved = [
    write(root, '.local-data/.gitkeep', ''),
    write(root, 'models/chat.gguf', 'chat weights'),
    write(root, 'models/kokoro/tokenizer.json', '{"model":"tokenizer"}'),
    write(root, 'models/kokoro/model.onnx', 'speech weights'),
    write(root, '.local-data/weights/nomic.gguf', 'configured embedding weights'),
    write(root, '.local-data/weights/tokenizer.json', 'configured tokenizer'),
    write(root, '.test-data/models/fixture.gguf', 'model fixture stays'),
    write(root, 'loose-weights.GGUF', 'loose model weights'),
    write(root, 'src/feature.ts', 'export const feature = true;'),
    write(root, 'dist/index.html', 'application build'),
    write(root, 'notes.txt', 'unrelated project notes'),
    write(root, 'unrelated.bak.json', { setting: 'not an app backup' }),
    write(root, '.env', 'PORT=3000')
  ];
  const preservedContents = preserved.map((filename) => fs.readFileSync(filename));

  const report = await wipeAppData({ workspaceRoot: root, env, apply: true });

  assert.equal(report.applied, true);
  for (const filename of removed) {
    assert.equal(fs.existsSync(filename), false, `user data must be removed: ${filename}`);
    assert.ok(report.files.includes(filename), `the report must identify removed data: ${filename}`);
  }
  preserved.forEach((filename, index) => {
    assert.deepEqual(fs.readFileSync(filename), preservedContents[index], `preserved file changed: ${filename}`);
  });
  assert.deepEqual(fs.readdirSync(path.join(root, '.local-data')).sort(), ['.gitkeep', 'weights']);
  assert.equal(fs.existsSync(path.join(root, RUNTIME_DEFAULTS.localDbPath)), false, 'a wipe must not recreate user databases');
  assert.equal(fs.existsSync(path.join(root, 'storage')), true, 'the custom storage directory may remain empty');
  const again = await wipeAppData({ workspaceRoot: root, env, apply: true });
  assert.deepEqual(again.files, [], 'a second wipe must find no remaining app data');
});

test('preview is read-only and discovers configured external vectors and orphaned sidecar families', async (t) => {
  const { root, env } = await fixture(t);
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-external-vectors-'));
  t.after(() => fs.rmSync(external, { recursive: true, force: true }));
  env.LOCAL_DB_PATH = path.join('custom', 'workspace.json');
  env.LLMCP_VECTOR_DB_PATH = path.join(external, 'vectors.json');
  const removed = [
    write(root, env.LOCAL_DB_PATH, workspace(env.LOCAL_DB_PATH)),
    write(root, `${env.LOCAL_DB_PATH}.settings.json`, 'private settings'),
    write(root, 'orphan/deleted.json.settings.json', 'corrupt orphan settings'),
    write(root, 'orphan/deleted.json.settings.json.123.tmp', 'corrupt orphan settings temp'),
    write(root, 'orphan/deleted.bak.json', 'corrupt orphan backup'),
    write(root, 'abandoned/turn-traces.json.uuid.tmp', 'corrupt orphan trace'),
    write(root, 'abandoned/octo-vector-db.json.123.backup.json', 'corrupt orphan vectors'),
    write(external, 'vectors.json', 'corrupt vector data'),
    write(external, 'vectors.json.tmp', 'private vector temp'),
    write(external, 'vectors.json.123.backup.json', 'private vector backup'),
    write(external, 'vectors.json.456.cleanup.tmp', 'private vector cleanup temp')
  ];
  const neighbor = write(external, 'unrelated.json', '{"keep":true}');
  const before = removed.map((filename) => fs.readFileSync(filename));
  const preview = await wipeAppData({ workspaceRoot: root, env });
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.removedDirectories, []);
  removed.forEach((filename, index) => {
    assert.ok(preview.files.includes(filename), `preview missed ${filename}`);
    assert.deepEqual(fs.readFileSync(filename), before[index], 'preview must not change user data');
  });
  await wipeAppData({ workspaceRoot: root, env, apply: true });
  for (const filename of removed) assert.equal(fs.existsSync(filename), false);
  assert.equal(fs.readFileSync(neighbor, 'utf8'), '{"keep":true}', 'external neighbors must never be swept');
  assert.equal(fs.existsSync(path.join(root, 'models')), false, 'preview and wipe must not initialize the application');
});

test('a running app on a saved settings port blocks the complete wipe before any files change', async (t) => {
  const { root, env } = await fixture(t);
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const selected = 'custom/selected.json';
  write(root, `${RUNTIME_DEFAULTS.localDbPath}.location.json`, { databaseFilePath: selected });
  const database = write(root, selected, workspace(selected));
  const settings = write(root, `${selected}.settings.json`, { engineSettings: { preferredLocalPort: address.port } });
  const vector = write(root, '.local-data/octo-vector-db.json', 'private vector');
  const originals = [database, settings, vector].map((filename) => fs.readFileSync(filename));
  const preview = await wipeAppData({ workspaceRoot: root, env });
  assert.ok(preview.ports.includes(address.port), 'the separate settings database must determine the saved port');
  await assert.rejects(wipeAppData({ workspaceRoot: root, env, apply: true }),
    (error: Error) => error.message.includes('Stop LLMCP') && error.message.includes(String(address.port)));
  [database, settings, vector].forEach((filename, index) => {
    assert.deepEqual(fs.readFileSync(filename), originals[index], 'a blocked wipe must be entirely read-only');
  });
  assert.equal(server.listening, true, 'the wipe must not stop another process');
});

test('unsafe locations, corrupt pointers, and model-overlapping paths abort before deleting data', async (t) => {
  for (const scenario of ['outside', 'corrupt', 'model', 'source'] as const) {
    const { root, env } = await fixture(t);
    const secret = write(root, '.local-data/private.txt', 'private data');
    let expected: string;
    if (scenario === 'outside') {
      write(root, `${RUNTIME_DEFAULTS.localDbPath}.location.json`, { databaseFilePath: '../outside.json' });
      expected = 'inside the workspace';
    } else if (scenario === 'corrupt') {
      write(root, `${RUNTIME_DEFAULTS.localDbPath}.location.json`, '{invalid private pointer');
      expected = 'invalid JSON';
    } else if (scenario === 'model') {
      env.LLMCP_MODELS_DIR = path.join(root, '.local-data');
      expected = 'protected path';
    } else {
      env.LOCAL_DB_PATH = 'package.json';
      expected = 'protected path';
    }
    await assert.rejects(wipeAppData({ workspaceRoot: root, env, apply: true }),
      (error: Error) => error.message.includes(expected));
    assert.equal(fs.readFileSync(secret, 'utf8'), 'private data');
    assert.equal(fs.existsSync(path.join(root, 'package.json')), true);
  }
});

test('data-directory junctions cannot redirect a wipe outside the checkout', async (t) => {
  const { root, env } = await fixture(t);
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-wipe-link-'));
  t.after(() => fs.rmSync(external, { recursive: true, force: true }));
  const privateFile = write(root, '.local-data/private.txt', 'private local data');
  const externalFile = write(external, 'keep.json', '{"private":"external data"}');
  fs.symlinkSync(external, path.join(root, '.local-data', 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(wipeAppData({ workspaceRoot: root, env, apply: true }),
    (error: Error) => error.message.includes('symbolic link or junction'));
  assert.equal(fs.readFileSync(privateFile, 'utf8'), 'private local data');
  assert.equal(fs.readFileSync(externalFile, 'utf8'), '{"private":"external data"}');
});

test('model directories reached through junctions remain protected from an explicit vector target', async (t) => {
  const { root, env } = await fixture(t);
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-wipe-models-'));
  t.after(() => fs.rmSync(external, { recursive: true, force: true }));
  const modelMetadata = write(external, 'tokenizer.json', '{"model":"preserve all model assets"}');
  fs.symlinkSync(external, path.join(root, 'models'), process.platform === 'win32' ? 'junction' : 'dir');
  env.LLMCP_VECTOR_DB_PATH = modelMetadata;
  const privateFile = write(root, '.local-data/private.txt', 'private local data');
  await assert.rejects(wipeAppData({ workspaceRoot: root, env, apply: true }),
    (error: Error) => error.message.includes('protected path'));
  assert.equal(fs.readFileSync(modelMetadata, 'utf8'), '{"model":"preserve all model assets"}');
  assert.equal(fs.readFileSync(privateFile, 'utf8'), 'private local data');
});

test('Windows path casing cannot leave data behind or cause duplicate deletions', { skip: process.platform !== 'win32' }, async (t) => {
  const { root, env } = await fixture(t);
  const database = write(root, '.LOCAL-DATA/LLMCP-DB.JSON', workspace(RUNTIME_DEFAULTS.localDbPath));
  const settings = write(root, '.LOCAL-DATA/LLMCP-DB.JSON.SETTINGS.JSON', { engineSettings: { preferredLocalPort: Number(env.PORT) } });
  const vector = write(root, '.LOCAL-DATA/OCTO-VECTOR-DB.JSON', 'private vectors');
  const model = write(root, 'models/CHAT.GGUF', 'preserve weights');
  const report = await wipeAppData({ workspaceRoot: root, env, apply: true });
  for (const filename of [database, settings, vector]) assert.equal(fs.existsSync(filename), false);
  assert.equal(report.files.length, new Set(report.files.map((filename) => filename.toLowerCase())).size);
  assert.equal(fs.readFileSync(model, 'utf8'), 'preserve weights');
});

test('normal database initialization after a wipe restores defaults, not old chats, memory, or settings', async (t) => {
  const { root, env } = await fixture(t);
  const database = write(root, RUNTIME_DEFAULTS.localDbPath, workspace(RUNTIME_DEFAULTS.localDbPath));
  const settings = write(root, `${RUNTIME_DEFAULTS.localDbPath}.settings.json`, {
    schemaVersion: 1,
    engineSettings: { defaultTemperature: 0.2, preferredLocalPort: Number(env.PORT) },
    memoryEmbeddingConfig: { embeddingModel: 'private-old-model' },
    uiPreferences: { darkMode: false, sidebarCollapsed: true }
  });
  const model = write(root, 'models/chat.gguf', 'preserve weights');
  await wipeAppData({ workspaceRoot: root, env, apply: true });
  assert.equal(fs.existsSync(database), false);
  assert.equal(fs.existsSync(settings), false);
  const moduleUrl = pathToFileURL(path.resolve('server', 'db', 'localDatabase.ts')).href;
  const result = spawnSync(process.execPath, [
    path.resolve('node_modules', 'tsx', 'dist', 'cli.mjs'), '-e',
    `import(${JSON.stringify(moduleUrl)}).then(m => console.log(JSON.stringify(m.ensureLocalDb())))`
  ], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stderr);
  const fresh = JSON.parse(fs.readFileSync(database, 'utf8'));
  const freshSettings = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(fresh.vaultMasterHash, null);
  assert.equal(fresh.vaultLocked, false);
  assert.deepEqual(fresh.memories, []);
  assert.equal(fresh.sessions.length, 1);
  assert.equal(fresh.sessions[0].title, 'New Chat');
  assert.deepEqual(fresh.messagesBySession[fresh.sessions[0].id], []);
  assert.equal(freshSettings.engineSettings.defaultTemperature, GENERATION_DEFAULTS.temperature);
  assert.equal(freshSettings.memoryEmbeddingConfig.embeddingModel, '');
  assert.equal(freshSettings.uiPreferences.darkMode, true);
  assert.equal(freshSettings.uiPreferences.sidebarCollapsed, false);
  assert.equal(fs.readFileSync(model, 'utf8'), 'preserve weights');
});

test('the single dev CLI previews and applies from unrelated working directories and rejects unknown flags', async (t) => {
  const { root, env } = await fixture(t);
  for (const relative of [
    'dev/wipe-data.ts', 'src/data/runtimeDefaults.ts', 'src/data/traceDefaults.ts', 'server/db/settingsStore.ts'
  ]) {
    write(root, relative, fs.readFileSync(path.resolve(relative), 'utf8'));
  }
  const secret = write(root, '.local-data/private.txt', 'private data');
  const model = write(root, 'models/chat.gguf', 'model weights');
  const tsx = path.resolve('node_modules', 'tsx', 'dist', 'cli.mjs');
  const script = path.join(root, 'dev', 'wipe-data.ts');
  const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [tsx, script, ...args], {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 20000
  });
  for (const cwd of [os.tmpdir(), path.join(root, 'dev')]) {
    const preview = run(cwd);
    assert.equal(preview.status, 0, preview.stderr);
    assert.ok(preview.stdout.includes('Preview:'));
    assert.ok(preview.stdout.includes(secret));
    assert.equal(fs.readFileSync(secret, 'utf8'), 'private data');
    const invalid = run(cwd, '--force');
    assert.notEqual(invalid.status, 0);
    assert.ok(invalid.stderr.includes('Usage:'));
    assert.equal(fs.existsSync(secret), true);
  }
  const applied = run(os.tmpdir(), '--apply');
  assert.equal(applied.status, 0, applied.stderr);
  assert.ok(applied.stdout.includes('Wiped:'));
  assert.equal(fs.existsSync(secret), false);
  assert.equal(fs.readFileSync(model, 'utf8'), 'model weights');
  assert.equal(fs.existsSync(path.join(root, RUNTIME_DEFAULTS.localDbPath)), false);
});
