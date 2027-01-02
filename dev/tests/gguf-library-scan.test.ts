import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GGUF_SCAN_DEFAULTS, GGUF_SCAN_COPY } from '../../src/data/runtimeDefaults';
import { scanLocalFilesystemModels } from '../../server/db/modelScanner';
import { listGgufScanRoots, resolveDiscoveredGgufFilePath } from '../../server/db/ggufScanRoots';
import { ensureLocalDb, saveLocalDb } from '../../server/db/localDatabase';
import { buildRouterPreset } from '../../server/llamacpp/llamaRouter';
import { resolveModelFileOnDisk } from '../../server/llamacpp/llamaCppTtl';
import { resolveEmbeddingModel } from '../../server/llamacpp/embeddingRetrieval';
import { ggufFixture } from './gguf-fixture';

function isolateScanEnv(t: { after: (fn: () => void) => void }) {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'gguf-library-'));
  const modelsDir = path.join(directory, 'models');
  const libraryHome = path.join(directory, 'home');
  const dbFile = path.join(directory, 'workspace.json');
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.mkdirSync(libraryHome, { recursive: true });
  const previous = {
    models: process.env.LLMCP_MODELS_DIR,
    home: process.env.LLMCP_GGUF_LIBRARY_HOME,
    db: process.env.LOCAL_DB_PATH
  };
  process.env.LLMCP_MODELS_DIR = modelsDir;
  process.env.LLMCP_GGUF_LIBRARY_HOME = libraryHome;
  process.env.LOCAL_DB_PATH = dbFile;
  t.after(() => {
    if (previous.models === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previous.models;
    if (previous.home === undefined) delete process.env.LLMCP_GGUF_LIBRARY_HOME;
    else process.env.LLMCP_GGUF_LIBRARY_HOME = previous.home;
    if (previous.db === undefined) delete process.env.LOCAL_DB_PATH;
    else process.env.LOCAL_DB_PATH = previous.db;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, modelsDir, libraryHome, dbFile };
}

function writeWellKnownChat(libraryHome: string, fileName: string, architecture = 'llama', pooling = false) {
  const nested = path.join(libraryHome, '.lmstudio', 'models', 'publisher', 'repo');
  fs.mkdirSync(nested, { recursive: true });
  const filePath = path.join(nested, fileName);
  fs.writeFileSync(filePath, ggufFixture(architecture, pooling));
  return filePath;
}

test('GGUF scan depth stays bounded at the centralized nested-library limit', () => {
  assert.equal(GGUF_SCAN_DEFAULTS.maxDepth, 4, 'LM Studio publisher/repo layouts need depth 4 and no unbounded walk');
});

test('scan finds a chat GGUF in a well-known local library folder outside ./models', (t) => {
  const { modelsDir, libraryHome } = isolateScanEnv(t);
  const outsideFile = writeWellKnownChat(libraryHome, 'library-chat-Q4_K_M.gguf');
  const scan = scanLocalFilesystemModels();
  assert.ok(
    scan.ggufModels.includes('library-chat-Q4_K_M'),
    'discovery limited to the configured models folder would miss already-installed local GGUFs'
  );
  const found = scan.ggufFiles.find((file) => file.id === 'library-chat-Q4_K_M');
  assert.ok(found);
  assert.equal(path.resolve(found.resolvedPath || ''), path.resolve(outsideFile));
  assert.equal(fs.existsSync(path.resolve(modelsDir, 'library-chat-Q4_K_M.gguf')), false);
  assert.ok(scan.scannedFolders.some((folder) => folder.toLowerCase().includes('.lmstudio')));
});

test('missing well-known library folders do not fail the scan', (t) => {
  isolateScanEnv(t);
  const scan = scanLocalFilesystemModels();
  assert.deepEqual(scan.ggufModels, []);
  assert.ok(Array.isArray(scan.scannedFolders));
  assert.equal(scan.scannedFolders.length >= 1, true);
  assert.equal(listGgufScanRoots().every((root) => fs.existsSync(root.realDirectory)), true);
});

test('an outside-root GGUF resolves to its real path for chat and embedding loaders', (t) => {
  const { libraryHome } = isolateScanEnv(t);
  const outsideChat = fs.mkdtempSync(path.join(os.tmpdir(), 'gguf-outside-chat-'));
  const chatFile = path.join(outsideChat, 'outside-chat.gguf');
  const nomicFile = path.join(outsideChat, 'nomic-embed-outside.gguf');
  fs.writeFileSync(chatFile, ggufFixture());
  fs.writeFileSync(nomicFile, ggufFixture('nomic-bert', true));
  t.after(() => fs.rmSync(outsideChat, { recursive: true, force: true }));

  const db = ensureLocalDb();
  db.engineSettings.extraGgufScanRoots = [outsideChat];
  saveLocalDb(db);

  const scan = scanLocalFilesystemModels();
  const chat = scan.ggufFiles.find((file) => file.id === 'outside-chat');
  const embed = scan.embeddingFiles.find((file) => file.fileName === 'nomic-embed-outside.gguf');
  assert.ok(chat, 'configured extra folders must be scanned');
  assert.ok(embed, 'embedding models in extra folders must be discoverable');
  const chatReal = resolveDiscoveredGgufFilePath(chat);
  const embedReal = resolveDiscoveredGgufFilePath(embed);
  assert.equal(fs.realpathSync(chatReal), fs.realpathSync(chatFile));
  assert.equal(fs.realpathSync(embedReal), fs.realpathSync(nomicFile));
  assert.equal(resolveModelFileOnDisk('outside-chat')?.fullPath, chatReal);
  const loadedEmbed = resolveEmbeddingModel('nomic-embed-outside.gguf');
  assert.ok(loadedEmbed);
  assert.equal(fs.realpathSync(loadedEmbed.fullPath), fs.realpathSync(nomicFile));
  const preset = buildRouterPreset({ configs: {}, models: scan.ggufFiles, defaultModelId: 'outside-chat' });
  assert.ok(preset.includes(`model = ${chatReal}`), 'the llama.cpp preset must use the real file path outside the workspace');
  void libraryHome;
});

test('symlink or junction escapes from the owning root are rejected', (t) => {
  const { modelsDir, directory } = isolateScanEnv(t);
  const outsideDir = path.join(directory, 'outside-secret');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'escaped-chat.gguf'), ggufFixture());
  const linkPath = path.join(modelsDir, 'escape-link');
  try {
    fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    assert.fail(`Could not create a directory link to verify escape rejection: ${error instanceof Error ? error.message : String(error)}`);
  }
  const scan = scanLocalFilesystemModels();
  assert.equal(
    scan.ggufModels.includes('escaped-chat'),
    false,
    'a link that resolves outside the owning root must not be scanned'
  );
});

test('duplicate filenames keep the primary models directory copy', (t) => {
  const { modelsDir, libraryHome } = isolateScanEnv(t);
  fs.writeFileSync(path.join(modelsDir, 'shared-name.gguf'), ggufFixture());
  writeWellKnownChat(libraryHome, 'shared-name.gguf');
  const scan = scanLocalFilesystemModels();
  const kept = scan.ggufFiles.find((file) => file.fileName === 'shared-name.gguf');
  assert.ok(kept);
  assert.equal(fs.realpathSync(resolveDiscoveredGgufFilePath(kept)), fs.realpathSync(path.join(modelsDir, 'shared-name.gguf')));
  assert.ok(
    scan.filenameCollisions.some((collision) => collision.fileName === 'shared-name.gguf'),
    'the skipped duplicate must be reported instead of silently loading the other file'
  );
});

test('configured extra folders win over well-known folders for the same filename', (t) => {
  const { directory, libraryHome } = isolateScanEnv(t);
  const extraDir = path.join(directory, 'extra-library');
  fs.mkdirSync(extraDir, { recursive: true });
  fs.writeFileSync(path.join(extraDir, 'shared-extra.gguf'), ggufFixture());
  writeWellKnownChat(libraryHome, 'shared-extra.gguf');
  const db = ensureLocalDb();
  db.engineSettings.extraGgufScanRoots = [extraDir];
  saveLocalDb(db);
  const scan = scanLocalFilesystemModels();
  const kept = scan.ggufFiles.find((file) => file.fileName === 'shared-extra.gguf');
  assert.ok(kept);
  assert.equal(fs.realpathSync(resolveDiscoveredGgufFilePath(kept)), fs.realpathSync(path.join(extraDir, 'shared-extra.gguf')));
});

test('files deeper than the bounded scan depth are ignored', (t) => {
  const { libraryHome } = isolateScanEnv(t);
  const tooDeep = path.join(
    libraryHome,
    '.lmstudio',
    'models',
    'a',
    'b',
    'c',
    'd',
    'e',
    'too-deep.gguf'
  );
  fs.mkdirSync(path.dirname(tooDeep), { recursive: true });
  fs.writeFileSync(tooDeep, ggufFixture());
  const nestedOk = writeWellKnownChat(libraryHome, 'depth-ok.gguf');
  const scan = scanLocalFilesystemModels();
  assert.ok(scan.ggufModels.includes('depth-ok'), `nested library file should be found: ${nestedOk}`);
  assert.equal(scan.ggufModels.includes('too-deep'), false, 'scan depth must stay bounded');
});

test('settings copy no longer claims models must live in only the configured directory', async () => {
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
  assert.ok(markup.includes('additional local folders that exist'));
  assert.ok(markup.includes('This screen does not upload model files'));
  assert.ok(markup.includes('does not download them'));
  assert.equal(markup.includes('Put local'), false);
});
