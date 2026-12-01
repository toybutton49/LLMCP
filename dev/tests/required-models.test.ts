import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEmbeddingModel } from '../../server/llamacpp/embeddingRetrieval';

test('embedding model resolution rejects non-Nomic models', () => {
  assert.equal(resolveEmbeddingModel('bge-m3.gguf'), null);
});
