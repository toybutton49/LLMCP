import { createHash } from 'node:crypto';
import fs from 'node:fs';
import {
  buildMemoryChunks, normalizeVector, rankMemoryChunks,
  type MemoryEmbeddingDocument, type MemoryIndexChunk, type MemoryRetrievalHit
} from '../../src/utils/memory/memoryVectorIndex';
import { isNomicEmbeddingModel } from '../../src/utils/modelIdResolver';
import { AUXILIARY_SERVER_DEFAULTS, MEMORY_EMBEDDING_DEFAULTS, MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { APP_ENV } from '../config/env';
import { scanLocalFilesystemModels } from '../db/modelScanner';
import { ggufScanCopyLabel, resolveDiscoveredGgufFilePath } from '../db/ggufScanRoots';
import { assertNotLfsPointer, readGgufMetadata } from '../db/ggufMetadata';
import { sendAuxiliaryRequest, startAuxiliaryLlamaServer, type AuxiliaryLlamaServer } from './auxiliaryServer';
import { AppError } from '../../src/utils/appErrors';
import { serverLogger } from '../config/logger';

export interface EmbeddingSearchOptions {
  query: string;
  documents: MemoryEmbeddingDocument[];
  model: string;
  dimensions: number;
  batchSize: number;
  normalize: boolean;
  chunkSize: number;
  chunkOverlap: number;
  topK: number;
  minScore: number;
  hybridDenseWeight: number;
  precomputedVectors?: Record<string, number[]>;
  onIndexedVectors?: (vectors: Array<{ docId: string; vector: number[] }>) => void;
  indexOnly?: boolean;
}

export interface EmbeddingModel {
  fileName: string;
  fullPath: string;
  revision: string;
  architecture?: string;
}

type StartServer = (model: EmbeddingModel, batchSize: number) => Promise<AuxiliaryLlamaServer>;
type SendRequest = (server: AuxiliaryLlamaServer, payload: object, endpoint?: string) => Promise<unknown>;

export function resolveEmbeddingModel(model: string): EmbeddingModel | null {
  if (!isNomicEmbeddingModel(model)) return null;
  const discovered = scanLocalFilesystemModels();
  const rejected = discovered.rejectedFiles.find((item) => item.fileName === model);
  if (rejected) throw new Error(rejected.error);
  const file = discovered.embeddingFiles.find((item) => item.fileName === model);
  if (!file) return null;
  const fullPath = resolveDiscoveredGgufFilePath(file);
  assertNotLfsPointer(fullPath);
  const stat = fs.statSync(fullPath);
  return {
    fileName: file.fileName,
    fullPath,
    revision: `${stat.size}:${stat.mtimeMs}:token-windows-v1`,
    architecture: readGgufMetadata(fullPath)?.architecture
  };
}

export function requireEmbeddingModel(modelName: string, feature: string): EmbeddingModel {
  const selectedModel = modelName.trim();
  const model = resolveEmbeddingModel(selectedModel);
  if (model) return model;
  const selected = selectedModel || '';
  const scanLocations = ggufScanCopyLabel();
  throw new AppError(
    selected ? 'EMBEDDING_MODEL_UNAVAILABLE' : 'EMBEDDING_MODEL_REQUIRED',
    feature,
    selected
      ? `Required Nomic embedding model is missing or not selected in ${scanLocations}: "${selected}".`
      : `Required Nomic embedding model is missing or not selected in ${scanLocations}: "".`,
    'Select or restore an available Nomic embedding model in Settings > Memory, then retry.'
  );
}

function physicalBatchTokens(batchSize: number): number {
  return Math.max(
    MEMORY_EMBEDDING_DEFAULTS.minEmbeddingBatchSize,
    Math.min(MEMORY_EMBEDDING_DEFAULTS.maxEmbeddingBatchSize, Math.round(batchSize) || MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize)
  );
}

const startEmbeddingServer: StartServer = (model, batchSize) =>
  startAuxiliaryLlamaServer([
    '-m', model.fullPath, '--embedding', '--no-warmup', '-ngl', '0',
    '-c', String(APP_ENV.embeddingContextSize),
    '-b', String(physicalBatchTokens(batchSize)), '-ub', String(physicalBatchTokens(batchSize)),
    '--embd-normalize', '-1', '--parallel', '1'
  ], 'embedding');

const sendEmbeddingRequest: SendRequest = (server, payload, endpoint = '/v1/embeddings') =>
  sendAuxiliaryRequest(server, endpoint, payload, 'embedding');

export class EmbeddingRetrieval {
  private cache: { key: string; chunks: MemoryIndexChunk[] } | null = null;
  private previous: Promise<void> = Promise.resolve();
  private activeServer: { key: string; server: AuxiliaryLlamaServer } | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly start: StartServer = startEmbeddingServer,
    private readonly send: SendRequest = sendEmbeddingRequest,
    private readonly idleMs = 0
  ) {}

  public async search(options: EmbeddingSearchOptions, model: EmbeddingModel): Promise<MemoryRetrievalHit[]> {
    return this.runExclusive(() => this.runSearch(options, model));
  }

  private async runExclusive<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.previous;
    let release!: () => void;
    this.previous = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  private async stopServer(): Promise<void> {
    const active = this.activeServer;
    if (active) {
      await active.server.stop();
      this.activeServer = null;
    }
  }

  public async close(): Promise<void> {
    await this.runExclusive(async () => {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = null;
      await this.stopServer();
    });
  }

  private async acquireServer(model: EmbeddingModel, batchSize: number): Promise<AuxiliaryLlamaServer> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const key = JSON.stringify([model.fullPath, model.revision, batchSize]);
    if (this.activeServer && (this.activeServer.key !== key || this.activeServer.server.isRunning?.() === false)) {
      await this.stopServer();
    }
    if (!this.activeServer) this.activeServer = { key, server: await this.start(model, batchSize) };
    return this.activeServer.server;
  }

  private scheduleServerStop(): void {
    const timer = setTimeout(() => {
      void this.runExclusive(async () => {
        if (this.idleTimer !== timer) return;
        this.idleTimer = null;
        await this.stopServer();
      }).catch((error: unknown) => serverLogger.error('context', 'Failed to stop idle embedding server', error));
    }, this.idleMs);
    timer.unref();
    this.idleTimer = timer;
  }

  public async indexDocuments(options: {
    documents: MemoryEmbeddingDocument[];
    dimensions: number;
    batchSize: number;
    normalize: boolean;
  }, model: EmbeddingModel): Promise<Array<{ docId: string; vector: number[] }>> {
    if (options.documents.length === 0) return [];
    let indexed: Array<{ docId: string; vector: number[] }> = [];
    await this.search({
      query: 'Index archived local conversation turns.',
      documents: options.documents,
      model: model.fileName,
      dimensions: options.dimensions,
      batchSize: options.batchSize,
      normalize: options.normalize,
      chunkSize: MEMORY_PROBE_DEFAULTS.recordChunkSize,
      chunkOverlap: 0,
      topK: 1,
      minScore: 1.01,
      hybridDenseWeight: 1,
      indexOnly: true,
      onIndexedVectors: (vectors) => { indexed = vectors; }
    }, model);
    return indexed;
  }

  private async runSearch(options: EmbeddingSearchOptions, model: EmbeddingModel): Promise<MemoryRetrievalHit[]> {
    const chunks = buildMemoryChunks(options.documents, options.chunkSize, options.chunkOverlap);
    if (!chunks.length) return [];
    if (chunks.length > AUXILIARY_SERVER_DEFAULTS.maxIndexChunks) {
      throw new Error(`Embedding index exceeds ${AUXILIARY_SERVER_DEFAULTS.maxIndexChunks.toLocaleString()} chunks.`);
    }
    const key = createHash('sha256').update(JSON.stringify([
      model.fullPath, model.revision, options.dimensions, options.normalize,
      options.chunkSize, options.chunkOverlap, options.documents
    ])).digest('hex');
    const server = await this.acquireServer(model, options.batchSize);
    let succeeded = false;
    try {
      const nomic = model.architecture
        ? model.architecture === 'nomic-bert'
        : isNomicEmbeddingModel(model.fileName);
      const tokenize = async (input: string): Promise<number[]> => {
        const tokenized = await this.send(server, { content: input, add_special: false }, '/tokenize');
        const tokens = tokenized && typeof tokenized === 'object' && 'tokens' in tokenized ? tokenized.tokens : null;
        if (!Array.isArray(tokens) || !tokens.every((token) => Number.isInteger(token))) {
          throw new Error('Embedding tokenizer returned an invalid response.');
        }
        return tokens;
      };
      const fitToBatch = async (text: string, prefix: string): Promise<string[]> => {
        // Use the minimum physical batch so cached vectors do not depend on the batch setting.
        const limit = MEMORY_EMBEDDING_DEFAULTS.minEmbeddingBatchSize - MEMORY_EMBEDDING_DEFAULTS.specialTokenReserve;
        const input = `${prefix}${text}`;
        if (Buffer.byteLength(input, 'utf8') <= limit) return [input];
        const [tokens, prefixTokens] = await Promise.all([tokenize(text), tokenize(prefix)]);
        const window = limit - prefixTokens.length;
        if (window <= 0) throw new Error('Embedding prefix exceeds the physical batch size.');
        if (tokens.length <= window) return [input];
        const overlap = Math.min(32, Math.floor(window / 4));
        const inputs: string[] = [];
        for (let offset = 0; offset < tokens.length; offset += window - overlap) {
          const detokenized = await this.send(server, { tokens: tokens.slice(offset, offset + window) }, '/detokenize');
          const content = detokenized && typeof detokenized === 'object' && 'content' in detokenized ? detokenized.content : null;
          if (typeof content !== 'string' || !content.trim()) throw new Error('Embedding tokenizer returned an invalid detokenized input.');
          inputs.push(`${prefix}${content}`);
          if (offset + window >= tokens.length) break;
        }
        return inputs;
      };
      const embed = async (texts: string[], query: boolean): Promise<number[][]> => {
        const inputs: string[] = [];
        const groupSizes: number[] = [];
        for (const text of texts) {
          const windows = await fitToBatch(text, nomic ? `${query ? 'search_query' : 'search_document'}: ` : '');
          inputs.push(...windows);
          groupSizes.push(windows.length);
        }
        const response = await this.send(server, {
          model: model.fileName,
          input: inputs.length === 1 ? inputs[0] : inputs,
          encoding_format: 'float'
        });
        if (!response || typeof response !== 'object' || !('data' in response) || !Array.isArray(response.data)) {
          throw new Error('Embedding model returned an invalid response.');
        }
        if (response.data.length !== inputs.length) {
          throw new Error(`Embedding model returned ${response.data.length} vectors for ${inputs.length} inputs.`);
        }
        const ordered: unknown[] = new Array(inputs.length);
        for (let i = 0; i < response.data.length; i++) {
          const item: unknown = response.data[i];
          if (!item || typeof item !== 'object') throw new Error('Embedding model returned a malformed vector entry.');
          const entry = item as { index?: unknown; embedding?: unknown };
          const vectorIndex = typeof entry.index === 'number' ? entry.index : i;
          if (!Number.isInteger(vectorIndex) || vectorIndex < 0 || vectorIndex >= inputs.length ||
              ordered[vectorIndex] !== undefined) {
            throw new Error('Embedding model returned invalid vector ordering.');
          }
          ordered[vectorIndex] = entry.embedding;
        }
        const vectors = ordered.map((value) => {
          if (!Array.isArray(value) || value.length < options.dimensions ||
              !value.every((item) => typeof item === 'number' && Number.isFinite(item))) {
            throw new Error(`Embedding model returned an invalid vector or fewer than ${options.dimensions} dimensions.`);
          }
          const sliced: number[] = value.slice(0, options.dimensions);
          if (!sliced.some((item) => item !== 0)) throw new Error('Embedding model returned an empty vector.');
          return sliced;
        });
        let offset = 0;
        return groupSizes.map((count) => {
          const combined = Array<number>(options.dimensions).fill(0);
          for (const vector of vectors.slice(offset, offset + count)) {
            vector.forEach((value, dimension) => { combined[dimension] += value / count; });
          }
          offset += count;
          if (!combined.some((value) => value !== 0)) throw new Error('Embedding model returned an empty combined vector.');
          return options.normalize ? normalizeVector(combined) : combined;
        });
      };
      let index = this.cache?.key === key ? this.cache.chunks : null;
      const precomputedIds = new Set<string>();
      for (const chunk of chunks) {
        const saved = options.precomputedVectors?.[chunk.docId];
        if (saved && saved.length === options.dimensions &&
            saved.every((value) => Number.isFinite(value)) && saved.some((value) => value !== 0)) {
          precomputedIds.add(chunk.docId);
        }
      }
      if (!index) {
        const missing: MemoryIndexChunk[] = [];
        for (const chunk of chunks) {
          const saved = options.precomputedVectors?.[chunk.docId];
          if (saved && precomputedIds.has(chunk.docId)) {
            chunk.vector = options.normalize ? normalizeVector(saved) : saved.slice();
          } else {
            missing.push(chunk);
          }
        }
        const batchSize = Math.max(
          1,
          Math.min(MEMORY_EMBEDDING_DEFAULTS.maxEmbeddingBatchSize, Math.round(options.batchSize) || MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize)
        );
        for (let offset = 0; offset < missing.length; offset += batchSize) {
          const batch = missing.slice(offset, offset + batchSize);
          const vectors = await embed(
            batch.map((chunk) => `${chunk.docTitle} (${chunk.category}): ${chunk.text}`),
            false
          );
          batch.forEach((chunk, index) => {
            chunk.vector = vectors[index];
          });
        }
        index = chunks;
        this.cache = { key, chunks };
      }
      const uncachedVectors = index
        .filter((chunk) => chunk.chunkIndex === 0 && (!options.precomputedVectors || !precomputedIds.has(chunk.docId)))
        .map((chunk) => ({ docId: chunk.docId, vector: chunk.vector }));
      if (uncachedVectors.length > 0) {
        options.onIndexedVectors?.(uncachedVectors);
      }
      if (options.indexOnly) {
        succeeded = true;
        return [];
      }
      const queryVector = (await embed([options.query], true))[0];
      const results = rankMemoryChunks(options.query, index, queryVector, options.topK, options.minScore,
        options.hybridDenseWeight);
      succeeded = true;
      return results;
    } finally {
      if (succeeded && this.idleMs > 0) this.scheduleServerStop();
      else await this.stopServer();
    }
  }
}

export const embeddingRetrieval = new EmbeddingRetrieval(undefined, undefined, APP_ENV.embeddingIdleMs);
