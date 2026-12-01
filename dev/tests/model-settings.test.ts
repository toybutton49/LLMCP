import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { ensureLocalDb, saveLocalDb, type LocalDatabaseSchema } from '../../server/db/localDatabase';
import { DEFAULT_LLAMA_CPP_MODEL_CONFIG, normalizeModelConfigs, resolveModelConfig } from '../../server/db/modelConfigs';
import {
  buildRouterPreset, ensureLlamaRouter, hasManagedRouter, stopManagedRouterAsync, stopRouterChildProcess
} from '../../server/llamacpp/llamaRouter';
import { stopLlamaChildProcess } from '../../server/llamacpp/processLifecycle';
import type { DiscoveredGgufFile } from '../../server/db/cryptoAndModels';
import { registerNativeAndQueryRoutes } from '../../server/routes/nativeAndQueryRoutes';

type ConfigRouteHandler = (
  req: { body: Record<string, unknown> },
  res: { status(code: number): unknown; json(body: Record<string, unknown>): void }
) => void | Promise<void>;

interface ExpressRouteLayer {
  route?: {
    path: string;
    methods?: Record<string, boolean>;
    stack: Array<{ handle: ConfigRouteHandler }>;
  };
}

const models: DiscoveredGgufFile[] = [
  { id: 'Qwen4B', fileName: 'Qwen4B.gguf', relativePath: './models/Qwen4B.gguf', sizeBytes: 1, quantization: 'Q4_K_M' },
  { id: 'Gemma', fileName: 'Gemma.gguf', relativePath: './models/Gemma.gguf', sizeBytes: 1, quantization: 'Q4_K_M' }
];

test('owned llama children stop gracefully', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  });
  await once(child, 'spawn');
  try {
    await stopLlamaChildProcess(child, { errorMessage: 'Temporary server stop failed.' });
    assert.ok(child.exitCode !== null || child.signalCode !== null);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'close');
    }
  }
});

test('owned llama children report shutdown failures and escalate when graceful termination fails', async (t) => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  });
  await once(child, 'spawn');
  const originalKill = child.kill.bind(child);
  try {
    const refused = t.mock.method(child, 'kill', () => false);
    try {
      await assert.rejects(
        stopLlamaChildProcess(child, { errorMessage: 'Temporary server stop failed.', rejectOnFailedKill: true }),
        (error: unknown) => error instanceof Error && error.message === 'Temporary server stop failed.'
      );
      await assert.rejects(
        stopRouterChildProcess(child, 500, 30),
        (error: unknown) => error instanceof Error && error.message.includes('within 30ms')
      );
      assert.equal(child.exitCode, null, 'the refused signal must not be reported as a successful stop');
    } finally {
      refused.mock.restore();
    }

    const signalError = new Error('test signal failure');
    const thrown = t.mock.method(child, 'kill', () => { throw signalError; });
    try {
      await assert.rejects(
        stopRouterChildProcess(child, 500, 1000),
        (error: unknown) => error instanceof Error && error.cause === signalError
      );
    } finally {
      thrown.mock.restore();
    }

    const emitted = t.mock.method(child, 'kill', () => {
      child.emit('error', signalError);
      return false;
    });
    try {
      await assert.rejects(
        stopRouterChildProcess(child, 500, 1000),
        (error: unknown) => error instanceof Error && error.cause === signalError
      );
    } finally {
      emitted.mock.restore();
    }

    const stubborn = t.mock.method(child, 'kill', (signal?: NodeJS.Signals | number) =>
      signal === 'SIGKILL' ? originalKill(signal) : false
    );
    try {
      await stopRouterChildProcess(child, 30, 3000);
      assert.ok(child.exitCode !== null || child.signalCode !== null, 'forced shutdown must stop the owned child');
    } finally {
      stubborn.mock.restore();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      originalKill('SIGKILL');
      await once(child, 'close');
    }
  }
});

test('a failed managed-router shutdown retains ownership and its preset for retry', async (t) => {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'router-shutdown-'));
  const modelsDir = path.join(directory, 'models');
  fs.mkdirSync(modelsDir);
  const previousModelsDir = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = modelsDir;
  const tmpdir = t.mock.method(os, 'tmpdir', () => directory);
  let ownedChild: ChildProcess | undefined;
  t.after(async () => {
    try {
      await stopManagedRouterAsync(100, 3000);
      if (ownedChild && ownedChild.exitCode === null && ownedChild.signalCode === null) {
        ownedChild.kill('SIGKILL');
        await once(ownedChild, 'close');
      }
    } finally {
      tmpdir.mock.restore();
      if (previousModelsDir === undefined) delete process.env.LLMCP_MODELS_DIR;
      else process.env.LLMCP_MODELS_DIR = previousModelsDir;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  const reservation = net.createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const address = reservation.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const script = `const http = require('node:http'); http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/health' ? { pid: process.pid } : { data: [{ id: 'fixture' }] }));
  }).listen(${address.port}, '127.0.0.1');`;
  await ensureLlamaRouter(baseUrl, async () => ({ bin: process.execPath, subcommand: ['-e', script, '--'] }));
  assert.equal(hasManagedRouter(), true);
  const health = await (await fetch(`${baseUrl}/health`)).json() as { pid: number };
  const presetDir = fs.readdirSync(directory).find((name) => name.startsWith('llmcp-router-'));
  assert.ok(presetDir);

  const originalKill = ChildProcess.prototype.kill;
  const refused = t.mock.method(ChildProcess.prototype, 'kill', function (this: ChildProcess, signal?: NodeJS.Signals | number) {
    if (this.pid === health.pid) {
      ownedChild = this;
      return false;
    }
    return originalKill.call(this, signal);
  });
  try {
    await assert.rejects(
      stopManagedRouterAsync(500, 30),
      (error: unknown) => error instanceof Error && error.message.includes('within 30ms')
    );
    assert.equal(hasManagedRouter(), true, 'the still-running router must remain managed');
    assert.ok(fs.existsSync(path.join(directory, presetDir, 'models.ini')), 'the live router keeps its preset');
  } finally {
    refused.mock.restore();
  }
  await stopManagedRouterAsync(100, 3000);
  assert.equal(hasManagedRouter(), false);
  assert.equal(fs.existsSync(path.join(directory, presetDir)), false);
});

test('managed router applies global context and GPU settings to every chat model', () => {
  const config = { contextSize: 4096, gpuLayers: -1, flashAttention: true, threads: 8 };
  const preset = buildRouterPreset({
    configs: { Qwen4B: config },
    models,
    defaultModelId: 'Qwen4B'
  });
  assert.ok(preset.includes('ctx-size = 4096'));
  assert.ok(preset.includes('n-gpu-layers = -1'));
  assert.equal(preset.split('n-gpu-layers = -1').length - 1, 2);
  assert.ok(preset.includes('[Gemma]'));
});

test('new models inherit full GPU offload and the default context ceiling', () => {
  const preset = buildRouterPreset({ configs: {}, models, defaultModelId: '' });
  assert.ok(preset.includes(`ctx-size = ${DEFAULT_LLAMA_CPP_MODEL_CONFIG.contextSize}`));
  assert.ok(preset.includes(`n-gpu-layers = ${DEFAULT_LLAMA_CPP_MODEL_CONFIG.gpuLayers}`));
  assert.deepEqual(resolveModelConfig(undefined, 'new-model'), DEFAULT_LLAMA_CPP_MODEL_CONFIG);
});

test('global settings can be normalized for multiple model IDs', () => {
  const configs = normalizeModelConfigs({
    Qwen4B: { contextSize: 4096, gpuLayers: -1, threads: 8, flashAttention: true },
    Gemma: { contextSize: 4096, gpuLayers: -1, threads: 8, flashAttention: true }
  });
  assert.deepEqual(configs.Qwen4B, configs.Gemma);
});

test('model settings enforce the hardware controls exposed by the UI', () => {
  const config = normalizeModelConfigs({
    model: { contextSize: 4096, gpuLayers: 999, threads: 8, flashAttention: true }
  }).model;
  assert.equal(config.gpuLayers, 128);
});

test('model configuration endpoint applies global settings to a model list in one save', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'model-config-test-'));
  const previousPath = process.env.LOCAL_DB_PATH;
  const databaseFilePath = path.relative(process.cwd(), path.join(directory, 'db.json')).split('\\').join('/');
  t.after(() => {
    if (previousPath === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previousPath;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  process.env.LOCAL_DB_PATH = databaseFilePath;
  const db = structuredClone(ensureLocalDb()) as LocalDatabaseSchema;
  db.engineSettings.databaseFilePath = databaseFilePath;
  saveLocalDb(db);

  const app = express();
  registerNativeAndQueryRoutes(app, () => db);
  const layers = (app as unknown as { _router: { stack: ExpressRouteLayer[] } })._router.stack;
  const route = layers.find((layer) =>
    layer.route?.path === '/api/native/model-configs' && layer.route.methods?.post
  )?.route;
  assert.ok(route);
  const handler = route.stack[0].handle;
  let responseStatus = 200;
  await handler({
    body: {
      modelIds: ['Qwen4B', 'Gemma'],
      contextSize: 4096,
      gpuLayers: -1,
      threads: 8,
      flashAttention: true
    }
  }, {
    status(code) {
      responseStatus = code;
      return this;
    },
    json() {}
  });
  assert.equal(responseStatus, 200);
  assert.deepEqual(db.engineSettings.modelConfigs?.Qwen4B, db.engineSettings.modelConfigs?.Gemma);
  assert.equal(db.engineSettings.modelConfigs?.Qwen4B.contextSize, 4096);
  assert.equal(db.engineSettings.modelConfigs?.Qwen4B.gpuLayers, -1);
});

test('global settings rebuild the managed router and reload its active model', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'managed-config-test-'));
  const previousPath = process.env.LOCAL_DB_PATH;
  const databaseFilePath = path.relative(process.cwd(), path.join(directory, 'db.json')).split('\\').join('/');
  t.after(() => {
    if (previousPath === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previousPath;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  process.env.LOCAL_DB_PATH = databaseFilePath;
  const db = structuredClone(ensureLocalDb()) as LocalDatabaseSchema;
  db.engineSettings.databaseFilePath = databaseFilePath;
  db.engineSettings.activeModelId = 'Gemma';
  saveLocalDb(db);

  let ensuredUrl = '';
  let reloadedModelId = '';
  let loadOptions: unknown;
  const app = express();
  registerNativeAndQueryRoutes(app, () => db, {
    hasManagedServer: () => true,
    ensureRouter: async (baseUrl) => { ensuredUrl = baseUrl; },
    getLoadedModel: () => 'Qwen4B',
    reloadModel: async (modelId, ttlSeconds, options) => {
      reloadedModelId = modelId;
      loadOptions = options;
      return {
        success: true,
        modelId,
        modelPath: './models/Qwen4B.gguf',
        ttlSeconds: ttlSeconds ?? 1800,
        command: 'test',
        executedAt: new Date().toISOString()
      };
    }
  });
  const layers = (app as unknown as { _router: { stack: ExpressRouteLayer[] } })._router.stack;
  const route = layers.find((layer) =>
    layer.route?.path === '/api/native/model-configs' && layer.route.methods?.post
  )?.route;
  assert.ok(route);
  const handler = route.stack[0].handle;
  let responseStatus = 200;
  let responseBody: Record<string, unknown> = {};
  await new Promise<void>((resolve) => {
    void handler({
      body: {
        modelIds: ['Qwen4B', 'Gemma'],
        contextSize: 4096,
        gpuLayers: -1,
        threads: 8,
        flashAttention: true
      }
    }, {
      status(code) {
        responseStatus = code;
        return this;
      },
      json(body) {
        responseBody = body;
        resolve();
      }
    });
  });
  assert.equal(responseStatus, 200);
  assert.equal(ensuredUrl, 'http://127.0.0.1:8080');
  assert.equal(reloadedModelId, 'Qwen4B');
  assert.deepEqual(loadOptions, {
    contextSize: 4096,
    gpuLayers: -1,
    threads: 8,
    flashAttention: true
  });
  assert.equal(responseBody.runtimeApplied, true);
  assert.equal(responseBody.loadedModelId, 'Qwen4B');
});
