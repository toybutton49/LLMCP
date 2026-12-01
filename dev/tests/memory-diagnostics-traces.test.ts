import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TraceStore, TraceConflictError, isPipelineTrace } from '../../server/routes/traceStore';
import { registerTraceRoutes } from '../../server/routes/traceRoutes';
import { PipelineTraceManager, getTracePersistenceStatus } from '../../src/orchestrators/traceManager';
import type { PipelineTrace } from '../../src/orchestrators/types';
import { TRACE_DEFAULTS } from '../../src/data/traceDefaults';
import { MemoryAndPromptsView } from '../../src/components/MemoryAndPromptsView';
import { OrchestratorSettingsSection } from '../../src/components/orchestrator/OrchestratorSettingsSection';
import { LLMCPOrchestrator } from '../../src/orchestrators';

function trace(id = 'turn-1', prompt = 'Inspect local memory'): PipelineTrace {
  return {
    id, prompt, sessionId: 'session-1', providerId: 'llamacpp', modelId: 'local.gguf',
    startedAt: '2026-12-01T10:00:00.000Z', totalLatencyMs: 42, toolsExecuted: 1,
    stages: [{
      stage: 'tool_dispatch', label: 'Memory', status: 'error', durationMs: 12,
      summary: 'Embedding unavailable', details: { action: 'Select a local Nomic model' }
    }],
    error: 'Memory failed',
    tokenBreakdown: { systemTokens: 2, userTokens: 3, completionTokens: 4, totalTokens: 9, headroomPct: 90 }
  };
}

function sandbox() {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, 'trace-regression-'));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function memoryServer(initial: PipelineTrace[] = []) {
  let generation = 'initial';
  let traces = [...initial];
  const calls: string[] = [];
  const request: typeof fetch = async (_input, init) => {
    const method = init?.method ?? 'GET';
    calls.push(method);
    if (method === 'POST') {
      const body = JSON.parse(String(init?.body));
      if (body.generation !== generation) return Response.json({ error: 'History cleared' }, { status: 409 });
      traces = [body.trace, ...traces.filter((item) => item.id !== body.trace.id)].slice(0, TRACE_DEFAULTS.historyLimit);
      return Response.json({ generation });
    }
    if (method === 'DELETE') {
      generation = 'cleared';
      traces = [];
    }
    return Response.json({ generation, traces });
  };
  return { request, calls, history: () => traces };
}

test('trace JSON survives store recreation, stays bounded, and follows selected database directory', () => {
  const dir = sandbox();
  let database = path.join(dir, 'first', 'workspace.json');
  try {
    const store = new TraceStore(() => database);
    const initial = store.read();
    for (let i = 0; i < TRACE_DEFAULTS.historyLimit + 3; i++) store.save(trace(`turn-${i}`), initial.generation);
    store.save(trace('turn-52', 'Updated turn'), initial.generation);
    const restored = new TraceStore(() => database).read();
    assert.equal(restored.traces.length, TRACE_DEFAULTS.historyLimit);
    assert.equal(restored.traces[0].prompt, 'Updated turn');
    assert.equal(restored.traces.filter((item) => item.id === 'turn-52').length, 1);
    assert.equal(restored.traces.some((item) => item.id === 'turn-0'), false);
    assert.deepEqual(restored.traces[0].stages[0].details, { action: 'Select a local Nomic model' });
    assert.deepEqual(fs.readdirSync(path.dirname(database)), [TRACE_DEFAULTS.fileName], 'no temporary files remain');
    database = path.join(dir, 'second', 'workspace.json');
    assert.deepEqual(store.read().traces, [], 'history is not read from the previous workspace directory');
    database = path.join(dir, 'first', 'workspace.json');
    assert.equal(store.read().traces.length, TRACE_DEFAULTS.historyLimit);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('durable clear rotates generation and rejects late writes from other browser tabs', () => {
  const dir = sandbox();
  try {
    const store = new TraceStore(() => path.join(dir, 'workspace.json'));
    const initial = store.read();
    store.save(trace(), initial.generation);
    const cleared = store.clear();
    assert.notEqual(cleared.generation, initial.generation);
    assert.throws(() => store.save(trace('stale'), initial.generation), TraceConflictError);
    assert.deepEqual(new TraceStore(() => path.join(dir, 'workspace.json')).read().traces, []);
    store.save(trace('fresh'), cleared.generation);
    assert.equal(store.read().traces[0].id, 'fresh');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('invalid, oversized, corrupt, and non-file history is reported rather than silently reset', () => {
  const dir = sandbox();
  const filename = path.join(dir, TRACE_DEFAULTS.fileName);
  try {
    const store = new TraceStore(() => path.join(dir, 'workspace.json'));
    const initial = store.read();
    assert.equal(isPipelineTrace({ ...trace(), stages: [null] }), false);
    assert.equal(isPipelineTrace({ ...trace(), startedAt: 'not a date' }), false);
    assert.equal(isPipelineTrace(trace('big', 'x'.repeat(TRACE_DEFAULTS.maxTraceBytes))), false);
    assert.throws(() => store.save(trace('big', 'x'.repeat(TRACE_DEFAULTS.maxTraceBytes)), initial.generation), TypeError);
    fs.writeFileSync(filename, '{invalid', 'utf8');
    assert.throws(() => store.read());
    assert.throws(() => store.save(trace(), initial.generation));
    assert.equal(fs.readFileSync(filename, 'utf8'), '{invalid');
    store.clear();
    assert.deepEqual(store.read().traces, [], 'explicit clear can recover corrupt history');
    fs.rmSync(filename);
    fs.mkdirSync(filename);
    assert.throws(() => store.read(), { message: 'Trace history must be a regular file.' });
    assert.throws(() => store.clear(), { message: 'Trace history must be a regular file.' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('browser refresh restores server history without writing browser storage', async () => {
  const server = memoryServer();
  const firstBrowser = new PipelineTraceManager(server.request);
  firstBrowser.recordTrace(trace());
  await firstBrowser.whenPersisted();
  const refreshedBrowser = new PipelineTraceManager(server.request);
  let notifications = 0;
  refreshedBrowser.subscribe(() => { notifications++; });
  await refreshedBrowser.whenPersisted();
  assert.equal(refreshedBrowser.getLatestTrace()?.id, 'turn-1');
  assert.deepEqual(refreshedBrowser.getTraceHistory(), firstBrowser.getTraceHistory());
  assert.equal(notifications, 1, 'mounted trace views are notified after restoration');
  assert.deepEqual(server.calls, ['GET', 'POST', 'GET']);
});

test('late initial restore cannot replace a fresh trace or its updated stages', async () => {
  const server = memoryServer([trace('same', 'Old snapshot'), trace('older')]);
  const gate = deferred<Response>();
  const reading = deferred<void>();
  const manager = new PipelineTraceManager(async (input, init) => {
    if (!init?.method) { reading.resolve(); return gate.promise; }
    return server.request(input, init);
  });
  await reading.promise;
  manager.recordTrace(trace('same', 'Fresh live trace'));
  gate.resolve(Response.json({ generation: 'initial', traces: [trace('same', 'Old snapshot'), trace('older')] }));
  await manager.whenPersisted();
  assert.deepEqual(manager.getTraceHistory().map((item) => item.prompt), ['Fresh live trace', 'Inspect local memory']);
  assert.equal(server.history()[0].prompt, 'Fresh live trace');
});

test('clear before restore starts or while restore is pending cannot resurrect old history', async () => {
  for (const waitForRead of [false, true]) {
    const server = memoryServer([trace('old')]);
    const gate = deferred<Response>();
    const reading = deferred<void>();
    const manager = new PipelineTraceManager(async (input, init) => {
      if (!init?.method) { reading.resolve(); return gate.promise; }
      return server.request(input, init);
    });
    if (waitForRead) await reading.promise;
    manager.recordTrace(trace('before-clear'));
    manager.clear();
    manager.recordTrace(trace('after-clear'));
    gate.resolve(Response.json({ generation: 'initial', traces: [trace('old')] }));
    await manager.whenPersisted();
    assert.deepEqual(manager.getTraceHistory().map((item) => item.id), ['after-clear']);
    assert.deepEqual(server.history().map((item) => item.id), ['after-clear']);
    assert.deepEqual(server.calls, ['DELETE', 'POST'], 'pre-clear saves are discarded and post-clear saves use the new generation');
  }
});

test('clear waits for an in-flight save and remains clear after the next browser refresh', async () => {
  const server = memoryServer();
  const saving = deferred<void>();
  const release = deferred<void>();
  const manager = new PipelineTraceManager(async (input, init) => {
    if (init?.method === 'POST') { saving.resolve(); await release.promise; }
    return server.request(input, init);
  });
  await manager.whenPersisted();
  manager.recordTrace(trace());
  await saving.promise;
  manager.clear();
  release.resolve();
  await manager.whenPersisted();
  const refreshed = new PipelineTraceManager(server.request);
  await refreshed.whenPersisted();
  assert.deepEqual(refreshed.getTraceHistory(), []);
  assert.deepEqual(server.calls, ['GET', 'POST', 'DELETE', 'GET']);
});

test('restore, save, and clear failures are visible and do not claim durable success', async () => {
  const failedRestore = new PipelineTraceManager(async () => Response.json({ error: 'Vault locked' }, { status: 423 }));
  await failedRestore.whenPersisted();
  assert.ok(getTracePersistenceStatus().includes('restore failed: Vault locked'));
  const server = memoryServer();
  const manager = new PipelineTraceManager((input, init) => init?.method
    ? Promise.resolve(Response.json({ error: 'Disk is read-only' }, { status: 500 }))
    : server.request(input, init));
  await manager.whenPersisted();
  manager.recordTrace(trace());
  await manager.whenPersisted();
  assert.equal(manager.getTraceHistory().length, 1);
  assert.ok(getTracePersistenceStatus().includes('save failed: Disk is read-only'));
  manager.clear();
  await manager.whenPersisted();
  assert.ok(getTracePersistenceStatus().includes('clear failed: Disk is read-only'));
});

test('trace HTTP routes validate requests and persist across independent clients', async () => {
  const dir = sandbox();
  const app = express();
  app.use(express.json());
  registerTraceRoutes(app, new TraceStore(() => path.join(dir, 'workspace.json')));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/api/traces`;
  try {
    const first = await fetch(url);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const initial = await first.json();
    assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
    const save = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generation: initial.generation, trace: trace() })
    });
    assert.equal(save.status, 200);
    assert.equal((await (await fetch(url)).json()).traces[0].id, 'turn-1');
    const cleared = await fetch(url, { method: 'DELETE' });
    assert.equal(cleared.status, 200);
    const stale = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generation: initial.generation, trace: trace('stale') })
    });
    assert.equal(stale.status, 409);
    assert.deepEqual((await (await fetch(url)).json()).traces, []);
  } finally {
    server.closeIdleConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Memory owns one combined probe/query search; Settings retains useful diagnostics and live traces', () => {
  const markup = renderToStaticMarkup(React.createElement(MemoryAndPromptsView, {
    memories: [], onAddMemory() {}, onUpdateMemory() {}, onToggleMemory() {}, onDeleteMemory() {}
  }));
  assert.ok(markup.includes('aria-label="Memory sections"'));
  for (const label of ['Probe &amp; Query', 'Directives', 'By meaning', 'Exact text', 'literal text']) {
    assert.ok(markup.includes(label), `${label} is visible in the unified Memory interface`);
  }
  for (const removed of ['Semantic Memory Probe', 'Database Explorer']) {
    assert.equal(markup.includes(removed), false, `${removed} is no longer a separate Memory section`);
  }
  const memorySource = fs.readFileSync('src/components/MemoryAndPromptsView.tsx', 'utf8');
  assert.ok(memorySource.includes('<MemoryProbePanel'));
  assert.equal(memorySource.includes('DatabaseQuerySettings'), false);
  const probeSource = fs.readFileSync('src/components/memory/MemoryProbePanel.tsx', 'utf8');
  assert.ok(probeSource.includes("fetch('/api/memory/probe'"), 'meaning mode uses the Nomic probe endpoint');
  assert.ok(probeSource.includes("fetch('/api/local-db/query'"), 'exact mode uses the literal record query endpoint');
  const settingsSource = fs.readFileSync('src/components/SettingsView.tsx', 'utf8');
  assert.equal(settingsSource.includes('DatabaseQuerySettings'), false, 'no duplicate query explorer in Settings');
  const instance = new LLMCPOrchestrator();
  instance.recordTrace(trace());
  const diagnostics = renderToStaticMarkup(React.createElement(OrchestratorSettingsSection, { orchestratorInstance: instance }));
  for (const text of ['Runtime Diagnostics', 'Live Turn Trace', 'Trace limits:', 'Memory failed', 'Stage details', 'Select a local Nomic model']) {
    assert.ok(diagnostics.includes(text), `${text} is exposed by diagnostics`);
  }
  const runtimeSource = fs.readFileSync('src/components/orchestrator/RuntimeDiagnosticsPanel.tsx', 'utf8');
  assert.ok(runtimeSource.includes('fetchRuntimeStatus('));
  assert.ok(runtimeSource.includes("fetch('/api/logs?limit=30'"));
  for (const forbidden of ['/api/chat', '/api/local-models/load', '/api/runtime/router/retry']) {
    assert.equal(runtimeSource.includes(forbidden), false, 'diagnostics do not send inference or startup commands');
  }
  const traceSource = fs.readFileSync('src/orchestrators/traceManager.ts', 'utf8');
  assert.equal(traceSource.includes('localStorage'), false);
  const serverSource = fs.readFileSync('server.ts', 'utf8');
  assert.ok(serverSource.indexOf('registerTraceRoutes(app,') > serverSource.indexOf("app.use('/api', createVaultLockMiddleware"));
});
