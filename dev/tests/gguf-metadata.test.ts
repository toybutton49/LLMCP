import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyGgufRole, readGgufMetadata } from '../../server/db/ggufMetadata';
import { scanLocalFilesystemModels } from '../../server/db/cryptoAndModels';
import { ggufFixture } from './gguf-fixture';

function str(value: string): Buffer {
  const body = Buffer.from(value, 'utf8');
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(body.length));
  return Buffer.concat([len, body]);
}

function u32(value: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value);
  return b;
}

function u64(value: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(value));
  return b;
}

function writeGguf(name: string, kvs: Buffer[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gguf-meta-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(kvs.length), ...kvs]));
  return file;
}

const archKv = (arch: string) => Buffer.concat([str('general.architecture'), u32(8), str(arch)]);
const tokensKv = Buffer.concat([str('tokenizer.ggml.tokens'), u32(9), u32(8), u64(2), str('a'), str('bc')]);

test('GGUF role comes from metadata, not the filename', () => {
  const projector = writeGguf('model.gguf', [archKv('clip')]);
  const embedding = writeGguf('chat-sounding.gguf', [
    archKv('bert'),
    tokensKv,
    Buffer.concat([str('bert.pooling_type'), u32(4), u32(1)])
  ]);
  const chat = writeGguf('mmproj-looking.gguf', [archKv('llama'), tokensKv]);
  try {
    assert.equal(classifyGgufRole(projector), 'projector');
    assert.equal(classifyGgufRole(embedding), 'embedding');
    assert.equal(readGgufMetadata(embedding)?.architecture, 'bert');
    assert.equal(classifyGgufRole(chat), 'chat');
  } finally {
    for (const f of [projector, embedding, chat]) fs.rmSync(path.dirname(f), { recursive: true, force: true });
  }
});

test('GGUF classification returns null for non-GGUF files', () => {
  const file = writeGguf('bad.gguf', []);
  fs.writeFileSync(file, 'not a gguf');
  try {
    assert.equal(classifyGgufRole(file), null);
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('model discovery rejects renamed text, LFS pointers, unsupported headers and truncated metadata', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gguf-discovery-'));
  const previous = process.env.LLMCP_MODELS_DIR;
  process.env.LLMCP_MODELS_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.LLMCP_MODELS_DIR;
    else process.env.LLMCP_MODELS_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const valid = ggufFixture();
  const unsupported = Buffer.from(valid);
  unsupported.writeUInt32LE(99, 4);
  const malformed = {
    'renamed.gguf': Buffer.from('This is not model data'),
    'partial.gguf': Buffer.from('GGUF'),
    'lfs.gguf': Buffer.from('version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 100\n'),
    'future.gguf': unsupported,
    'truncated.gguf': valid.subarray(0, valid.length - 1)
  };
  for (const [name, content] of Object.entries(malformed)) fs.writeFileSync(path.join(dir, name), content);
  fs.writeFileSync(path.join(dir, 'valid-chat.gguf'), valid);
  fs.writeFileSync(path.join(dir, 'nomic-embed-valid.gguf'), ggufFixture('nomic-bert', true));
  const result = scanLocalFilesystemModels();
  assert.deepEqual(result.ggufModels, ['valid-chat']);
  assert.deepEqual(result.embeddingModels, ['nomic-embed-valid.gguf']);
  assert.deepEqual(result.rejectedFiles.map((file) => file.fileName).sort(), Object.keys(malformed).sort());
  assert.ok(result.rejectedFiles.find((file) => file.fileName === 'lfs.gguf')?.error.includes('git lfs pull'));
});
