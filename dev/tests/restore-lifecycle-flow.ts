import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ggufFixture } from './gguf-fixture';

assert.equal(path.dirname(process.cwd()), path.resolve(os.tmpdir()));
assert.ok(path.basename(process.cwd()).startsWith('llmcp-restore-test-'));
const { ensureLocalDb, saveLocalDb } = await import('../../server/db/localDatabase');
const {
  executeLlamaCppLoadWithTtl, beginActiveInferenceStream, endActiveInferenceStream,
  schedulePostResponseTtl, getActiveLoadedLlamaModel, unloadActiveLlamaServer
} = await import('../../server/llamacpp/llamaCppTtl');
const { loadRouterModel, unloadRouterModel } = await import('../../server/llamacpp/llamaRouter');
const { tryAcquireInferenceLock } = await import('../../server/llamacpp/inferenceLock');

const db = ensureLocalDb();
db.engineSettings.modelTtlSeconds = 12;
db.engineSettings.modelConfigs = {
  'test-a': { contextSize: 4096, threads: 2, gpuLayers: 0, flashAttention: false }
};
saveLocalDb(db);
for (const name of ['test-a.gguf', 'test-b.gguf']) fs.writeFileSync(path.join(process.cwd(), 'models', name), ggufFixture());
const states = new Map([['test-a', 'loaded'], ['test-b', 'loaded'], ['other-client', 'loaded']]);
const unloaded: string[] = [];
let failUnload = false;
let stickyUnload = false;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.endsWith('/v1/models')) {
    return Response.json({ data: Array.from(states, ([id, state]) => ({ id, status: { value: state } })) });
  }
  if (url.endsWith('/models/unload')) {
    const body = JSON.parse(String(init?.body)) as { model: string };
    if (failUnload) return new Response('unload denied', { status: 503 });
    unloaded.push(body.model);
    if (!stickyUnload) states.set(body.model, 'unloaded');
    return Response.json({ success: true });
  }
  if (url.endsWith('/models/load')) {
    const body = JSON.parse(String(init?.body)) as { model: string };
    states.set(body.model, 'loaded');
    return Response.json({ success: true });
  }
  throw new Error(`Unexpected request: ${url}`);
};
const base = 'http://127.0.0.1:8080';
const router = { ensure: async () => {}, load: loadRouterModel, unload: unloadRouterModel };
beginActiveInferenceStream();
assert.equal((await executeLlamaCppLoadWithTtl('test-a', 0, undefined, base, router)).success, true);
await endActiveInferenceStream('test-a', 0);
assert.deepEqual(unloaded, ['test-a']);
assert.equal(states.get('other-client'), 'loaded');
assert.equal((await executeLlamaCppLoadWithTtl('test-b', 60, undefined, base, router)).success, true);
failUnload = true;
await assert.rejects(unloadActiveLlamaServer(), (error: Error) => error.message.includes('503'));
assert.equal(getActiveLoadedLlamaModel(), 'test-b');
assert.equal((await executeLlamaCppLoadWithTtl('test-a', 60, undefined, base, router)).success, false);
assert.equal(getActiveLoadedLlamaModel(), 'test-b');
failUnload = false;
const release = tryAcquireInferenceLock();
assert.ok(release);
schedulePostResponseTtl('test-b', 0);
assert.equal(getActiveLoadedLlamaModel(), 'test-b');
release();
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(getActiveLoadedLlamaModel(), null);
assert.deepEqual(unloaded, ['test-a', 'test-b']);
assert.equal(states.get('other-client'), 'loaded');
assert.equal((await executeLlamaCppLoadWithTtl('test-a', 60, undefined, base, router)).success, true);
assert.equal((await executeLlamaCppLoadWithTtl('test-b', 60, undefined, base, router)).success, true);
assert.deepEqual(unloaded, ['test-a', 'test-b', 'test-a']);
const held = tryAcquireInferenceLock();
assert.ok(held);
schedulePostResponseTtl('test-b', 0);
schedulePostResponseTtl('test-b', 60);
held();
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(getActiveLoadedLlamaModel(), 'test-b');
assert.equal(unloaded.length, 3);
await unloadActiveLlamaServer();
assert.equal(states.get('other-client'), 'loaded');
stickyUnload = true;
await assert.rejects(unloadRouterModel(base, 'other-client', 15), (error: Error) =>
  error.message.includes('Timed out waiting'));
assert.equal(states.get('other-client'), 'loaded');
stickyUnload = false;
globalThis.fetch = async () => Response.json({ data: [{ id: 'test-a' }] });
await assert.rejects(loadRouterModel(base, 'test-a', true), (error: Error) =>
  error.message.includes('does not expose model lifecycle status'));
console.log('External lifecycle failure, recovery, isolation, JIT and queued unload passed.');
