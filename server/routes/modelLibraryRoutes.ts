import type { Express } from 'express';
import { HUGGINGFACE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { isNomicEmbeddingModel } from '../../src/utils/modelIdResolver';
import type { LocalDatabaseSchema } from '../db/localDatabase';
import { saveLocalDb } from '../db/localDatabase';
import { scanLocalFilesystemModels } from '../db/modelScanner';
import { getActiveLoadedLlamaModel } from '../llamacpp/llamaCppTtl';
import { listHuggingFaceGgufFiles, searchHuggingFaceGgufModels } from '../models/huggingFaceCatalog';
import {
  cancelActiveDownload,
  getDownloadStatus,
  startHuggingFaceDownload
} from '../models/huggingFaceDownload';
import { deleteManagedModelFile, listManagedLibraryFiles } from '../models/managedModelFiles';
import { asyncRoute, isPlainObjectBody } from './routeHelpers';

function applyDiscoveryAfterLibraryChange(localDb: LocalDatabaseSchema): void {
  const scan = scanLocalFilesystemModels();
  localDb.engineSettings.customGgufModels = scan.ggufModels;
  const nomicModels = scan.embeddingModels.filter((id) => isNomicEmbeddingModel(id));
  const currentEmbed = (localDb.memoryEmbeddingConfig.embeddingModel || '').trim();
  if (!currentEmbed && nomicModels.length === 1) {
    localDb.memoryEmbeddingConfig.embeddingModel = nomicModels[0];
  }
  if (!localDb.engineSettings.activeModelId && scan.ggufModels.length === 1) {
    localDb.engineSettings.activeModelId = scan.ggufModels[0];
  }
  saveLocalDb(localDb);
}

export function registerModelLibraryRoutes(
  app: Express,
  getLocalDb: () => LocalDatabaseSchema
): void {
  app.get('/api/models/library', (_req, res) => {
    const files = listManagedLibraryFiles();
    const nomicInstalled = files.some((file) => isNomicEmbeddingModel(file.fileName));
    res.json({
      ok: true,
      files,
      nomicInstalled,
      recommendedMemory: {
        repoId: HUGGINGFACE_DEFAULTS.recommendedMemoryRepoId,
        fileName: HUGGINGFACE_DEFAULTS.recommendedMemoryFileName,
        revision: HUGGINGFACE_DEFAULTS.recommendedMemoryRevision
      },
      download: getDownloadStatus()
    });
  });

  app.post('/api/models/huggingface/search', asyncRoute(async (req, res) => {
    if (!isPlainObjectBody(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    try {
      const hits = await searchHuggingFaceGgufModels(req.body.query);
      res.json({ ok: true, hits });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }));

  app.post('/api/models/huggingface/files', asyncRoute(async (req, res) => {
    if (!isPlainObjectBody(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    try {
      const files = await listHuggingFaceGgufFiles(req.body.repoId, req.body.revision);
      res.json({ ok: true, repoId: req.body.repoId, files });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }));

  app.post('/api/models/huggingface/download', asyncRoute(async (req, res) => {
    if (!isPlainObjectBody(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    try {
      const job = await startHuggingFaceDownload(req.body);
      res.json({ ok: true, job });
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }));

  app.get('/api/models/downloads', (_req, res) => {
    res.json({ ok: true, ...getDownloadStatus() });
  });

  app.post('/api/models/library/refresh', (_req, res) => {
    const localDb = getLocalDb();
    applyDiscoveryAfterLibraryChange(localDb);
    res.json({ ok: true, files: listManagedLibraryFiles() });
  });

  app.post('/api/models/downloads/cancel', asyncRoute(async (req, res) => {
    try {
      const jobId = isPlainObjectBody(req.body) && typeof req.body.jobId === 'string' ? req.body.jobId : undefined;
      res.json({ ok: true, job: cancelActiveDownload(jobId) });
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }));

  app.post('/api/models/library/delete', asyncRoute(async (req, res) => {
    if (!isPlainObjectBody(req.body) || typeof req.body.fileName !== 'string') {
      res.status(400).json({ error: 'A local GGUF file name is required.' });
      return;
    }
    const loaded = getActiveLoadedLlamaModel();
    const fileName = req.body.fileName.trim();
    const modelId = fileName.toLowerCase().endsWith('.gguf') ? fileName.slice(0, -5) : fileName;
    if (loaded && (loaded === modelId || loaded === fileName)) {
      res.status(409).json({ error: 'Unload the chat model before deleting its local file.' });
      return;
    }
    try {
      const deleted = deleteManagedModelFile(fileName);
      applyDiscoveryAfterLibraryChange(getLocalDb());
      res.json({ ok: true, deleted });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }));
}
