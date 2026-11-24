// Web, Agent, Sandbox, and built-in tool routes.
import type { Express } from 'express';
import { getRegisteredToolPlugins, invokeToolCallByName } from '../../src/tools';
import {
  extractUrlsFromText,
  validateSafeWebUrl
} from '../../src/utils/webTools';
import type { LocalDatabaseSchema } from '../../server-db';
import { sanitizeObjectBody } from '../routes/routeHelpers';
import { performWebContext, performWebFetch, performWebSearch } from './webSearchAndFetch';

export function registerWebAndAgentToolRoutes(
  app: Express,
  getLocalDb: () => LocalDatabaseSchema,
  saveDb?: (db: LocalDatabaseSchema) => void
): void {
  // 1. GET /api/tools/registry - Inspect registered built-in tools
  app.get('/api/tools/registry', (_req, res) => {
    const builtIn = getRegisteredToolPlugins().map((p) => p.definition);
    res.json({
      ok: true,
      builtInPlugins: builtIn
    });
  });

  // 2. POST /api/tools/web-search
  app.post('/api/tools/web-search', async (req, res) => {
    try {
      const body = sanitizeObjectBody<{ query?: string; maxResults?: number }>(req.body);
      if (!body) {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query) {
        res.status(400).json({ error: 'Search query is required.' });
        return;
      }
      const maxResults =
        typeof body.maxResults === 'number' && Number.isFinite(body.maxResults)
          ? Math.max(1, Math.min(12, Math.floor(body.maxResults)))
          : 5;
      const results = await performWebSearch(query, maxResults);
      res.json({ ok: true, query, results });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Web search failed.'
      });
    }
  });

  // 3. POST /api/tools/web-fetch
  app.post('/api/tools/web-fetch', async (req, res) => {
    try {
      const body = sanitizeObjectBody<{ url?: string; maxChars?: number }>(req.body);
      if (!body) {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }
      const url = typeof body.url === 'string' ? body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: 'Target URL is required.' });
        return;
      }
      const maxChars = body.maxChars === undefined ? 10000 : body.maxChars;
      if (typeof maxChars !== 'number' || !Number.isFinite(maxChars) || maxChars < 1) {
        res.status(400).json({ error: 'maxChars must be a positive finite number.' });
        return;
      }
      const check = validateSafeWebUrl(url);
      if (!check.valid) {
        res.status(400).json({
          error: check.reason || 'URL blocked by SSRF security guard.'
        });
        return;
      }

      try {
        const result = await performWebFetch(
          check.normalizedUrl,
          Math.max(1, Math.min(50000, Math.floor(maxChars)))
        );
        res.json({ ok: true, result });
      } catch (fetchErr) {
        res.status(502).json({
          ok: false,
          error: fetchErr instanceof Error ? fetchErr.message : 'Unable to fetch the remote page.'
        });
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'web_fetch failed.'
      });
    }
  });

  // 4. POST /api/tools/web-context
  app.post('/api/tools/web-context', async (req, res) => {
    try {
      const body = sanitizeObjectBody<{ query?: string; urls?: string[]; topK?: number }>(req.body);
      if (!body) {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query) {
        res.status(400).json({ error: 'Context query is required.' });
        return;
      }
      if (
        body.urls !== undefined &&
        (!Array.isArray(body.urls) || body.urls.some((url) => typeof url !== 'string'))
      ) {
        res.status(400).json({ error: 'urls must be an array of strings.' });
        return;
      }
      const explicitUrls = (body.urls || []).map((u) => u.trim()).filter(Boolean);
      const validatedExplicitUrls: string[] = [];
      for (const candidateUrl of explicitUrls) {
        const check = validateSafeWebUrl(candidateUrl);
        if (!check.valid) {
          res.status(400).json({ error: check.reason || 'URL blocked by SSRF security guard.' });
          return;
        }
        validatedExplicitUrls.push(check.normalizedUrl);
      }
      const extractedUrls = extractUrlsFromText(query).filter((u) => validateSafeWebUrl(u).valid);
      const combinedUrls = Array.from(new Set([...validatedExplicitUrls, ...extractedUrls]));
      const topK =
        typeof body.topK === 'number' && Number.isFinite(body.topK)
          ? Math.max(1, Math.min(8, Math.floor(body.topK)))
          : 4;
      const contextResult = await performWebContext({
        query,
        urls: combinedUrls,
        topK
      });
      res.json({ ok: true, context: contextResult });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'web_context failed.'
      });
    }
  });

  // 6. POST /api/tools/call & POST /api/tools/execute - Invokes a registered built-in tool
  const handleToolCall = async (req: any, res: any) => {
    try {
      const body = sanitizeObjectBody<{
        toolName?: string;
        arguments?: Record<string, unknown>;
      }>(req.body);
      if (!body) {
        res.status(400).json({ ok: false, error: 'Request body must be a JSON object.' });
        return;
      }
      const toolName = typeof body.toolName === 'string' ? body.toolName.trim() : '';
      if (!toolName) {
        res.status(400).json({ ok: false, error: 'toolName is required.' });
        return;
      }

      if (
        body.arguments !== undefined &&
        (!body.arguments || typeof body.arguments !== 'object' || Array.isArray(body.arguments))
      ) {
        res.status(400).json({ ok: false, error: 'arguments must be a JSON object.' });
        return;
      }
      const args = body.arguments || {};
      const normalizedToolName = toolName.toLowerCase();
      if (normalizedToolName === 'memory_probe') {
        res.status(410).json({ ok: false, error: 'This tool is disabled or reserved for internal chat use.' });
        return;
      }
      const db = getLocalDb();

      const invocation = invokeToolCallByName(toolName, args, {
        memories: db.memories,
        messagesBySession: db.messagesBySession,
        sessions: db.sessions,
        providerId: 'llamacpp'
      });

      if (saveDb) {
        saveDb(db);
      }

      res.json({
        ok: true,
        transport: 'built-in-tools',
        toolName,
        invocation
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Tool invocation failed.'
      });
    }
  };

  app.post('/api/tools/call', handleToolCall);
  app.post('/api/tools/execute', handleToolCall);
}
