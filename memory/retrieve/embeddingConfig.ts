import type { MemoryEmbeddingConfig } from '../../src/utils/workspaceTypes';
import { MEMORY_EMBEDDING_DEFAULTS } from '../../src/data/runtimeDefaults';
import { getNeuralEmbeddingHash } from '../../src/utils/memory/octoVectorDatabase';
import type { VectorDbRecord } from '../../src/utils/memory/octoVectorTypes';

type EmbeddingSettings = Pick<MemoryEmbeddingConfig, 'embeddingDimensions' | 'embeddingBatchSize' | 'normalizeEmbeddings'>;

export function resolveEmbeddingDimensions(config: Partial<EmbeddingSettings>): number {
  return Math.max(
    MEMORY_EMBEDDING_DEFAULTS.minEmbeddingDimensions,
    Math.min(
      MEMORY_EMBEDDING_DEFAULTS.maxEmbeddingDimensions,
      Number(config.embeddingDimensions) || MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions
    )
  );
}

export function resolveEmbeddingBatchSize(config: Partial<EmbeddingSettings>): number {
  return Math.max(
    MEMORY_EMBEDDING_DEFAULTS.minEmbeddingBatchSize,
    Math.min(
      MEMORY_EMBEDDING_DEFAULTS.maxEmbeddingBatchSize,
      Number(config.embeddingBatchSize) || MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize
    )
  );
}

/** True when the stored vector came from this exact Nomic model, settings and record text. */
export function neuralEmbeddingIsCurrent(
  record: VectorDbRecord,
  model: { fileName: string; revision: string },
  normalized: boolean,
  dimensions: number
): boolean {
  return record.embeddingModel === model.fileName &&
    record.embeddingRevision === model.revision &&
    record.embeddingHash === getNeuralEmbeddingHash(record) &&
    record.embeddingNormalized === normalized &&
    Array.isArray(record.embeddingVector) &&
    record.embeddingVector.length === dimensions;
}
