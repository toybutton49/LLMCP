import assert from 'node:assert/strict';
import { EmbeddingRetrieval, resolveEmbeddingModel } from '../../server/llamacpp/embeddingRetrieval';

const model = resolveEmbeddingModel('nomic-embed-text-v1.5.Q8_0.gguf');
assert.ok(model, 'Nomic model must be present for live verification');
const retrieval = new EmbeddingRetrieval();
try {
  const prefix = 'History and context. '.repeat(70);
  const vectors = await retrieval.indexDocuments({
    documents: [
      { id: 'one', title: 'Test', category: 'user', content: `${prefix}Rare pineapple bicycle.` },
      { id: 'two', title: 'Test', category: 'user', content: `${prefix}Quantum physics electromagnetism.` }
    ],
    dimensions: 768, batchSize: 512, normalize: true
  }, model);
  assert.equal(vectors.length, 2);
  assert.equal(vectors[0].vector.length, 768);
  assert.notDeepEqual(vectors[0].vector, vectors[1].vector, 'tail text must affect the real Nomic vector');
  console.log('Live Nomic indexed two long synthetic records; both vectors are 768-dimensional and their different tails affect the vectors.');
} finally {
  await retrieval.close();
}
