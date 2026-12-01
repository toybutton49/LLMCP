import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {
  DEFAULT_LLAMA_CPP_MODEL_CONFIG, getLlamaCppLoadOptions, getMaxCpuThreads,
  normalizeModelConfigs, resolveModelConfig
} from '../../server/db/modelConfigs';
import { HARDWARE_DEFAULTS } from '../../src/data/runtimeDefaults';

test('CPU maximum exposes logical parallelism available to the process, not a static UI ceiling', (t) => {
  assert.equal(getMaxCpuThreads(), os.availableParallelism());
  t.mock.method(os, 'availableParallelism', () => 128);
  assert.equal(getMaxCpuThreads(), 128);
  assert.equal(normalizeModelConfigs({ model: { threads: 120 } }).model.threads, 120);
});

test('normalization clamps finite, invalid and missing CPU thread values to available logical cores', (t) => {
  t.mock.method(os, 'availableParallelism', () => 3);
  for (const [threads, expected] of [
    [999, 3], [0, 1], [-5, 1], [1.6, 2], [NaN, Math.min(3, DEFAULT_LLAMA_CPP_MODEL_CONFIG.threads)],
    [Infinity, Math.min(3, DEFAULT_LLAMA_CPP_MODEL_CONFIG.threads)],
    ['32', Math.min(3, DEFAULT_LLAMA_CPP_MODEL_CONFIG.threads)],
    [undefined, Math.min(3, DEFAULT_LLAMA_CPP_MODEL_CONFIG.threads)]
  ]) {
    assert.equal(normalizeModelConfigs({ model: { threads } }).model.threads, expected);
  }
});

test('model resolution and load options clamp stale configs after CPU availability changes without mutating callers', (t) => {
  const config = { ...DEFAULT_LLAMA_CPP_MODEL_CONFIG, threads: 48 };
  t.mock.method(os, 'availableParallelism', () => 2);
  assert.equal(resolveModelConfig({ model: config }, 'model').threads, 2);
  assert.equal(resolveModelConfig({ fallback: config }, 'missing', 'fallback').threads, 2);
  assert.equal(resolveModelConfig(undefined, 'missing').threads, Math.min(2, HARDWARE_DEFAULTS.threads));
  assert.equal(getLlamaCppLoadOptions(config)?.threads, 2);
  assert.equal(config.threads, 48);
  assert.equal(getLlamaCppLoadOptions(), undefined);
  t.mock.method(os, 'availableParallelism', () => 1);
  assert.equal(getLlamaCppLoadOptions(config)?.threads, 1);
});
