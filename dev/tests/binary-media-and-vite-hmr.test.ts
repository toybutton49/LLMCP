import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { isBinaryMimeType, isBinaryContent, isBinaryOrImageFile } from '../../src/utils/binaryGuards';
import { buildMemoryChunks } from '../../src/utils/memory/memoryVectorIndex';

const ROOT_DIR = process.cwd();

test('Binary Media Guard: isBinaryOrImageFile identifies image and binary extensions and mime types', () => {
  assert.equal(isBinaryOrImageFile('Screenshot 2026-11-10 193954.png'), true);
  assert.equal(isBinaryOrImageFile('diagram.jpg'), true);
  assert.equal(isBinaryOrImageFile('photo.jpeg'), true);
  assert.equal(isBinaryOrImageFile('animation.gif'), true);
  assert.equal(isBinaryOrImageFile('graphic.webp'), true);
  assert.equal(isBinaryOrImageFile('icon.ico'), true);
  assert.equal(isBinaryOrImageFile('manual.pdf'), true);
  assert.equal(isBinaryOrImageFile('bundle.zip'), true);
  assert.equal(isBinaryOrImageFile('archive.tar.gz'), true);
  assert.equal(isBinaryOrImageFile('native.wasm'), true);
  assert.equal(isBinaryOrImageFile('model.gguf'), true);

  assert.equal(isBinaryOrImageFile('notes.txt'), false);
  assert.equal(isBinaryOrImageFile('README.md'), false);
  assert.equal(isBinaryOrImageFile('schema.json'), false);
  assert.equal(isBinaryOrImageFile('localDatabase.ts'), false);
  assert.equal(isBinaryOrImageFile('App.tsx'), false);
  assert.equal(isBinaryOrImageFile('pipeline.py'), false);
  assert.equal(isBinaryOrImageFile('data.csv'), false);

  assert.equal(isBinaryMimeType('image/png'), true);
  assert.equal(isBinaryMimeType('image/jpeg'), true);
  assert.equal(isBinaryMimeType('application/pdf'), true);
  assert.equal(isBinaryMimeType('application/octet-stream'), true);
  assert.equal(isBinaryMimeType('text/plain'), false);
  assert.equal(isBinaryMimeType('application/json'), false);
});

test('Binary Media Guard: isBinaryContent detects garbled binary byte sequences and null characters', () => {
  const binaryGarbage = '\u0013=wG\uFFFD\uFFFD\u000BM\uFFFDy\u0014:i\u000b\u0007\nT\u0000\u000brJ\u0016';
  assert.equal(isBinaryContent(binaryGarbage), true);

  const cleanText = '# Application Architecture\nThis is a standard markdown document without binary data.\n\nKey features: zero regex and local first.';
  assert.equal(isBinaryContent(cleanText), false);

  const codeSample = 'function calculateTotal(items: number[]): number {\n  return items.reduce((sum, n) => sum + n, 0);\n}\n';
  assert.equal(isBinaryContent(codeSample), false);

  const nullByteString = 'prefix\u0000suffix';
  assert.equal(isBinaryContent(nullByteString), true);
});

test('Binary Media Guard: memory chunking skips binary and image records', () => {
  const chunks = buildMemoryChunks([
    { id: 'd1', title: 'architecture.png', category: 'Diagram', content: '\u0089PNG\u0000\u0000\u0000' },
    { id: 'd2', title: 'notes', category: 'Memory', content: '[Binary Media: diagram.png]' },
    { id: 'd3', title: 'overview', category: 'Memory', content: 'Text memory explaining component boundaries.' }
  ], 420, 60);

  assert.equal(chunks.length, 1, 'Only text records must be chunked for embedding');
  assert.equal(chunks[0].docTitle, 'overview');
  assert.deepEqual(chunks[0].vector, [], 'Chunks wait for model embeddings instead of carrying placeholder vectors');
});

test('Client memory barrel excludes the server-only vector database', () => {
  const barrel = fs.readFileSync(path.join(ROOT_DIR, 'src', 'utils', 'memory', 'index.ts'), 'utf8');
  assert.ok(!barrel.includes("export * from './octoVectorDatabase'"));
});

test('React State Warning Prevention: LlamaCppEngineSettings does not call parent state setters during render updater', () => {
  const settingsFilePath = path.join(ROOT_DIR, 'src', 'components', 'settings', 'LlamaCppEngineSettings.tsx');
  const content = fs.readFileSync(settingsFilePath, 'utf-8');

  // Verify that setLocalSettings pure updater does not execute props.onUpdateModelTtl
  assert.equal(
    content.includes('setLocalSettings((prev) => {\n      const next'),
    false,
    'setLocalSettings must not contain multi-step callback with parent side effects'
  );
  assert.ok(
    content.includes('setLocalSettings(updater);'),
    'updateSettings must pass updater directly to setLocalSettings'
  );
});

test('Vite HMR WebSocket Connection: server.ts binds server before Vite and passes ws.server to avoid port 24678', () => {
  const serverPath = path.join(ROOT_DIR, 'server.ts');
  const serverContent = fs.readFileSync(serverPath, 'utf-8');

  assert.ok(
    serverContent.includes('const server = http.createServer(app);'),
    'server.ts must create http.Server before Vite initialization'
  );
  assert.ok(
    serverContent.includes('ws: { server }'),
    'server.ts must attach Vite WebSocket server to the Express http.Server'
  );
  assert.ok(
    serverContent.includes('isHmrDisabled'),
    'server.ts must handle DISABLE_HMR environment flag'
  );
});

test('Vite HMR WebSocket Connection: live WebSocket upgrade binds to main application port', async () => {
  const app = express();
  const server = http.createServer(app);
  const vite = await createViteServer({
    server: {
      middlewareMode: true,
      ws: { server }
    },
    appType: 'spa'
  });
  app.use(vite.middlewares);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  assert.ok(port > 0, 'Server must bind to an ephemeral port');

  try {
    const res = await fetch(`http://127.0.0.1:${port}/@vite/client`);
    const clientJs = await res.text();
    assert.equal(clientJs.includes('24678'), false, 'Client code must not contain port 24678');

    const tokenPrefix = 'const wsToken = "';
    const startIdx = clientJs.indexOf(tokenPrefix);
    let wsToken = '';
    if (startIdx !== -1) {
      const endIdx = clientJs.indexOf('"', startIdx + tokenPrefix.length);
      wsToken = clientJs.substring(startIdx + tokenPrefix.length, endIdx);
    }
    assert.ok(wsToken.length > 0, 'Must extract valid WebSocket security token');

    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${wsToken}`, 'vite-hmr');
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => {
        ws.close();
        resolve();
      };
      ws.onerror = (err) => {
        reject(err);
      };
    });
  } finally {
    await vite.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
