import type { Express, RequestHandler } from 'express';
import { TraceConflictError, TraceStore, isPipelineTrace } from './traceStore';
import { serverLogger } from '../config/logger';

export function registerTraceRoutes(app: Express, store: TraceStore): void {
  const handle = (action: RequestHandler): RequestHandler => (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      action(req, res, next);
    } catch (error) {
      serverLogger.error('storage', 'Execution trace persistence failed', error);
      res.status(error instanceof TraceConflictError ? 409 : 500).json({
        error: error instanceof Error ? error.message : 'Execution trace persistence failed.'
      });
    }
  };
  app.get('/api/traces', handle((_req, res) => { res.json(store.read()); }));
  app.post('/api/traces', handle((req, res) => {
    if (!isPipelineTrace(req.body?.trace) || typeof req.body?.generation !== 'string') {
      res.status(400).json({ error: 'A valid bounded execution trace and history generation are required.' });
      return;
    }
    const snapshot = store.save(req.body.trace, req.body.generation);
    res.json({ generation: snapshot.generation });
  }));
  app.delete('/api/traces', handle((_req, res) => { res.json(store.clear()); }));
}
