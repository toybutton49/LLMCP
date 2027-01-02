import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GgufAndHardwareSection, formatGgufDisplayName, sortDiscoveredGgufsBySize } from '../../src/components/settings/GgufAndHardwareSection';
import { registerNativeAndQueryRoutes } from '../../server/routes/nativeAndQueryRoutes';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeMemoryEmbeddingConfig } from '../../server/db/localDatabase';
import { scanLocalFilesystemModels } from '../../server/db/modelScanner';
import { embeddingRetrieval, resolveEmbeddingModel } from '../../server/llamacpp/embeddingRetrieval';
import { DEFAULT_MEMORY_EMBEDDING_CONFIG } from '../../src/hooks/workspaceStateDefaults';
import { StorageOrchestrator } from '../../src/orchestrators/storageOrchestrator';
import { ggufFixture } from './gguf-fixture';

test('fresh workspaces have zero hardcoded model filenames and discover installed auxiliary models dynamically', async (t) => {
  const fresh = new StorageOrchestrator().createFreshInstallSnapshot().memoryEmbeddingConfig;
  for (const config of [fresh, DEFAULT_MEMORY_EMBEDDING_CONFIG, normalizeMemoryEmbeddingConfig({}), normalizeMemoryEmbeddingConfig({ embeddingModel: '' })]) {
    assert.equal(config.embeddingModel, '');
    assert.equal(config.embeddingDimensions, 768);
  }
  assert.deepEqual(fresh, DEFAULT_MEMORY_EMBEDDING_CONFIG, 'client and storage defaults share one source');
  assert.deepEqual(normalizeMemoryEmbeddingConfig({}), DEFAULT_MEMORY_EMBEDDING_CONFIG, 'server and client defaults share one source');
  const anotherSnapshot = new StorageOrchestrator().createFreshInstallSnapshot().memoryEmbeddingConfig;
  fresh.embeddingModel = 'custom-embedding.gguf';
  assert.equal(anotherSnapshot.embeddingModel, '', 'fresh snapshots must not share mutable settings');
  assert.equal(DEFAULT_MEMORY_EMBEDDING_CONFIG.embeddingModel, '');
  assert.equal(normalizeMemoryEmbeddingConfig({}).embeddingModel, '');
  const selected = normalizeMemoryEmbeddingConfig({ embeddingModel: 'missing-nomic.gguf' });
  assert.equal(selected.embeddingModel, 'missing-nomic.gguf');
  const cleared = normalizeMemoryEmbeddingConfig({ embeddingModel: '' }, selected);
  assert.equal(cleared.embeddingModel, '');

  const testRoot = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(testRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(testRoot, 'dynamic-discovery-'));
  const previousModelsDir = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = path.relative(process.cwd(), directory);
  t.after(() => {
    if (previousModelsDir === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previousModelsDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const embeddingFile = 'custom-nomic-embed-text-v2.Q8_0.gguf';
  const projectorFile = 'mmproj-Custom-Vision-Q8_0.gguf';
  fs.writeFileSync(path.join(directory, embeddingFile), ggufFixture('nomic-bert', true));
  fs.writeFileSync(path.join(directory, projectorFile), ggufFixture('clip'));

  const discovered = scanLocalFilesystemModels();
  assert.ok(discovered.embeddingModels.includes(embeddingFile));
  assert.ok(!discovered.ggufModels.includes(embeddingFile.slice(0, -5)));
  assert.ok(!discovered.ggufModels.includes(projectorFile.slice(0, -5)), 'projector weights are never chat models');
  assert.ok(!discovered.embeddingModels.includes(projectorFile), 'projector weights are never embedding models');
  assert.ok(discovered.projectorFiles.some((file) => file.fileName === projectorFile), 'projector files are indexed for vision pairing');
  assert.ok(resolveEmbeddingModel(embeddingFile));
  assert.equal('ocrFiles' in discovered, false);
});

test('default embeddingRetrieval keeps the CPU Nomic server warm between retrievals', async () => {
  // The embedder stays available for 2 minutes so the next chat turn does not reload Nomic.
  assert.equal((embeddingRetrieval as unknown as { idleMs: number }).idleMs, 120000);
});

test('unfetched embedding weights report Git LFS recovery', async (t) => {
  const testRoot = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(testRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(testRoot, 'lfs-test-'));
  const previousModelsDir = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = path.relative(process.cwd(), directory);
  t.after(() => {
    if (previousModelsDir === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previousModelsDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const pointer = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + '0'.repeat(64) + '\nsize 100\n';
  const embeddingName = `${path.basename(directory)}-nomic-embed-text.gguf`;
  fs.writeFileSync(path.join(directory, embeddingName), pointer);
  assert.throws(
    () => resolveEmbeddingModel(embeddingName),
    (err: Error) => err.message.includes('Git LFS pointer') && err.message.includes('git lfs pull')
  );
});

test('model setup bounds selectable CPU threads to the server hardware', () => {
  const render = (maxCpuThreads: number | null) => renderToStaticMarkup(React.createElement(GgufAndHardwareSection, {
    maxCpuThreads,
    settings: { activeModelId: '', temperature: 0.3, topP: 0.9,
      enableThinking: true, thinkingBudget: 4096, llamaThreads: 256 },
    setSettings: () => {}, discoveredGgufs: [], scanMessage: null, actionLoading: null,
    onScanDirectory: () => {}, onContextLengthChange: () => {}
  }));
  const markup = render(4);
  const controlTag = (html: string) => {
    const id = html.indexOf('id="settings-cpu-threads"');
    assert.ok(id >= 0);
    return html.slice(html.lastIndexOf('<input', id), html.indexOf('>', id) + 1);
  };
  const control = controlTag(markup);
  assert.ok(control);
  assert.ok(control.includes('max="4"'));
  assert.ok(control.includes('value="4"'), 'a config from a larger PC is clamped for this PC');
  assert.ok(markup.includes('4 CPU threads available'));
  const detecting = controlTag(render(null));
  assert.ok(detecting.includes('disabled=""'), 'selection waits for real hardware metadata');
});

test('model selector sorts valid chat GGUF files from smallest to largest', () => {
  const models = [
    { id: 'large', sizeBytes: 8_000_000_000 },
    { id: 'unknown' },
    { id: 'small-b', sizeBytes: 1_500_000_000 },
    { id: 'small-a', sizeBytes: 1_500_000_000 }
  ];
  assert.deepEqual(
    sortDiscoveredGgufsBySize(models).map((model) => model.id),
    ['small-a', 'small-b', 'large', 'unknown']
  );
  assert.deepEqual(models.map((model) => model.id), ['large', 'unknown', 'small-b', 'small-a']);
});

test('model selector presents readable names without changing the stored model ID', () => {
  assert.equal(
    formatGgufDisplayName({
      id: 'Qwen3.5-9b-Q4_K_M',
      fileName: 'Qwen3.5-9b-Q4_K_M.gguf',
      quantization: 'Q4_K_M'
    }),
    'Qwen 3.5 9B'
  );
  assert.equal(
    formatGgufDisplayName({
      id: 'gemma-4-12B-it-Q4_K_M',
      quantization: 'Q4_K_M'
    }),
    'Gemma 4 12B'
  );
  assert.equal(
    formatGgufDisplayName({
      id: 'LFM3-Omni-2B-Q8_0',
      quantization: 'Q8_0'
    }),
    'LFM3 Omni 2B'
  );
});

test('model setup explains manual placement and rejects metadata-only imports', async () => {
  const markup = renderToStaticMarkup(React.createElement(GgufAndHardwareSection, {
    maxCpuThreads: 8,
    settings: { activeModelId: '', temperature: 0.3, topP: 0.9,
      enableThinking: true, thinkingBudget: 4096 },
    setSettings: () => {}, discoveredGgufs: [], scanMessage: null, actionLoading: null,
    onScanDirectory: () => {}, onContextLengthChange: () => {}
  }));
  assert.ok(markup.includes('This screen does not upload model files'));
  assert.ok(markup.includes('Download GGUF files from Hugging Face'));
  assert.ok(!markup.includes('Import .GGUF into'));

  const app = express();
  registerNativeAndQueryRoutes(app, () => { throw new Error('No database mutation expected'); });
  const layers: Array<{ route?: { path: string; stack: Array<{ handle: (req: object, res: object) => void }> } }> =
    app._router.stack;
  const route = layers.find((layer) => layer.route?.path === '/api/native/import-gguf')?.route;
  assert.ok(route);
  let status = 200;
  let response: { error?: string } = {};
  const res = {
    status(code: number) { status = code; return this; },
    json(body: { error?: string }) { response = body; }
  };
  route.stack[0].handle({ body: { fileName: 'missing.gguf', sizeBytes: 123 } }, res);
  assert.equal(status, 410);
  assert.ok(response.error?.includes('Model upload is retired'));
});
