import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { getTtsStatus, synthesizeSpeechWav, unloadTtsEngine } from '../../server/tts/kokoroTtsEngine';
import { registerTtsRoutes } from '../../server/routes/ttsRoutes';
import { TTS_DEFAULTS } from '../../src/data/runtimeDefaults';
import type { LocalDatabaseSchema } from '../../server/db/localDatabase';

test('Offline Kokoro-82M engine synthesizes valid 24kHz WAV audio and serves /api/tts routes', async (t) => {
  t.after(() => unloadTtsEngine());
  const status = getTtsStatus();
  assert.equal(status.available, true, status.error || 'Local Kokoro weights should exist in ./models');
  assert.equal(status.modelId, 'Kokoro-82M-v1.0-ONNX');

  const synth = await synthesizeSpeechWav({
    text: '**Offline check**: local synthesis works cleanly.',
    voice: 'af_heart',
    speed: 1.05
  });
  assert.equal(synth.sampleRate, 24000);
  assert.ok(synth.durationMs > 200);
  assert.equal(synth.wavBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(synth.wavBuffer.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.ok(synth.wavBuffer.byteLength > 10000);

  const app = express();
  app.use(express.json());
  const db = {
    engineSettings: {
      ttsModelId: '',
      ttsVoice: 'af_heart',
      ttsSpeed: 1.0,
      modelTtlSeconds: 60
    }
  } as unknown as LocalDatabaseSchema;
  registerTtsRoutes(app, () => db);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  unloadTtsEngine();
  const statusRes = await fetch(`${baseUrl}/api/tts/status`);
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json() as {
    available: boolean;
    loaded: boolean;
    modelId: string;
    ttlSeconds: number;
  };
  assert.equal(statusBody.available, true);
  assert.equal(statusBody.loaded, false);
  assert.equal(statusBody.modelId, 'Kokoro-82M-v1.0-ONNX');
  // Voice has its own short idle TTL that is independent of the chat model TTL (60s here).
  assert.equal(TTS_DEFAULTS.idleTtlSeconds, 10);
  assert.equal(statusBody.ttlSeconds, TTS_DEFAULTS.idleTtlSeconds);

  const scanRes = await fetch(`${baseUrl}/api/tts/scan`, { method: 'POST' });
  assert.equal(scanRes.status, 200);
  const scanBody = await scanRes.json() as { loaded: boolean };
  assert.equal(scanBody.loaded, false);

  // The manual preload route was removed; synthesis loads the voice on demand.
  const warmRes = await fetch(`${baseUrl}/api/tts/warm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(warmRes.status, 404);
  assert.equal(getTtsStatus().loaded, false);

  const badRes = await fetch(`${baseUrl}/api/tts/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ' })
  });
  assert.equal(badRes.status, 400);

  const speakRes = await fetch(`${baseUrl}/api/tts/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Ready to speak locally.', voice: 'bm_george', speed: 1.0 })
  });
  assert.equal(speakRes.status, 200);
  assert.ok((speakRes.headers.get('content-type') || '').includes('audio/wav'));
  assert.equal(speakRes.headers.get('x-tts-voice'), 'bm_george');
  assert.equal(speakRes.headers.get('x-tts-ttl-seconds'), String(TTS_DEFAULTS.idleTtlSeconds));
  const wavBytes = Buffer.from(await speakRes.arrayBuffer());
  assert.equal(wavBytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wavBytes.subarray(8, 12).toString('ascii'), 'WAVE');

  const afterSpeakStatus = await (await fetch(`${baseUrl}/api/tts/status`)).json() as { loaded: boolean };
  assert.equal(afterSpeakStatus.loaded, true);

  // Mid-utterance chunks never stretch the voice TTL; chunk prefetch keeps the worker busy instead.
  const midStreamRes = await fetch(`${baseUrl}/api/tts/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'First chunk in multi-chunk playback.', hasMoreChunks: true })
  });
  assert.equal(midStreamRes.status, 200);
  assert.equal(midStreamRes.headers.get('x-tts-ttl-seconds'), String(TTS_DEFAULTS.idleTtlSeconds));

  // Zero-second TTL unloads immediately after synthesis completes.
  const zeroTtlRes = await fetch(`${baseUrl}/api/tts/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Unload immediately.', voice: 'af_heart', speed: 1.0, ttlSeconds: 0 })
  });
  assert.equal(zeroTtlRes.status, 200);
  assert.equal(zeroTtlRes.headers.get('x-tts-ttl-seconds'), '0');
  const afterZeroTtlStatus = await (await fetch(`${baseUrl}/api/tts/status`)).json() as { loaded: boolean };
  assert.equal(afterZeroTtlStatus.loaded, false);

  // Positive TTL keeps model loaded briefly then auto-unloads after expiry.
  const shortTtlResult = await synthesizeSpeechWav({
    text: 'Short TTL timer check.',
    voice: 'af_heart',
    speed: 1.0,
    ttlSeconds: 1
  });
  assert.equal(shortTtlResult.ttlSeconds, 1);
  assert.equal(getTtsStatus().loaded, true);
  await new Promise((resolve) => setTimeout(resolve, 1250));
  assert.equal(getTtsStatus().loaded, false);
});
