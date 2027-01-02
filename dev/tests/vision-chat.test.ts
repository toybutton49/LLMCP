import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { scanLocalFilesystemModels } from '../../server/db/modelScanner';
import { pairVisionProjector, resolveVisionProjectorForModel, modelSupportsVision } from '../../server/models/visionProjectors';
import { buildRouterPreset } from '../../server/llamacpp/llamaRouter';
import { formatProvidersList } from '../../server/llamacpp/llamaCppEngine';
import { saveChatImage, readChatImage } from '../../server/vision/chatImageStore';
import { assertVisionReady, hydrateVisionMessages } from '../../server/routes/chatVisionPayload';
import { isChatImageId } from '../../src/utils/chatImages';
import { ggufFixture } from './gguf-fixture';

function isolateModels(t: { after: (fn: () => void) => void }) {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'vision-'));
  const modelsDir = path.join(directory, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  const previous = {
    models: process.env.LLMCP_MODELS_DIR,
    db: process.env.LOCAL_DB_PATH
  };
  process.env.LLMCP_MODELS_DIR = modelsDir;
  process.env.LOCAL_DB_PATH = path.join(directory, 'workspace.json');
  t.after(() => {
    if (previous.models === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previous.models;
    if (previous.db === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previous.db;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { modelsDir };
}

test('a chat model pairs with the mmproj file in the same models folder', (t) => {
  const { modelsDir } = isolateModels(t);
  const folder = path.join(modelsDir, 'vision-demo');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'Demo-Vision-Q4_K_M.gguf'), ggufFixture());
  fs.writeFileSync(path.join(folder, 'mmproj-Demo-Vision-BF16.gguf'), ggufFixture('clip'));
  const scan = scanLocalFilesystemModels();
  const chat = scan.ggufFiles.find((file) => file.id === 'Demo-Vision-Q4_K_M');
  assert.ok(chat);
  const projector = pairVisionProjector(chat, scan.projectorFiles, scan.ggufFiles);
  assert.ok(projector);
  assert.equal(projector.fileName, 'mmproj-Demo-Vision-BF16.gguf');
  const resolved = resolveVisionProjectorForModel('Demo-Vision-Q4_K_M');
  assert.ok(resolved);
  const preset = buildRouterPreset({ models: scan.ggufFiles, projectors: scan.projectorFiles });
  assert.ok(preset.includes('mmproj = '));
  assert.ok(preset.includes('mmproj-offload = off'));
});

test('chat images are stored locally and hydrated only for vision-ready models', async (t) => {
  const { modelsDir } = isolateModels(t);
  const folder = path.join(modelsDir, 'vision-demo');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'Demo-Vision-Q4_K_M.gguf'), ggufFixture());
  fs.writeFileSync(path.join(folder, 'mmproj-Demo-Vision-BF16.gguf'), ggufFixture('clip'));
  const png = await sharp({
    create: { width: 32, height: 24, channels: 3, background: { r: 200, g: 40, b: 40 } }
  }).png().toBuffer();
  const stored = await saveChatImage({
    fileName: 'swatch.png',
    mimeType: 'image/png',
    dataBase64: png.toString('base64')
  });
  assert.equal(isChatImageId(stored.id), true);
  assert.ok(readChatImage(stored.id));
  const messages = [{ role: 'user', content: 'What color is this?', imageIds: [stored.id] }];
  assert.doesNotThrow(() => assertVisionReady('Demo-Vision-Q4_K_M', messages));
  const hydrated = hydrateVisionMessages([
    ...messages,
    { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', function: { name: 'system_context', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call-1', content: 'clock' }
  ]);
  const content = hydrated[0].content;
  assert.ok(Array.isArray(content));
  assert.equal((content as Array<{ type: string }>)[1].type, 'image_url');
  assert.equal(hydrated[1].tool_calls !== undefined, true);
  assert.equal(hydrated[2].tool_call_id, 'call-1');
});

test('image chat fails when the selected model has no projector in the models folder', (t) => {
  const { modelsDir } = isolateModels(t);
  fs.writeFileSync(path.join(modelsDir, 'text-only.gguf'), ggufFixture());
  assert.throws(
    () => assertVisionReady('text-only', [{ role: 'user', content: 'look', imageIds: ['a'.repeat(32)] }]),
    (error: unknown) => error instanceof Error && error.message.includes('vision projector')
  );
});

test('a lone mmproj does not make every chat model in the same folder vision-capable', (t) => {
  const { modelsDir } = isolateModels(t);
  fs.writeFileSync(path.join(modelsDir, 'text-only.gguf'), ggufFixture());
  fs.writeFileSync(path.join(modelsDir, 'Demo-Vision-Q4_K_M.gguf'), ggufFixture());
  fs.writeFileSync(path.join(modelsDir, 'mmproj-Demo-Vision-BF16.gguf'), ggufFixture('clip'));
  assert.equal(modelSupportsVision('Demo-Vision-Q4_K_M'), true);
  assert.equal(modelSupportsVision('text-only'), false);
  assert.throws(
    () => assertVisionReady('text-only', [{ role: 'user', content: 'look', imageIds: ['a'.repeat(32)] }]),
    (error: unknown) => error instanceof Error && error.message.includes('vision projector')
  );
  const folder = path.join(modelsDir, 'generic-mmproj');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'Qwen-Vision-Q4_K_M.gguf'), ggufFixture());
  fs.writeFileSync(path.join(folder, 'mmproj-BF16.gguf'), ggufFixture('clip'));
  assert.equal(modelSupportsVision('Qwen-Vision-Q4_K_M'), true);
  const providers = formatProvidersList(
    { engineSettings: { llamaCppBaseUrl: 'http://127.0.0.1:8081' } } as never,
    { ggufModels: ['text-only', 'Demo-Vision-Q4_K_M', 'Qwen-Vision-Q4_K_M'], llamaCppReachable: true }
  );
  const listed = providers[0]?.models || [];
  assert.equal(listed.find((model) => model.id === 'Demo-Vision-Q4_K_M')?.visionReady, true);
  assert.equal(listed.find((model) => model.id === 'text-only')?.visionReady, false);
});

test('chat image store accepts a PNG whose browser mime type is missing or generic', async (t) => {
  isolateModels(t);
  const png = await sharp({
    create: { width: 16, height: 12, channels: 3, background: { r: 10, g: 20, b: 30 } }
  }).png().toBuffer();
  const stored = await saveChatImage({
    fileName: 'clip.png',
    mimeType: 'application/octet-stream',
    dataBase64: png.toString('base64')
  });
  assert.equal(isChatImageId(stored.id), true);
  assert.ok(readChatImage(stored.id));
});
