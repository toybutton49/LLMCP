import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { StorageOrchestrator } from '../../src/orchestrators/storageOrchestrator';
import { queueWorkspaceWrite, saveWorkspaceSettings, setKnownWorkspaceRevision, withBaseRevision } from '../../src/utils/workspaceRevision';

test('settings and autosync share fresh revisions and failed writes do not poison the queue', async (t) => {
  setKnownWorkspaceRevision(20);
  let temperature = 1.1;
  const writes: object[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string | URL | Request, init?: RequestInit) => {
    assert.ok(typeof init?.body === 'string');
    writes.push(JSON.parse(init.body));
    if (writes.length === 2) return Response.json({ error: 'Stale workspace.' }, { status: 409 });
    return Response.json({ revision: writes.length === 1 ? 21 : 22 });
  });
  const save = saveWorkspaceSettings({ defaultTemperature: 1.05 }, () => { temperature = 1.05; });
  const sync = queueWorkspaceWrite(async () => withBaseRevision({ defaultTemperature: temperature }));
  await save;
  assert.deepEqual(await sync, { defaultTemperature: 1.05, baseRevision: 21 });
  assert.deepEqual(writes[0], { defaultTemperature: 1.05, baseRevision: 20 });
  await assert.rejects(saveWorkspaceSettings({ defaultTemperature: 1.2 }), { message: 'Stale workspace.' });
  assert.equal(withBaseRevision({}).baseRevision, 21);
  await saveWorkspaceSettings({ defaultTemperature: 1.1 });
  assert.equal(withBaseRevision({}).baseRevision, 22);
});

test('plain snapshots reject malformed collections before any UI state is installed', () => {
  const storage = new StorageOrchestrator();
  for (const snapshot of [
    { sessions: [{ id: 'broken', title: null }] },
    { sessions: [{ id: 'broken', title: 'Chat', modelId: '', enabledPluginIds: [42] }] },
    { messagesBySession: { chat: 'not a message array' } },
    { branding: { appName: null } },
    { engineSettings: { defaultTemperature: 'hot' } }
  ]) {
    assert.equal(storage.parseSnapshot(JSON.stringify(snapshot)), null);
  }
  const valid = storage.createFreshInstallSnapshot();
  assert.deepEqual(storage.parseSnapshot(storage.serializeSnapshot(valid))?.sessions, valid.sessions);
});

test('a custom database location survives a fresh process without inherited runtime state', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-path-qa-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const moduleUrl = pathToFileURL(path.resolve('server', 'db', 'localDatabase.ts')).href;
  const loader = pathToFileURL(path.resolve('node_modules', 'tsx', 'dist', 'loader.mjs')).href;
  const env = { ...process.env };
  delete env.LOCAL_DB_PATH;
  const run = (code: string) => {
    const result = spawnSync(process.execPath, ['--import', loader, '--input-type=module', '-e',
      `const {ensureLocalDb,saveLocalDb}=await import(${JSON.stringify(moduleUrl)}); ${code}`], {
      cwd: root, env, encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  run("const db=ensureLocalDb(); saveLocalDb(db); db.engineSettings.databaseFilePath='.local-data/alternate.json'; saveLocalDb(db); db.sessions[0].title='Latest workspace'; saveLocalDb(db);");
  assert.equal(run('console.log(ensureLocalDb().sessions[0].title)'), 'Latest workspace');
});
