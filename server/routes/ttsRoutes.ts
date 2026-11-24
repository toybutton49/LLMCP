// Local Text-to-Speech API routes (status, model scan, and offline WAV synthesis with a short idle TTL).
import type { Express } from 'express';
import { TTS_DEFAULTS } from '../../src/data/runtimeDefaults';
import { toAppErrorPayload } from '../../src/utils/appErrors';
import { sanitizeJsonObject } from '../../src/utils/endpointSecurity';
import { APP_ENV } from '../config/env';
import { serverLogger } from '../config/logger';
import type { LocalDatabaseSchema } from '../db/localDatabase';
import { getTtsStatus, synthesizeSpeechWav } from '../tts/kokoroTtsEngine';

export function registerTtsRoutes(
  app: Express,
  getLocalDb: () => LocalDatabaseSchema
): void {
  app.get('/api/tts/status', (_req, res) => {
    const localDb = getLocalDb();
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      getTtsStatus(
        localDb.engineSettings.ttsModelId,
        localDb.engineSettings.ttsVoice,
        localDb.engineSettings.ttsSpeed
      )
    );
  });

  app.post('/api/tts/scan', (_req, res) => {
    const localDb = getLocalDb();
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      getTtsStatus(
        localDb.engineSettings.ttsModelId,
        localDb.engineSettings.ttsVoice,
        localDb.engineSettings.ttsSpeed
      )
    );
  });

  app.post('/api/tts/speak', async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    const localDb = getLocalDb();
    const body = sanitizeJsonObject(req.body as Record<string, unknown>);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }
    if (text.length > TTS_DEFAULTS.maxInputChars) {
      res.status(400).json({
        error: `Speech chunk exceeds the ${TTS_DEFAULTS.maxInputChars}-character limit.`
      });
      return;
    }

    const voice = typeof body.voice === 'string' && body.voice.trim()
      ? body.voice.trim()
      : localDb.engineSettings.ttsVoice;
    const speed = typeof body.speed === 'number'
      ? body.speed
      : localDb.engineSettings.ttsSpeed;
    const modelId = typeof body.modelId === 'string' && body.modelId.trim()
      ? body.modelId.trim()
      : localDb.engineSettings.ttsModelId;
    // Voice keeps its own short idle TTL; an explicit non-negative ttlSeconds may only shorten it.
    const ttlSeconds =
      typeof body.ttlSeconds === 'number' && Number.isFinite(body.ttlSeconds) && body.ttlSeconds >= 0
        ? Math.min(body.ttlSeconds, APP_ENV.ttsIdleTtlSeconds)
        : APP_ENV.ttsIdleTtlSeconds;

    const abortController = new AbortController();
    const onResponseClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on('close', onResponseClose);

    try {
      const result = await synthesizeSpeechWav({
        text,
        voice,
        speed,
        modelId,
        ttlSeconds,
        signal: abortController.signal
      });
      if (abortController.signal.aborted || res.writableEnded) return;
      serverLogger.info('inference', 'tts.speak.complete', {
        modelId: result.modelId,
        voice: result.voice,
        speed: result.speed,
        ttlSeconds: result.ttlSeconds,
        durationMs: result.durationMs,
        synthMs: result.synthMs,
        wavBytes: result.wavBuffer.byteLength
      });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('X-TTS-Model', result.modelId);
      res.setHeader('X-TTS-Voice', result.voice);
      res.setHeader('X-TTS-Duration-Ms', String(result.durationMs));
      res.setHeader('X-TTS-Synth-Ms', String(result.synthMs));
      res.setHeader('X-TTS-TTL-Seconds', String(result.ttlSeconds));
      res.send(result.wavBuffer);
    } catch (error) {
      if (abortController.signal.aborted || res.writableEnded) return;
      serverLogger.error('inference', 'tts.speak.failed', error);
      res.status(503).json(
        toAppErrorPayload(error, {
          code: 'TTS_UNAVAILABLE',
          feature: 'Local Text-to-Speech',
          action: 'Verify the local Kokoro-82M ONNX model is present in ./models and retry.'
        })
      );
    } finally {
      res.off('close', onResponseClose);
    }
  });
}
