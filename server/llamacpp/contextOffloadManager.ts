import type { LocalDatabaseSchema } from '../db/localDatabase';
import { resolveModelConfig } from '../db/modelConfigs';
import { APP_ENV } from '../config/env';
import { ggufScanCopyLabel } from '../db/ggufScanRoots';
import { serverLogger } from '../config/logger';
import { MEMORY_EMBEDDING_DEFAULTS } from '../../src/data/runtimeDefaults';
import { getNeuralEmbeddingHash, octoVectorDb } from '../../src/utils/memory/octoVectorDatabase';
import type { OctoVectorDatabase } from '../../src/utils/memory/octoVectorDatabase';
import type { VectorDbRecord } from '../../src/utils/memory/octoVectorTypes';
import { filterSupersededConversationChunks, isConversationSourceActive } from '../../src/utils/memory/octoVectorRecords';

import { embeddingRetrieval, resolveEmbeddingModel, type EmbeddingModel } from './embeddingRetrieval';
import { neuralEmbeddingIsCurrent, resolveEmbeddingBatchSize, resolveEmbeddingDimensions } from './embeddingConfig';
import {
  estimateDirectiveOverheadTokens,
  estimateSessionContextUsage,
  type ContextPressureSnapshot
} from './runtimeTelemetry';

export interface ReindexStatus {
  state: 'idle' | 'running' | 'done' | 'error';
  done: number;
  total: number;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

export interface ContextOffloadStatus {
  state: 'idle' | 'indexing' | 'blocked' | 'error';
  thresholdPercent: number;
  staleRecords: number;
  indexedRecords: number;
  lastUpdatedAt: string;
  lastError?: string;
}

interface ContextOffloadDependencies {
  vectorDb: Pick<OctoVectorDatabase, 'syncFromStores' | 'getAllRecords' | 'updateNeuralEmbeddings'>;
  embeddings: Pick<typeof embeddingRetrieval, 'indexDocuments'>;
  resolveModel: typeof resolveEmbeddingModel;
}

export class ContextOffloadManager {
  private jobQueue: Promise<void> = Promise.resolve();
  private activeJobCount = 0;
  private activePendingPromise: Promise<void> | null = null;
  private activeReindexPromise: Promise<ReindexStatus> | null = null;
  private disposed = false;
  private nextAttemptAt = 0;
  private continuationTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly dependencies: ContextOffloadDependencies;
  private readonly statusListeners = new Set<(status: ContextOffloadStatus) => void>();
  private status: ContextOffloadStatus = {
    state: 'idle',
    thresholdPercent: APP_ENV.contextPressureThresholdPercent,
    staleRecords: 0,
    indexedRecords: 0,
    lastUpdatedAt: new Date().toISOString()
  };
  private reindexStatus: ReindexStatus = { state: 'idle', done: 0, total: 0 };

  constructor(
    private readonly getLocalDb: () => LocalDatabaseSchema,
    dependencies: Partial<ContextOffloadDependencies> = {}
  ) {
    this.dependencies = {
      vectorDb: dependencies.vectorDb ?? octoVectorDb,
      embeddings: dependencies.embeddings ?? embeddingRetrieval,
      resolveModel: dependencies.resolveModel ?? resolveEmbeddingModel
    };
  }

  public getStatus(): ContextOffloadStatus {
    return { ...this.status };
  }

  public getReindexStatus(): ReindexStatus {
    return { ...this.reindexStatus };
  }

  public dispose(): void {
    this.disposed = true;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.continuationTimer) {
      clearTimeout(this.continuationTimer);
      this.continuationTimer = null;
    }
  }

  private runSerialized<T>(work: () => Promise<T>): Promise<T> {
    this.activeJobCount += 1;
    const run = this.jobQueue.then(work, work).finally(() => {
      this.activeJobCount = Math.max(0, this.activeJobCount - 1);
    });
    this.jobQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  public subscribeStatus(listener: (status: ContextOffloadStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => this.statusListeners.delete(listener);
  }

  public onContextPressure(snapshot: ContextPressureSnapshot): void {
    this.status.thresholdPercent = snapshot.thresholdPercent;
    if (snapshot.pressure !== 'high') {
      if (this.activeJobCount === 0 && this.status.state === 'indexing') {
        this.setStatus({ state: 'idle' });
      }
      return;
    }
    if (this.disposed || this.activeJobCount > 0 || Date.now() < this.nextAttemptAt) return;
    void this.runSerialized(() => this.indexNextBatch('pressure'));
  }

  /**
   * Keeps the shelves stocked: embeds every active directive and every turn that has left the
   * hot context window as soon as it exists, so memory_probe ranks cached vectors instead of
   * waiting on Nomic mid-answer. Hot turns are left alone until they are trimmed.
   */
  public async indexPending(): Promise<void> {
    if (this.disposed) return;
    if (this.activePendingPromise) return this.activePendingPromise;
    const drain = (async () => {
      while (!this.disposed && this.reindexStatus.state !== 'running') {
        const remaining = await this.runSerialized(() => this.indexNextBatch('pending'));
        if (remaining <= 0) return;
      }
    })();
    const pending = drain.finally(() => {
      if (this.activePendingPromise === pending) this.activePendingPromise = null;
    });
    this.activePendingPromise = pending;
    return pending;
  }

  /** Debounced indexPending for callers that fire on every workspace save. */
  public schedulePendingIndex(delayMs: number = MEMORY_EMBEDDING_DEFAULTS.pendingIndexDelayMs): void {
    if (this.disposed) return;
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      if (!this.disposed) void this.indexPending();
    }, delayMs);
    this.pendingTimer.unref?.();
  }

  /** Embeds one batch and returns how many records still need vectors (0 when done, blocked or failed). */
  private async indexNextBatch(mode: 'pressure' | 'pending'): Promise<number> {
    if (this.disposed) return 0;
    if (this.continuationTimer) {
      clearTimeout(this.continuationTimer);
      this.continuationTimer = null;
    }
    try {
      const localDb = this.getLocalDb();
      this.dependencies.vectorDb.syncFromStores({
        messagesBySession: localDb.messagesBySession,
        sessions: localDb.sessions,
        ...(mode === 'pending' ? { memories: localDb.memories } : {}),
        persist: true
      });

      const activeKeys = new Set<string>();
      const directiveTokens = estimateDirectiveOverheadTokens(localDb.memories);
      const sessionsById = new Map(localDb.sessions.map((s) => [s.id, s]));
      for (const sessionId of Object.keys(localDb.messagesBySession)) {
        const sess = sessionsById.get(sessionId);
        const cfg = resolveModelConfig(
          localDb.engineSettings.modelConfigs,
          sess?.modelId || '',
          localDb.engineSettings.activeModelId
        );
        // Shared with the context meters: oldest turns are evicted first, keeping the
        // most recent prompts and responses inside the compacted active window.
        const usage = estimateSessionContextUsage(localDb, sessionId, cfg.contextSize, directiveTokens);
        for (const id of usage.activeMessageIds) {
          activeKeys.add(`turn:${sessionId}:${id}`);
        }
      }

      const staleConversationRecords = filterSupersededConversationChunks(this.dependencies.vectorDb.getAllRecords())
        .filter((record) =>
          (record.recordType === 'conversation_turn' && !isConversationSourceActive(record.sourceKey, activeKeys)) ||
          (mode === 'pending' && record.recordType === 'memory_directive' && record.sourceActive)
        )
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      if (mode === 'pending' && staleConversationRecords.length === 0) {
        this.nextAttemptAt = 0;
        this.setStatus({ state: 'idle', staleRecords: 0, lastError: undefined });
        return 0;
      }
      const model = this.dependencies.resolveModel(localDb.memoryEmbeddingConfig.embeddingModel || '');
      if (!model) {
        const error = `Required Nomic embedding model is missing or not selected in ${ggufScanCopyLabel()}: "${localDb.memoryEmbeddingConfig.embeddingModel || ''}".`;
        this.nextAttemptAt = Date.now() + APP_ENV.offloadRetryDelayMs;
        this.setStatus({ state: 'blocked', staleRecords: staleConversationRecords.length, lastError: error });
        serverLogger.warn('context', 'Context-length indexing is waiting for an embedding model.', { staleRecords: staleConversationRecords.length });
        return 0;
      }

      const dimensions = resolveEmbeddingDimensions(localDb.memoryEmbeddingConfig);
      const records = staleConversationRecords.filter((record) =>
        !neuralEmbeddingIsCurrent(
          record,
          model,
          localDb.memoryEmbeddingConfig.normalizeEmbeddings !== false,
          dimensions
        )
      );
      const batch = records.slice(0, APP_ENV.offloadBatchSize);
      if (batch.length === 0) {
        this.nextAttemptAt = 0;
        this.setStatus({ state: 'idle', staleRecords: 0, lastError: undefined });
        return 0;
      }

      this.setStatus({ state: 'indexing', staleRecords: records.length, lastError: undefined });
      const { updated: updatedCount } = await this.embedRecords(batch, model, localDb);
      if (updatedCount === 0) {
        throw new Error(`Nomic returned no persisted embeddings for a batch of ${batch.length} stale memory records.`);
      }
      this.nextAttemptAt = 0;
      const remaining = Math.max(0, records.length - updatedCount);
      this.setStatus({
        state: remaining > 0 ? 'indexing' : 'idle',
        staleRecords: remaining,
        indexedRecords: this.status.indexedRecords + updatedCount,
        lastError: undefined
      });
      serverLogger.info('context', mode === 'pressure' ? 'Context-length pressure archived-message indexing completed' : 'Pending memory indexing completed', {
        indexedRecords: updatedCount,
        remainingStaleRecords: remaining,
        model: model.fileName
      });
      if (!this.disposed && mode === 'pressure' && remaining > 0 && !this.continuationTimer) {
        this.continuationTimer = setTimeout(() => {
          this.continuationTimer = null;
          if (!this.disposed && this.activeJobCount === 0) {
            void this.runSerialized(() => this.indexNextBatch('pressure'));
          }
        }, 50);
        this.continuationTimer.unref?.();
      }
      return remaining;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.nextAttemptAt = Date.now() + APP_ENV.offloadRetryDelayMs;
      this.setStatus({ state: 'error', staleRecords: this.status.staleRecords, lastError: message });
      serverLogger.error('context', 'Memory indexing failed', error);
      return 0;
    }
  }

  /**
   * Starts a full re-index in the background: every directive and every conversation turn,
   * hot or archived, goes back through Nomic. Returns the starting progress, or null when a
   * re-index is already running.
   */
  public startReindexAll(): ReindexStatus | null {
    if (this.disposed || this.reindexStatus.state === 'running') return null;
    if (this.continuationTimer) {
      clearTimeout(this.continuationTimer);
      this.continuationTimer = null;
    }
    const localDb = this.getLocalDb();
    const total = this.collectReindexRecords(localDb).length;
    this.reindexStatus = { state: 'running', done: 0, total, startedAt: new Date().toISOString() };
    const reindexPromise = this.runSerialized(() => this.runReindex()).finally(() => {
      if (this.activeReindexPromise === reindexPromise) {
        this.activeReindexPromise = null;
      }
    });
    this.activeReindexPromise = reindexPromise;
    return this.getReindexStatus();
  }

  /** Re-embeds everything and resolves when finished. */
  public async reindexAll(): Promise<ReindexStatus> {
    if (!this.activeReindexPromise && this.reindexStatus.state !== 'running') {
      this.startReindexAll();
    }
    if (this.activeReindexPromise) {
      return await this.activeReindexPromise;
    }
    return this.getReindexStatus();
  }

  private collectReindexRecords(localDb: LocalDatabaseSchema): VectorDbRecord[] {
    this.dependencies.vectorDb.syncFromStores({
      messagesBySession: localDb.messagesBySession,
      sessions: localDb.sessions,
      memories: localDb.memories,
      persist: true
    });
    return filterSupersededConversationChunks(this.dependencies.vectorDb.getAllRecords())
      .filter((record) => record.recordType === 'conversation_turn' || record.sourceActive)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private async runReindex(): Promise<ReindexStatus> {
    try {
      if (this.disposed) {
        this.reindexStatus = { ...this.reindexStatus, state: 'error', error: 'Context offload manager was disposed.', finishedAt: new Date().toISOString() };
        return this.getReindexStatus();
      }
      const localDb = this.getLocalDb();
      const records = this.collectReindexRecords(localDb);
      const model = this.dependencies.resolveModel(localDb.memoryEmbeddingConfig.embeddingModel || '');
      if (!model) {
        throw new Error(`Required Nomic embedding model is missing or not selected in ${ggufScanCopyLabel()}: "${localDb.memoryEmbeddingConfig.embeddingModel || ''}".`);
      }
      let done = 0;
      this.reindexStatus = { ...this.reindexStatus, total: records.length, done };
      for (let start = 0; start < records.length; start += APP_ENV.offloadBatchSize) {
        if (this.disposed) {
          throw new Error('Memory re-index was cancelled because the server is shutting down.');
        }
        const batch = records.slice(start, start + APP_ENV.offloadBatchSize);
        const { returned } = await this.embedRecords(batch, model, localDb);
        if (returned === 0) throw new Error(`Nomic returned no embeddings for a batch of ${batch.length} records.`);
        done += batch.length;
        this.reindexStatus = { ...this.reindexStatus, done };
      }
      this.reindexStatus = { ...this.reindexStatus, state: 'done', finishedAt: new Date().toISOString() };
      this.setStatus({ state: 'idle', staleRecords: 0, lastError: undefined });
      serverLogger.info('context', 'memory.reindex.completed', { records: records.length, model: model.fileName });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.reindexStatus = { ...this.reindexStatus, state: 'error', error: message, finishedAt: new Date().toISOString() };
      serverLogger.error('context', 'Memory re-index failed', error);
    }
    return this.getReindexStatus();
  }

  /** Embeds records through Nomic and stores their vectors; returns vectors returned and records changed. */
  private async embedRecords(
    batch: VectorDbRecord[],
    model: EmbeddingModel,
    localDb: LocalDatabaseSchema
  ): Promise<{ returned: number; updated: number }> {
    const normalize = localDb.memoryEmbeddingConfig.normalizeEmbeddings !== false;
    const vectors = await this.dependencies.embeddings.indexDocuments({
      documents: batch.map((record) => ({
        id: record.cuid,
        title: record.title,
        category: record.originRole,
        content: record.text
      })),
      dimensions: resolveEmbeddingDimensions(localDb.memoryEmbeddingConfig),
      batchSize: resolveEmbeddingBatchSize(localDb.memoryEmbeddingConfig),
      normalize
    }, model);
    const recordByCuid = new Map(batch.map((record) => [record.cuid, record]));
    const updated = this.dependencies.vectorDb.updateNeuralEmbeddings(
      model.fileName,
      model.revision,
      vectors.flatMap((entry) => {
        const record = recordByCuid.get(entry.docId);
        return record ? [{
          sourceKey: record.sourceKey,
          vector: entry.vector,
          expectedHash: getNeuralEmbeddingHash(record)
        }] : [];
      }),
      normalize
    );
    return { returned: vectors.length, updated };
  }

  private setStatus(next: Partial<ContextOffloadStatus>): void {
    this.status = {
      ...this.status,
      ...next,
      lastUpdatedAt: new Date().toISOString()
    };
    const status = this.getStatus();
    for (const listener of this.statusListeners) listener(status);
  }
}
