import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  localDownloadFolderName,
  normalizeGgufFilePath,
  normalizeRepoId,
  normalizeSearchQuery
} from '../../server/models/huggingFaceIds';
import { assertAllowedHuggingFaceUrl, huggingFaceFetch } from '../../server/models/huggingFaceHttp';
import { listHuggingFaceGgufFiles, searchHuggingFaceGgufModels } from '../../server/models/huggingFaceCatalog';
import {
  getDownloadStatus,
  resetHuggingFaceDownloadStateForTests,
  startHuggingFaceDownload
} from '../../server/models/huggingFaceDownload';
import { deleteManagedModelFile, listManagedLibraryFiles } from '../../server/models/managedModelFiles';
import { scanLocalFilesystemModels } from '../../server/db/modelScanner';
import { ggufFixture } from './gguf-fixture';

function isolateModels(t: { after: (fn: () => void) => void }) {
  const root = path.join(process.cwd(), '.test-data');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'hf-library-'));
  const modelsDir = path.join(directory, 'models');
  const libraryHome = path.join(directory, 'home');
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.mkdirSync(libraryHome, { recursive: true });
  const previous = {
    models: process.env.LLMCP_MODELS_DIR,
    home: process.env.LLMCP_GGUF_LIBRARY_HOME
  };
  process.env.LLMCP_MODELS_DIR = modelsDir;
  process.env.LLMCP_GGUF_LIBRARY_HOME = libraryHome;
  t.after(() => {
    resetHuggingFaceDownloadStateForTests();
    if (previous.models === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previous.models;
    if (previous.home === undefined) delete process.env.LLMCP_GGUF_LIBRARY_HOME;
    else process.env.LLMCP_GGUF_LIBRARY_HOME = previous.home;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { modelsDir, libraryHome };
}

async function waitForDownload(): Promise<void> {
  for (let i = 0; i < 80; i++) {
    const status = getDownloadStatus();
    if (!status.active && status.last) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Download did not finish in time.');
}

function threwMessage(run: () => void): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('Expected the call to fail.');
}

test('Hugging Face identifiers reject traversal and keep GGUF paths bounded', () => {
  assert.equal(normalizeRepoId('nomic-ai/nomic-embed-text-v1.5-GGUF'), 'nomic-ai/nomic-embed-text-v1.5-GGUF');
  assert.ok(threwMessage(() => normalizeRepoId('../secret/model')).includes('invalid'));
  assert.ok(threwMessage(() => normalizeGgufFilePath('../weights.gguf')).includes('invalid'));
  assert.ok(threwMessage(() => normalizeGgufFilePath('notes.txt')).includes('gguf'));
  assert.equal(normalizeGgufFilePath('nomic-embed-text-v1.5.Q8_0.gguf'), 'nomic-embed-text-v1.5.Q8_0.gguf');
  assert.equal(localDownloadFolderName('nomic-ai/nomic-embed-text-v1.5-GGUF'), 'nomic-ai--nomic-embed-text-v1.5-GGUF');
  assert.equal(normalizeSearchQuery(''), '');
  assert.equal(normalizeSearchQuery('  qwen gguf  '), 'qwen gguf');
});

test('Hugging Face HTTP allowlist blocks non-Hub redirects', async () => {
  assert.equal(assertAllowedHuggingFaceUrl('https://huggingface.co/api/models').hostname, 'huggingface.co');
  assert.ok(threwMessage(() => assertAllowedHuggingFaceUrl('https://example.com/model.gguf')).includes('Blocked'));
  let redirectError = '';
  try {
    await huggingFaceFetch('https://huggingface.co/start', {}, async () => new Response(null, {
      status: 302,
      headers: { location: 'https://evil.example/steal' }
    }));
  } catch (error) {
    redirectError = error instanceof Error ? error.message : String(error);
  }
  assert.ok(redirectError.includes('Blocked Hugging Face redirect'));
});

test('Hugging Face catalog search and file listing keep only usable GGUF records', async () => {
  const hits = await searchHuggingFaceGgufModels('nomic embed', async (url) => {
    assert.ok(String(url).includes('/api/models?'));
    return Response.json([
      { id: 'nomic-ai/nomic-embed-text-v1.5-GGUF', downloads: 12, likes: 3, pipeline_tag: 'sentence-similarity' },
      { id: 'bad', downloads: 1 }
    ]);
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].repoId, 'nomic-ai/nomic-embed-text-v1.5-GGUF');

  const files = await listHuggingFaceGgufFiles('nomic-ai/nomic-embed-text-v1.5-GGUF', 'main', async () => Response.json([
    { type: 'file', path: 'README.md', size: 10 },
    { type: 'file', path: 'nomic-embed-text-v1.5.Q8_0.gguf', size: 146146432, lfs: { oid: 'a'.repeat(64), size: 146146432 } }
  ]));
  assert.equal(files.length, 1);
  assert.equal(files[0].fileName, 'nomic-embed-text-v1.5.Q8_0.gguf');
  assert.equal(files[0].sizeBytes, 146146432);
});

test('Hugging Face download writes a verified GGUF into the managed models folder', async (t) => {
  const { modelsDir } = isolateModels(t);
  const fixture = ggufFixture('nomic-bert', true);
  const sha256 = createHash('sha256').update(fixture).digest('hex');
  const fetchImpl = async (url: string) => {
    if (String(url).includes('/tree/')) {
      return Response.json([{
        type: 'file',
        path: 'nomic-embed-text-v1.5.Q8_0.gguf',
        size: fixture.length,
        lfs: { oid: sha256, size: fixture.length }
      }]);
    }
    return new Response(Uint8Array.from(fixture), { status: 200, headers: { 'content-length': String(fixture.length) } });
  };

  const started = await startHuggingFaceDownload({
    repoId: 'nomic-ai/nomic-embed-text-v1.5-GGUF',
    filePath: 'nomic-embed-text-v1.5.Q8_0.gguf'
  }, fetchImpl);
  assert.equal(started.state, 'downloading');
  await waitForDownload();
  const status = getDownloadStatus();
  assert.equal(status.last?.state, 'completed', status.last?.error);
  const saved = path.join(modelsDir, 'nomic-ai--nomic-embed-text-v1.5-GGUF', 'nomic-embed-text-v1.5.Q8_0.gguf');
  assert.equal(fs.existsSync(saved), true);
  const scan = scanLocalFilesystemModels();
  assert.ok(scan.embeddingModels.includes('nomic-embed-text-v1.5.Q8_0.gguf'));
  const library = listManagedLibraryFiles();
  assert.equal(library.some((file) => file.fileName === 'nomic-embed-text-v1.5.Q8_0.gguf' && file.managed), true);
  deleteManagedModelFile('nomic-embed-text-v1.5.Q8_0.gguf');
  assert.equal(fs.existsSync(saved), false);
});

test('library delete refuses files that live outside the managed models folder', async (t) => {
  const { libraryHome } = isolateModels(t);
  const externalDir = path.join(libraryHome, '.lmstudio', 'models');
  fs.mkdirSync(externalDir, { recursive: true });
  fs.writeFileSync(path.join(externalDir, 'external-chat.gguf'), ggufFixture());
  assert.ok(threwMessage(() => deleteManagedModelFile('external-chat.gguf')).includes('models folder'));
  assert.equal(fs.existsSync(path.join(externalDir, 'external-chat.gguf')), true);
});
