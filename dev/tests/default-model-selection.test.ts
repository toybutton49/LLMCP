import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pickDefaultChatModelId,
  pickDefaultNomicModelId
} from '../../src/utils/defaultModelSelection';

test('default chat model keeps a valid selection and otherwise picks the first installed model', () => {
  assert.equal(pickDefaultChatModelId(['LFM3', 'Qwen3.5-4B'], 'Qwen3.5-4B'), 'Qwen3.5-4B');
  assert.equal(pickDefaultChatModelId(['LFM3.gguf', 'Qwen3.5-4B'], ''), 'LFM3');
  assert.equal(pickDefaultChatModelId([], ''), '');
});

test('default Nomic model prefers the recommended file when several Nomic files exist', () => {
  assert.equal(
    pickDefaultNomicModelId([
      'nomic-embed-text-v1.5.Q4_K_M.gguf',
      'nomic-embed-text-v1.5.Q8_0.gguf'
    ], ''),
    'nomic-embed-text-v1.5.Q8_0.gguf'
  );
  assert.equal(
    pickDefaultNomicModelId(['nomic-embed-text-v1.5.Q4_K_M.gguf'], 'already-selected.gguf'),
    'already-selected.gguf'
  );
  assert.equal(pickDefaultNomicModelId(['bge-small.gguf'], ''), '');
});
