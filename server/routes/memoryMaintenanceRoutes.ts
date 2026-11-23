import type { Express, Request, Response } from 'express';
import type { LocalDatabaseSchema } from '../db/localDatabase';
import { DIRECTIVE_TEXT } from '../../src/data/memoryUiText';
import { findSimilarDirectives, type DirectiveSimilarityRequest } from '../llamacpp/directiveSimilarity';
import type { ReindexStatus } from '../llamacpp/contextOffloadManager';
import { serverLogger } from '../config/logger';

export interface MemoryMaintenanceDependencies {
  findSimilar?: (localDb: LocalDatabaseSchema, request: DirectiveSimilarityRequest) => ReturnType<typeof findSimilarDirectives>;
  offload: { startReindexAll(): ReindexStatus | null; getReindexStatus(): ReindexStatus };
}

export function parseSimilarDirectivesRequest(body: unknown): DirectiveSimilarityRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Duplicate checks must be a JSON object.');
  }
  const input = body as Record<string, unknown>;
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) throw new Error('A nonempty directive text is required.');
  if (text.length > DIRECTIVE_TEXT.maxFactChars) throw new Error(DIRECTIVE_TEXT.tooLongError(DIRECTIVE_TEXT.maxFactChars));
  const request: DirectiveSimilarityRequest = { text };
  if (typeof input.title === 'string' && input.title.trim()) request.title = input.title.trim();
  if (typeof input.excludeId === 'string' && input.excludeId.trim()) request.excludeId = input.excludeId.trim();
  return request;
}

/** Nomic near-duplicate checks for directives and the one-click full memory re-index. */
export function registerMemoryMaintenanceRoutes(
  app: Express,
  getLocalDb: () => LocalDatabaseSchema,
  dependencies: MemoryMaintenanceDependencies
): void {
  const findSimilar = dependencies.findSimilar ?? ((localDb, request) => findSimilarDirectives(localDb, request));

  app.post('/api/memory/similar-directives', async (req: Request, res: Response) => {
    let request: DirectiveSimilarityRequest;
    try {
      request = parseSimilarDirectivesRequest(req.body);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
    try {
      const result = await findSimilar(getLocalDb(), request);
      serverLogger.info('context', 'memory.directive.duplicate_check', { matches: result.matches.length, threshold: result.threshold });
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      serverLogger.warn('context', 'memory.directive.duplicate_check.failed', { error: message });
      res.status(503).json({ error: message });
    }
  });

  app.post('/api/memory/reindex', (_req: Request, res: Response) => {
    const started = dependencies.offload.startReindexAll();
    if (!started) {
      res.status(409).json({ error: 'A memory re-index is already running.', ...dependencies.offload.getReindexStatus() });
      return;
    }
    res.status(202).json(started);
  });

  app.get('/api/memory/reindex', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(dependencies.offload.getReindexStatus());
  });
}
