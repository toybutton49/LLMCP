/** Persistent Octo vector store with CUID tags and local-model embeddings. */

import fs from 'node:fs';
import path from 'node:path';
import { MEMORY_EMBEDDING_DEFAULTS, MEMORY_PROBE_DEFAULTS, RUNTIME_DEFAULTS } from '../../data/runtimeDefaults';
import { chunkMemoryText } from './memoryVectorIndex';
import { createCuid, isCuid } from './cuid';
import { rateTurnImportance } from './memoryScanner';
import { collapseWhitespace } from '../structuredParsers';

import type { MemoryFactInput } from '../workspaceTypes';
import type { WorkspaceMessage, WorkspaceSession } from '../../data/seedData';
import type { EmbedWriteInput, VectorDbFileSchema, VectorDbRecord } from './octoVectorTypes';
import {
  ORIGIN_SCORE_MULTIPLIERS,
  conversationChatStillPresent,
  getNeuralEmbeddingHash,
  isPrunedOrAbortedTurnText,
  isLowValueAssistantTurn,
  resolveOriginRole
} from './octoVectorRecords';
import {
  VECTOR_DB_FILE_VERSION,
  serializeVectorRecord,
  validateVectorFileHeader,
  validateVectorRecord,
  VectorSchemaError
} from './octoVectorSchema';
export type * from './octoVectorTypes';
export { ORIGIN_SCORE_MULTIPLIERS, getNeuralEmbeddingHash, isPrunedOrAbortedTurnText };

interface LegacyRecordFields {
  vector?: unknown;
  model?: unknown;
  dimensions?: unknown;
  fileId?: unknown;
  chunkIndex?: unknown;
  pinned?: unknown;
}

let nextVectorTempWriteId = 0;

function summarizeNeuralEmbeddings(
  records: VectorDbRecord[]
): Pick<VectorDbFileSchema, 'embeddingModel' | 'dimensions'> {
  const counts = new Map<string, { count: number; lengths: Map<number, number> }>();
  for (const record of records) {
    if (!record.embeddingModel || !record.embeddingVector?.length) continue;
    const entry = counts.get(record.embeddingModel) ?? { count: 0, lengths: new Map<number, number>() };
    entry.count++;
    const length = record.embeddingVector.length;
    entry.lengths.set(length, (entry.lengths.get(length) ?? 0) + 1);
    counts.set(record.embeddingModel, entry);
  }
  let best: [string, { count: number; lengths: Map<number, number> }] | undefined;
  for (const candidate of counts) {
    if (!best || candidate[1].count > best[1].count) best = candidate;
  }
  if (!best) return { embeddingModel: null, dimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions };
  let dimensions = 0;
  let dimensionCount = 0;
  for (const [length, count] of best[1].lengths) {
    if (count > dimensionCount) {
      dimensions = length;
      dimensionCount = count;
    }
  }
  return { embeddingModel: best[0], dimensions };
}

export class OctoVectorDatabase {
  private readonly explicitFilePath?: string;
  private recordsByKey: Map<string, VectorDbRecord> = new Map();
  private syncedTurnCache: Map<
    string,
    {
      rawContent: string;
      memoryRecall: boolean;
      sessionTitle: string;
      createdAt: string | undefined;
      chunkKeys: string[];
    }
  > = new Map();
  private loaded = false;
  private loadedPath = '';
  private dirty = false;

  constructor(options?: { filePath?: string }) {
    this.explicitFilePath = options?.filePath;
  }

  private resolveFilePath(): string {
    if (this.explicitFilePath) return this.explicitFilePath;
    const envVectorPath = process.env.LLMCP_VECTOR_DB_PATH?.trim();
    if (envVectorPath) return path.resolve(process.cwd(), envVectorPath);
    const dbRelPath = process.env.LOCAL_DB_PATH?.trim() || RUNTIME_DEFAULTS.localDbPath;
    return path.resolve(process.cwd(), path.dirname(dbRelPath), RUNTIME_DEFAULTS.vectorDbFileName);
  }

  public ensureLoaded(): void {
    const currentPath = this.resolveFilePath();
    if (this.loaded && this.loadedPath === currentPath) return;
    if (this.loaded && this.loadedPath !== currentPath) {
      this.recordsByKey.clear();
      this.syncedTurnCache.clear();
      this.dirty = false;
    }
    this.loaded = true;
    this.loadedPath = currentPath;
    try {
      if (fs.existsSync(currentPath)) {
        const header = validateVectorFileHeader(JSON.parse(fs.readFileSync(currentPath, 'utf-8')));
        const isCurrentVersion = header.version === VECTOR_DB_FILE_VERSION;
        for (const raw of header.records) {
          const record = isCurrentVersion ? validateVectorRecord(raw) : this.migrateLegacyRecord(raw);
          if (!record) continue;
          if (!isCuid(record.cuid)) {
            throw new Error(`Vector record ${record.sourceKey} has an invalid cUID`);
          }
          const rated = this.rateUnratedTurn(record);
          if (rated !== record) this.dirty = true;
          this.recordsByKey.set(record.sourceKey, rated);
        }
        if (!isCurrentVersion) this.dirty = true;
      }
    } catch (error) {
      this.loaded = false;
      this.loadedPath = '';
      this.recordsByKey.clear();
      this.syncedTurnCache.clear();
      const message = `Failed to load vector database ${currentPath}: ${error instanceof Error ? error.message : String(error)}`;
      if (error instanceof VectorSchemaError) throw new VectorSchemaError(message, { cause: error });
      throw new Error(message, { cause: error });
    }
  }

  /**
   * Turns archived before importance rating existed are rated once so every searched record
   * carries a ranking boost. Deleted-chat turns are forgotten on sync and are not rated here.
   */
  private rateUnratedTurn(record: VectorDbRecord): VectorDbRecord {
    if (record.recordType !== 'conversation_turn' || typeof record.importance === 'number') return record;
    const role = record.role === 'assistant' ? 'assistant' : 'user';
    return {
      ...record,
      importance: rateTurnImportance(record.text, role, record.originRole === 'memory_recall')
    };
  }

  /** Upgrades v1-v3 records: strips the removed placeholder-vector, document and pinning fields, adds sourceActive. */
  private migrateLegacyRecord(raw: unknown): VectorDbRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as VectorDbRecord & LegacyRecordFields;
    if (!rec.sourceKey || typeof rec.text !== 'string' || !rec.text.trim() || isPrunedOrAbortedTurnText(rec.text)) {
      return null;
    }
    // Records indexed from the removed document library have no usable source.
    if ((rec.recordType as string) === 'file_chunk') return null;
    const { vector: _vector, model: _model, dimensions: _dimensions, fileId: _fileId, chunkIndex: _chunkIndex, pinned: _pinned, ...current } = rec;
    const now = new Date().toISOString();
    return validateVectorRecord({
      ...current,
      cuid: isCuid(current.cuid) ? current.cuid : createCuid(),
      title: typeof current.title === 'string' ? current.title : '',
      originRole: resolveOriginRole(current.recordType || 'conversation_turn', current.role, current.originRole),
      sourceActive: typeof current.sourceActive === 'boolean' ? current.sourceActive : true,
      createdAt: current.createdAt || now,
      updatedAt: current.updatedAt || now
    });
  }

  private setSourceActive(sourceKey: string, active: boolean): void {
    const record = this.recordsByKey.get(sourceKey);
    if (!record || record.sourceActive === active) return;
    this.recordsByKey.set(sourceKey, { ...record, sourceActive: active, updatedAt: new Date().toISOString() });
    this.dirty = true;
  }

  private forgetConversationRecord(sourceKey: string): void {
    if (!this.recordsByKey.has(sourceKey)) return;
    this.recordsByKey.delete(sourceKey);
    this.syncedTurnCache.delete(sourceKey);
    const chunkMarker = sourceKey.lastIndexOf(':chunk:');
    if (chunkMarker >= 0) this.syncedTurnCache.delete(sourceKey.slice(0, chunkMarker));
    this.dirty = true;
  }

  public persistToDisk(force = false): void {
    const currentPath = this.resolveFilePath();
    if (!force && !this.dirty && fs.existsSync(currentPath)) {
      return;
    }
    try {
      const dir = path.dirname(currentPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const records = Array.from(this.recordsByKey.values());
      // Every record is validated and written with the full fixed key set; invalid data never reaches disk.
      const payload = {
        version: VECTOR_DB_FILE_VERSION,
        ...summarizeNeuralEmbeddings(records),
        updatedAt: new Date().toISOString(),
        records: records.map(serializeVectorRecord)
      };
      const tmpPath = `${currentPath}.${process.pid}.${Date.now()}.${++nextVectorTempWriteId}.tmp`;
      try {
        fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
        fs.renameSync(tmpPath, currentPath);
      } finally {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup failure
        }
      }
      this.dirty = false;
    } catch (error) {
      throw new Error(`Failed to persist vector database ${currentPath}`, { cause: error });
    }
  }

  public embedAndWrite(input: EmbedWriteInput): VectorDbRecord | null {
    this.ensureLoaded();
    if (isPrunedOrAbortedTurnText(input.text)) {
      return null;
    }
    const cleanText = collapseWhitespace(input.text || '').trim();
    if (!cleanText) {
      return null;
    }

    const now = new Date().toISOString();
    const existing = input.sourceKey ? this.recordsByKey.get(input.sourceKey) : undefined;
    const cuid = input.cuid && isCuid(input.cuid)
      ? input.cuid
      : existing?.cuid && isCuid(existing.cuid) ? existing.cuid : createCuid();
    const sourceKey = input.sourceKey || `${input.recordType}:${cuid}`;
    const originRole = resolveOriginRole(input.recordType, input.role, input.originRole);

    if (existing && existing.text === cleanText) {
      const next: VectorDbRecord = {
        ...existing,
        cuid,
        originRole,
        title: input.title || existing.title,
        importance: input.importance ?? existing.importance,
        sourceActive: true
      };
      const changed = (['cuid', 'originRole', 'title', 'importance', 'sourceActive'] as const)
        .some((key) => next[key] !== existing[key]);
      if (!changed) return existing;
      const updated = { ...next, updatedAt: now };
      this.recordsByKey.set(sourceKey, updated);
      this.dirty = true;
      return updated;
    }

    // Text changed (or new record): Nomic embedding fields are omitted so retrieval re-embeds it.
    const record: VectorDbRecord = {
      cuid,
      sourceKey,
      recordType: input.recordType,
      originRole,
      sessionId: input.sessionId,
      sessionTitle: input.sessionTitle,
      role: input.role,
      title: input.title,
      text: cleanText,
      importance: input.importance,
      sourceActive: true,
      createdAt: existing?.createdAt || input.createdAt || now,
      updatedAt: now
    };

    this.recordsByKey.set(sourceKey, record);
    this.syncedTurnCache.delete(sourceKey);
    this.dirty = true;
    return record;
  }

  public syncFromStores(params: {
    memories?: MemoryFactInput[];
    messagesBySession?: Record<string, WorkspaceMessage[]>;
    sessions?: WorkspaceSession[];
    persist?: boolean;
  }): { indexedCount: number; totalRecords: number } {
    this.ensureLoaded();
    let indexedCount = 0;
    const managedKeys = new Set<string>();

    const sessionTitleMap = new Map<string, string>();
    for (const s of params.sessions || []) {
      sessionTitleMap.set(s.id, s.title || 'Chat Session');
    }

    // 1. Index active memory directives (persistent_rule -> 1.25x); a record reuses its memory's cUID
    const usedCuids = new Set<string>();
    for (const mem of params.memories || []) {
      if (!mem || !mem.isActive) continue;
      const text = collapseWhitespace(`${mem.key}: ${mem.fact}`).trim();
      if (!text || isPrunedOrAbortedTurnText(text)) continue;
      const memoryCuid = mem.cuid && isCuid(mem.cuid) && !usedCuids.has(mem.cuid) ? mem.cuid : undefined;
      if (memoryCuid) usedCuids.add(memoryCuid);
      const rec = this.embedAndWrite({
        cuid: memoryCuid,
        sourceKey: `memory:${mem.id}`,
        recordType: 'memory_directive',
        originRole: mem.category === 'reference' ? 'assistant_synthesis' : 'persistent_rule',
        title: mem.key || 'Directive',
        text: mem.fact,
        importance: mem.importance,
        createdAt: mem.createdAt
      });
      if (rec) {
        managedKeys.add(rec.sourceKey);
        indexedCount++;
      }
    }

    // 2. Index conversation turns (excluding aborted turns & diagnostics)
    for (const [sessionId, msgList] of Object.entries(params.messagesBySession || {})) {
      const sTitle = sessionTitleMap.get(sessionId) || 'Previous Chat';
      for (let i = 0; i < (msgList || []).length; i++) {
        const msg = msgList[i];
        if (!msg || !msg.content || typeof msg.content !== 'string') continue;
        const role = msg.role === 'assistant' ? 'assistant' : 'user';
        const memoryRecall = role === 'assistant' && (msg.memoryProbeCount ?? 0) > 0;
        const sourceKey = `turn:${sessionId}:${msg.id || i}`;
        const createdAt = msg.createdAt || msg.timestamp;
        const cachedTurn = this.syncedTurnCache.get(sourceKey);
        if (
          cachedTurn &&
          cachedTurn.rawContent === msg.content &&
          cachedTurn.memoryRecall === memoryRecall &&
          cachedTurn.sessionTitle === sTitle &&
          cachedTurn.createdAt === createdAt &&
          cachedTurn.chunkKeys.every((ck) => this.recordsByKey.has(ck))
        ) {
          for (const ck of cachedTurn.chunkKeys) {
            this.setSourceActive(ck, true);
            managedKeys.add(ck);
            indexedCount++;
          }
          continue;
        }
        if (isPrunedOrAbortedTurnText(msg.content)) {
          this.syncedTurnCache.set(sourceKey, { rawContent: msg.content, memoryRecall, sessionTitle: sTitle, createdAt, chunkKeys: [] });
          continue;
        }
        if (role === 'assistant' && isLowValueAssistantTurn(msg.content)) {
          this.syncedTurnCache.set(sourceKey, { rawContent: msg.content, memoryRecall, sessionTitle: sTitle, createdAt, chunkKeys: [] });
          continue;
        }
        const flat = collapseWhitespace(msg.content).trim();
        if (flat.length < 10) {
          this.syncedTurnCache.set(sourceKey, { rawContent: msg.content, memoryRecall, sessionTitle: sTitle, createdAt, chunkKeys: [] });
          continue;
        }

        const chunks = chunkMemoryText(flat, MEMORY_PROBE_DEFAULTS.maxEmbeddedRecordChars, MEMORY_PROBE_DEFAULTS.recordChunkOverlapChars);
        const turnChunkKeys: string[] = [];
        for (const [chunkIndex, text] of chunks.entries()) {
          const rec = this.embedAndWrite({
            sourceKey: chunkIndex === 0 ? sourceKey : `${sourceKey}:chunk:${chunkIndex}`,
            recordType: 'conversation_turn',
            originRole: memoryRecall ? 'memory_recall' : role === 'assistant' ? 'assistant_synthesis' : 'user',
            sessionId,
            sessionTitle: sTitle,
            role,
            title: `${sTitle} (${role === 'assistant' ? 'Assistant' : 'User'})`,
            text,
            importance: rateTurnImportance(text, role, memoryRecall),
            createdAt
          });
          if (rec) {
            turnChunkKeys.push(rec.sourceKey);
            managedKeys.add(rec.sourceKey);
            indexedCount++;
          }
        }
        this.syncedTurnCache.set(sourceKey, {
          rawContent: msg.content,
          memoryRecall,
          sessionTitle: sTitle,
          createdAt,
          chunkKeys: turnChunkKeys
        });
      }
    }

    for (const [key, record] of Array.from(this.recordsByKey.entries())) {
      const conversationRecord =
        params.messagesBySession !== undefined &&
        (key.startsWith('turn:') || key.startsWith('tool:')) &&
        record.recordType === 'conversation_turn';
      if (conversationRecord) {
        if (key.startsWith('tool:')) {
          if (conversationChatStillPresent(record, params)) this.setSourceActive(key, true);
          else this.forgetConversationRecord(key);
          continue;
        }
        if (!managedKeys.has(key)) this.forgetConversationRecord(key);
        continue;
      }
      // Deactivated directives that still exist stay stored and inactive; deleted chats do not.
      if (params.memories !== undefined && key.startsWith('memory:') && record.recordType === 'memory_directive') {
        this.setSourceActive(key, managedKeys.has(key));
      }
    }

    const currentPath = this.resolveFilePath();
    if (params.persist !== false && (this.dirty || !fs.existsSync(currentPath))) {
      this.persistToDisk();
    }

    return {
      indexedCount,
      totalRecords: this.recordsByKey.size
    };
  }

  public getAllRecords(): VectorDbRecord[] {
    this.ensureLoaded();
    return Array.from(this.recordsByKey.values());
  }

  public updateNeuralEmbeddings(
    model: string,
    revision: string,
    embeddings: Array<{ sourceKey: string; vector: number[]; expectedHash?: string }>,
    normalized = true
  ): number {
    this.ensureLoaded();
    let updatedCount = 0;
    for (const embedding of embeddings) {
      const record = this.recordsByKey.get(embedding.sourceKey);
      if (!record || !embedding.vector.length ||
          !embedding.vector.every((value) => Number.isFinite(value)) ||
          !embedding.vector.some((value) => value !== 0)) {
        continue;
      }
      const embeddingHash = getNeuralEmbeddingHash(record);
      if (embedding.expectedHash && embedding.expectedHash !== embeddingHash) continue;
      const unchanged = record.embeddingModel === model &&
        record.embeddingRevision === revision &&
        record.embeddingHash === embeddingHash &&
        record.embeddingNormalized === normalized &&
        record.embeddingVector?.length === embedding.vector.length &&
        record.embeddingVector.every((value, index) => value === embedding.vector[index]);
      if (unchanged) continue;
      this.recordsByKey.set(record.sourceKey, {
        ...record,
        embeddingVector: embedding.vector.slice(),
        embeddingModel: model,
        embeddingRevision: revision,
        embeddingHash,
        embeddingNormalized: normalized
      });
      updatedCount++;
    }
    if (updatedCount > 0) {
      this.dirty = true;
      this.persistToDisk();
    }
    return updatedCount;
  }

}

export const octoVectorDb = new OctoVectorDatabase();
