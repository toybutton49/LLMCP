import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { ggufFixture } from './gguf-fixture';

test('timeout changes during a response take effect when that response finishes', async (t) => {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'runtime-ttl-qa-'));
  const previous = {
    db: process.env.LOCAL_DB_PATH,
    models: process.env.LLMCP_MODELS_DIR,
    vectors: process.env.LLMCP_VECTOR_DB_PATH
  };
  const models = path.join(dir, 'models');
  fs.mkdirSync(models);
  fs.writeFileSync(path.join(models, 'fixture-chat.gguf'), ggufFixture());
  process.env.LOCAL_DB_PATH = path.relative(process.cwd(), path.join(dir, 'db.json'));
  process.env.LLMCP_MODELS_DIR = models;
  process.env.LLMCP_VECTOR_DB_PATH = path.join(dir, 'vectors.json');
  t.after(() => {
    for (const [name, value] of Object.entries({
      LOCAL_DB_PATH: previous.db,
      LLMCP_MODELS_DIR: previous.models,
      LLMCP_VECTOR_DB_PATH: previous.vectors
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));
  const { ensureLocalDb } = await import('../../server/db/localDatabase');
  const { registerWorkspaceRoutes } = await import('../../server/routes/workspaceRoutes');
  const lifecycle = await import('../../server/llamacpp/llamaCppTtl');
  const db = ensureLocalDb();
  db.engineSettings.activeModelId = 'fixture-chat';
  db.engineSettings.modelTtlSeconds = 60;
  let unloads = 0;
  const router = {
    ensure: async () => {},
    load: async () => 'fixture-chat',
    unload: async () => { unloads++; }
  };
  const result = await lifecycle.executeLlamaCppLoadWithTtl('fixture-chat', 60, undefined, 'http://127.0.0.1:8080', router);
  assert.equal(result.success, true);
  t.after(() => lifecycle.clearActiveLoadedLlamaModel());
  const app = express();
  registerWorkspaceRoutes(app, () => db, () => {}, 3000);
  const layers = (app as any)._router.stack as Array<any>;
  const handler = layers.find((layer) => layer.route?.path === '/api/settings/keys').route.stack[0].handle;
  let status = 200;
  lifecycle.beginActiveInferenceStream();
  await handler({ body: { modelTtlSeconds: 0 } }, {
    status(code: number) { status = code; return this; },
    json() {}
  });
  assert.equal(status, 200);
  assert.equal(unloads, 0, 'must not unload while inference is running');
  lifecycle.refreshActiveTtlTimer('fixture-chat', 60);
  await lifecycle.endActiveInferenceStream('fixture-chat', 60);
  assert.equal(unloads, 1, 'new zero timeout must unload after the response');
  assert.equal(lifecycle.getActiveLoadedLlamaModel(), null);

  lifecycle.beginActiveInferenceStream();
  await handler({ body: { modelTtlSeconds: 60 } }, {
    status(code: number) { status = code; return this; },
    json() {}
  });
  assert.equal(status, 200);
  const second = await lifecycle.executeLlamaCppLoadWithTtl('fixture-chat', 0, undefined, 'http://127.0.0.1:8080', router);
  assert.equal(second.success, true);
  lifecycle.refreshActiveTtlTimer('fixture-chat', 0);
  await lifecycle.endActiveInferenceStream('fixture-chat', 0);
  assert.equal(unloads, 1, 'new nonzero timeout must retain the model after the response');
  assert.equal(lifecycle.getActiveLoadedLlamaModel(), 'fixture-chat');
  await lifecycle.unloadActiveLlamaServer();
  assert.equal(unloads, 2);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const seconds of [10, 20, 30]) {
    lifecycle.beginActiveInferenceStream();
    const loaded = await lifecycle.executeLlamaCppLoadWithTtl('fixture-chat', 60, undefined, 'http://127.0.0.1:8080', router);
    assert.equal(loaded.success, true);
    await handler({ body: { modelTtlSeconds: seconds } }, {
      status(code: number) { status = code; return this; },
      json() {}
    });
    assert.equal(status, 200);
    assert.equal(db.engineSettings.modelTtlSeconds, seconds);
    const before: number = unloads;
    await lifecycle.endActiveInferenceStream('fixture-chat', 60);
    t.mock.timers.tick(seconds * 1000 - 1);
    assert.equal(unloads, before, `retain the model until ${seconds}s idle`);
    assert.equal(lifecycle.getActiveLoadedLlamaModel(), 'fixture-chat');
    t.mock.timers.tick(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(unloads, before + 1, `unload at exactly ${seconds}s idle`);
    assert.equal(lifecycle.getActiveLoadedLlamaModel(), null);
  }
});
