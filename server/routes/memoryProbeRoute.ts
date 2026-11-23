import type { Express, Request, Response } from 'express';
import type { LocalDatabaseSchema } from '../db/localDatabase';
import { MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { probeWorkspaceMemory } from '../llamacpp/octoMemoryRetrieval';
import { serverLogger } from '../config/logger';

export type MemoryProbeScope = 'all' | 'memories' | 'conversations';

export interface MemoryProbeRequest {
  query: string;
  scope: MemoryProbeScope;
  topK: number;
}

export function parseMemoryProbeRequest(body: unknown): MemoryProbeRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Memory probe requests must be a JSON object.');
  }
  const input = body as Record<string, unknown>;
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (!query) throw new Error('A nonempty query is required.');
  if (query.length > MEMORY_PROBE_DEFAULTS.maxQueryChars) {
    throw new Error(`Queries are limited to ${MEMORY_PROBE_DEFAULTS.maxQueryChars} characters.`);
  }
  const scope = input.scope === undefined ? 'all' : input.scope;
  if (scope !== 'all' && scope !== 'memories' && scope !== 'conversations') {
    throw new Error('Scope must be all, memories, or conversations.');
  }
  const requestedTopK = input.topK === undefined ? MEMORY_PROBE_DEFAULTS.userTopK : Number(input.topK);
  if (!Number.isInteger(requestedTopK) || requestedTopK < 1 || requestedTopK > MEMORY_PROBE_DEFAULTS.maxTopK) {
    throw new Error(`topK must be a whole number from 1 to ${MEMORY_PROBE_DEFAULTS.maxTopK}.`);
  }
  return { query, scope, topK: requestedTopK };
}

export function registerMemoryProbeRoute(
  app: Express,
  getLocalDb: () => LocalDatabaseSchema,
  runProbe: typeof probeWorkspaceMemory = probeWorkspaceMemory
): void {
  app.post('/api/memory/probe', async (req: Request, res: Response) => {
    let request: MemoryProbeRequest;
    try {
      request = parseMemoryProbeRequest(req.body);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
    const localDb = getLocalDb();
    try {
      const result = await runProbe(localDb, {
        query: request.query,
        scope: request.scope === 'all' ? 'memory_context' : request.scope,
        topK: request.topK,
        minCosineScore: localDb.memoryEmbeddingConfig.minScore,
        hybridDenseWeight: localDb.memoryEmbeddingConfig.hybridDenseWeight
      });
      serverLogger.info('context', 'memory.probe.user', {
        scope: request.scope,
        searchedRecords: result.searchedRecords,
        hits: result.hits.length,
        durationMs: result.durationMs
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        query: result.query,
        queryCuid: result.queryCuid,
        scope: request.scope,
        topK: request.topK,
        minScore: localDb.memoryEmbeddingConfig.minScore,
        model: result.model,
        dimensions: result.dimensions,
        totalIndexedRecords: result.totalIndexedRecords,
        searchedRecords: result.searchedRecords,
        durationMs: result.durationMs,
        hits: result.hits.map((hit) => ({
          cuid: hit.cuid,
          recordType: hit.recordType,
          originRole: hit.originRole,
          role: hit.role,
          title: hit.title,
          text: hit.text,
          sessionId: hit.sessionId,
          sessionTitle: hit.sessionTitle,
          cosineScore: hit.cosineScore,
          hybridScore: hit.hybridScore,
          pinned: Boolean(hit.pinned),
          createdAt: hit.createdAt
        }))
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      serverLogger.warn('context', 'memory.probe.user.failed', { error: message });
      res.status(503).json({ error: message });
    }
  });
}
