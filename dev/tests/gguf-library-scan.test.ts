import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GGUF_SCAN_DEFAULTS, GGUF_SCAN_COPY } from '../../src/data/runtimeDefaults';
import { scanLocalFilesystemModels } from '../../server/db/modelScanner';
import { listGgufScanRoots, resolveDiscoveredGgufFilePath } from '../../server/db/ggufScanRoots';
import { buildRouterPreset } from '../../server/llamacpp/llamaRouter';
import { resolveModelFileOnDisk } from '../../server/llamacpp/llamaCppTtl';
import { resolveEmbeddingModel } from '../../server/llamacpp/embeddingRetrieval';
import { ggufFixture } from './gguf-fixture';

function isolateScanEnv(t: { after: (fn: () => void | Promise<void>) => void }) {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'gguf-library-'));
  const modelsDir = path.join(directory, 'models');
  const outsideDir = path.join(directory, 'outside');
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  const previous = {
    models: process.env.LLMCP_MODELS_DIR,
    db: process.env.LOCAL_DB_PATH
  };
  process.env.LLMCP_MODELS_DIR = modelsDir;
  process.env.LOCAL_DB_PATH = path.join(directory, 'workspace.json');
  t.after(async () => {
    if (previous.models === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previous.models;
    if (previous.db === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previous.db;
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        fs.rmSync(directory, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, modelsDir, outsideDir };
}

test('GGUF scan depth stays bounded at the nested models-folder limit', () => {
  assert.equal(GGUF_SCAN_DEFAULTS.maxDepth, 4, 'publisher/repo layouts inside the models folder need depth 4');
});

test('scan ignores GGUF files that live outside the LLMCP models folder', (t) => {
  const { modelsDir, outsideDir } = isolateScanEnv(t);
  const nested = path.join(outsideDir, 'library', 'publisher', 'repo');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'library-chat-Q4_K_M.gguf'), ggufFixture());
  fs.writeFileSync(path.join(modelsDir, 'local-chat-Q4_K_M.gguf'), ggufFixture());
  const scan = scanLocalFilesystemModels();
  assert.ok(scan.ggufModels.includes('local-chat-Q4_K_M'));
  assert.equal(scan.ggufModels.includes('library-chat-Q4_K_M'), false);
  assert.equal(listGgufScanRoots().length, 1);
  assert.equal(path.resolve(listGgufScanRoots()[0].realDirectory), fs.realpathSync(modelsDir));
});

test('missing models still scan the configured models folder only', (t) => {
  isolateScanEnv(t);
  const scan = scanLocalFilesystemModels();
  assert.deepEqual(scan.ggufModels, []);
  assert.equal(scan.scannedFolders.length, 1);
});

test('chat and embedding loaders resolve files from the models folder', (t) => {
  const { modelsDir } = isolateScanEnv(t);
  const chatFile = path.join(modelsDir, 'local-chat.gguf');
  const nomicFile = path.join(modelsDir, 'nomic-embed-local.gguf');
  fs.writeFileSync(chatFile, ggufFixture());
  fs.writeFileSync(nomicFile, ggufFixture('nomic-bert', true));
  const scan = scanLocalFilesystemModels();
  const chat = scan.ggufFiles.find((file) => file.id === 'local-chat');
  const embed = scan.embeddingFiles.find((file) => file.fileName === 'nomic-embed-local.gguf');
  assert.ok(chat);
  assert.ok(embed);
  assert.equal(fs.realpathSync(resolveDiscoveredGgufFilePath(chat)), fs.realpathSync(chatFile));
  assert.equal(resolveModelFileOnDisk('local-chat')?.fullPath, resolveDiscoveredGgufFilePath(chat));
  const loadedEmbed = resolveEmbeddingModel('nomic-embed-local.gguf');
  assert.ok(loadedEmbed);
  const preset = buildRouterPreset({ configs: {}, models: scan.ggufFiles, defaultModelId: 'local-chat' });
  assert.ok(preset.includes(`model = ${resolveDiscoveredGgufFilePath(chat)}`));
});

test('symlink or junction escapes from the models folder are rejected', (t) => {
  const { modelsDir, outsideDir } = isolateScanEnv(t);
  fs.writeFileSync(path.join(outsideDir, 'escaped-chat.gguf'), ggufFixture());
  const linkPath = path.join(modelsDir, 'escape-link');
  try {
    fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    assert.fail(`Could not create a directory link to verify escape rejection: ${error instanceof Error ? error.message : String(error)}`);
  }
  const scan = scanLocalFilesystemModels();
  assert.equal(scan.ggufModels.includes('escaped-chat'), false);
});

test('files deeper than the bounded scan depth are ignored', (t) => {
  const { modelsDir } = isolateScanEnv(t);
  const tooDeep = path.join(modelsDir, 'a', 'b', 'c', 'd', 'e', 'too-deep.gguf');
  fs.mkdirSync(path.dirname(tooDeep), { recursive: true });
  fs.writeFileSync(tooDeep, ggufFixture());
  const nestedOk = path.join(modelsDir, 'publisher', 'repo', 'depth-ok.gguf');
  fs.mkdirSync(path.dirname(nestedOk), { recursive: true });
  fs.writeFileSync(nestedOk, ggufFixture());
  const scan = scanLocalFilesystemModels();
  assert.ok(scan.ggufModels.includes('depth-ok'));
  assert.equal(scan.ggufModels.includes('too-deep'), false);
});

test('a GGUF locked by another process stays discoverable', async (t) => {
  if (process.platform !== 'win32') return;
  const { modelsDir } = isolateScanEnv(t);
  const chatFile = path.join(modelsDir, 'locked-chat-Q4_K_M.gguf');
  fs.writeFileSync(chatFile, ggufFixture());
  const locker = spawn('powershell.exe', [
    '-NoProfile',
    '-Command',
    `$f=[System.IO.File]::Open('${chatFile.replaceAll("'", "''")}','Open','Read','None'); while ($true) { Start-Sleep -Seconds 1 }`
  ], { stdio: 'ignore', windowsHide: true });
  const releaseLock = async () => {
    if (locker.pid) spawnSync('taskkill', ['/PID', String(locker.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else locker.kill();
    const { isGgufFileBusy } = await import('../../server/db/ggufMetadata');
    for (let i = 0; i < 40 && isGgufFileBusy(chatFile); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  t.after(releaseLock);
  try {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const { isGgufFileBusy } = await import('../../server/db/ggufMetadata');
    assert.equal(isGgufFileBusy(chatFile), true, 'the fixture must hold an exclusive lock');
    const scan = scanLocalFilesystemModels();
    assert.ok(scan.ggufModels.includes('locked-chat-Q4_K_M'), 'a locked GGUF must remain visible while llama.cpp holds the file');
  } finally {
    await releaseLock();
  }
});

test('settings copy keeps models in the LLMCP models folder', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const React = await import('react');
  const { GgufAndHardwareSection } = await import('../../src/components/settings/GgufAndHardwareSection');
  const markup = renderToStaticMarkup(React.createElement(GgufAndHardwareSection, {
    maxCpuThreads: 8,
    settings: { activeModelId: '', temperature: 0.3, topP: 0.9, enableThinking: true, thinkingBudget: 4096 },
    setSettings: () => {}, discoveredGgufs: [], scanMessage: null, actionLoading: null,
    onScanDirectory: () => {}, onContextLengthChange: () => {}
  }));
  assert.ok(markup.includes(GGUF_SCAN_COPY.refreshAction));
  assert.ok(markup.includes('LLMCP models folder') || markup.includes('./models') || markup.includes('models'));
  assert.ok(markup.includes('This screen does not upload model files'));
  assert.ok(markup.includes('vision projector'));
});
