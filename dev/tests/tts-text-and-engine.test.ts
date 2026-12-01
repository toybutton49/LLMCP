import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KOKORO_VOICES,
  clampTtsSpeed,
  isKnownKokoroVoice,
  prepareTextForSpeech,
  splitSpeechChunks
} from '../../src/utils/ttsText';
import {
  resolveLocalTtsModel,
  scanLocalTtsModels
} from '../../server/tts/kokoroTtsEngine';
import { TTS_DEFAULTS } from '../../src/data/runtimeDefaults';

test('TTS text normalizer strips thinking traces, fenced code, and markdown formatting', () => {
  const markdown = [
    '<think>Internal reasoning that should never be spoken aloud.</think>',
    '# Summary Heading',
    '',
    'Here is **bold text**, `inlineCode()`, and a [Reference Link](https://example.com).',
    '',
    '```typescript',
    'const secret = 42;',
    'console.log(secret);',
    '```',
    '',
    '- First bullet point',
    '2. Second numbered point',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    '| Latency | 120 ms |'
  ].join('\n');

  const spoken = prepareTextForSpeech(markdown);
  assert.equal(spoken.includes('Internal reasoning'), false);
  assert.equal(spoken.includes('const secret'), false);
  assert.equal(spoken.includes('https://example.com'), false);
  assert.equal(spoken.includes('**'), false);
  assert.equal(spoken.includes('`'), false);
  assert.ok(spoken.includes('Summary Heading.'));
  assert.ok(spoken.includes('Here is bold text, inlineCode(), and a Reference Link.'));
  assert.ok(spoken.includes('Code block omitted.'));
  assert.ok(spoken.includes('First bullet point.'));
  assert.ok(spoken.includes('Second numbered point.'));
  assert.ok(spoken.includes('Metric: Latency; Value: 120 ms.'));

  const structured = prepareTextForSpeech([
    '| Setting | Value |',
    '| --- | --- |',
    '| Search | Enabled |',
    '',
    'Sources:',
    '- [Official guide](https://example.com/guide) [12]'
  ].join('\n'));
  assert.ok(structured.includes('Setting: Search; Value: Enabled.'));
  assert.ok(structured.includes('Official guide.'));
  assert.equal(structured.includes('https://'), false);
  assert.equal(structured.includes('[12]'), false);
});

test('TTS chunker splits multi-sentence text on sentence boundaries and wraps long sentences safely', () => {
  const multi =
    'Sentence one is concise. Sentence two adds a second point! Sentence three asks a question? ' +
    'Sentence four finishes the paragraph cleanly.';
  const chunks = splitSpeechChunks(multi, 90);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 90, `Chunk exceeded target length: ${chunk.length}`);
  }
  assert.equal(chunks.join(' '), multi);

  const oversized = Array.from({ length: 30 }, (_, i) => `word${i + 1}`).join(' ');
  const wrapped = splitSpeechChunks(oversized, 80);
  assert.ok(wrapped.length >= 3);
  for (const chunk of wrapped) {
    assert.ok(chunk.length <= 80, `Wrapped chunk exceeded target length: ${chunk.length}`);
  }
  assert.equal(wrapped.join(' '), oversized);
});

test('TTS voice and speed helpers validate bounds deterministically', () => {
  assert.ok(KOKORO_VOICES.length >= 10);
  assert.equal(isKnownKokoroVoice('af_heart'), true);
  assert.equal(isKnownKokoroVoice('bm_george'), true);
  assert.equal(isKnownKokoroVoice('unknown_voice_xyz'), false);

  assert.equal(clampTtsSpeed(1.0), 1.0);
  assert.equal(clampTtsSpeed(0.2), 0.7);
  assert.equal(clampTtsSpeed(3.5), 1.5);
  assert.equal(clampTtsSpeed(Number.NaN), 1.0);
  assert.equal(clampTtsSpeed(1.126), 1.13);
});

test('TTS model scanner rejects Git LFS pointers and requires real ONNX weights', (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-tts-scan-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const modelDir = path.join(tempRoot, 'Kokoro-82M-v1.0-ONNX');
  const onnxDir = path.join(modelDir, 'onnx');
  fs.mkdirSync(onnxDir, { recursive: true });
  fs.writeFileSync(path.join(modelDir, 'config.json'), '{}');
  fs.writeFileSync(path.join(modelDir, 'tokenizer.json'), '{}');
  // Write a tiny 134-byte LFS-style pointer file
  fs.writeFileSync(
    path.join(onnxDir, 'model_quantized.onnx'),
    'version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 89000000\n'
  );

  assert.deepEqual(scanLocalTtsModels(tempRoot), []);
  assert.throws(
    () => resolveLocalTtsModel(undefined, tempRoot),
    (err: unknown) => err instanceof Error && err.message.includes('Local TTS model not found')
  );

  // Replace with >1KB placeholder weight file
  fs.writeFileSync(path.join(onnxDir, 'model_quantized.onnx'), Buffer.alloc(2048, 7));
  const discovered = scanLocalTtsModels(tempRoot);
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].id, 'Kokoro-82M-v1.0-ONNX');
  assert.equal(discovered[0].dtype, 'q8');
  assert.equal(discovered[0].sizeBytes, 2048);

  const resolved = resolveLocalTtsModel('', tempRoot);
  assert.equal(resolved.id, 'Kokoro-82M-v1.0-ONNX');
  assert.throws(
    () => resolveLocalTtsModel('NonExistent-Model', tempRoot),
    (err: unknown) => err instanceof Error && err.message.includes('was not found')
  );
});

const isSingleSentence = (chunk: string) => !chunk.slice(0, -1).includes('. ');

test('TTS chunker opens with a short chunk and only merges sentences up to a gradual growth cap', () => {
  const sentences = Array.from({ length: 24 }, (_, i) => `Item ${i + 1} is short.`);
  const text = sentences.join(' ');
  const chunks = splitSpeechChunks(text);
  assert.equal(chunks.join(' '), text);
  assert.ok(chunks[0].length <= TTS_DEFAULTS.firstChunkChars, `First chunk too long to start quickly: ${chunks[0].length}`);
  for (let i = 1; i < chunks.length; i++) {
    assert.ok(chunks[i].length <= TTS_DEFAULTS.chunkTargetChars, `Chunk ${i} exceeded target: ${chunks[i].length}`);
    const allowed = Math.ceil(Math.max(chunks[i - 1].length, TTS_DEFAULTS.minChunkChars) * TTS_DEFAULTS.chunkGrowthFactor);
    assert.ok(chunks[i].length <= allowed, `Chunk ${i} grew faster than synthesis can prefetch: ${chunks[i].length} > ${allowed}`);
  }
  assert.ok(chunks[chunks.length - 2].length > chunks[0].length, 'Chunks should grow toward the target when sentences allow it');
});

test('TTS chunker slows chunk growth for faster speech so synthesis stays ahead of playback', () => {
  const sentences = Array.from({ length: 30 }, (_, i) => `Sentence ${i + 1} is short.`);
  const text = sentences.join(' ');
  const speed = 1.3;
  const fast = splitSpeechChunks(text, undefined, undefined, speed);
  const normal = splitSpeechChunks(text);
  assert.equal(fast.join(' '), text);
  const growth = Math.max(1, TTS_DEFAULTS.chunkGrowthFactor / speed);
  for (let i = 1; i < fast.length; i++) {
    if (isSingleSentence(fast[i])) continue;
    const allowed = Math.ceil(Math.max(fast[i - 1].length, TTS_DEFAULTS.minChunkChars) * growth);
    assert.ok(fast[i].length <= allowed, `Chunk ${i} at ${speed}x grew to ${fast[i].length} after ${fast[i - 1].length}`);
  }
  assert.ok(fast.length > normal.length, 'Faster speech should use more, smaller chunks than 1.0x speech');
});

test('TTS chunker grows from a short opening chunk gradually and never splits a sentence below the hard cap', () => {
  const longSentence = 'This single forecast sentence runs well past the opening chunk size but stays under the hard chunk cap.';
  const text = `Current weather in Denver. Rain is likely later today. Winds stay calm. ${Array.from({ length: 10 }, () => 'Rain is likely later today.').join(' ')} ${longSentence}`;
  const chunks = splitSpeechChunks(text);
  assert.equal(chunks.join(' '), text);
  for (let i = 1; i < chunks.length; i++) {
    if (isSingleSentence(chunks[i])) continue;
    const allowed = Math.ceil(Math.max(chunks[i - 1].length, TTS_DEFAULTS.minChunkChars) * TTS_DEFAULTS.chunkGrowthFactor);
    assert.ok(chunks[i].length <= allowed, `Chunk ${i} jumped to ${chunks[i].length} chars after a ${chunks[i - 1].length}-char chunk`);
  }
  assert.ok(chunks.includes(longSentence) || chunks.some((chunk) => chunk.endsWith(longSentence)), 'A sentence under the hard cap must not be split mid-sentence');
});