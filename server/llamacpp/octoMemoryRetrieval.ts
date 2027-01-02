import { APP_ENV } from '../config/env';
import type { LocalDatabaseSchema } from '../db/localDatabase';
import { MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { resolveEmbeddingBatchSize, resolveEmbeddingDimensions } from './embeddingConfig';
import { estimateTokenCount } from '../../src/utils/tokens';
import { tokenizeWords } from '../../src/utils/structuredParsers';
import { createCuid } from '../../src/utils/memory/cuid';
import {
  ORIGIN_SCORE_MULTIPLIERS,
  getNeuralEmbeddingHash,
  isPrunedOrAbortedTurnText,
  octoVectorDb
} from '../../src/utils/memory/octoVectorDatabase';
import type {
  VectorDbRecord,
  VectorProbeHit,
  VectorProbeReference,
  VectorProbeOptions,
  VectorProbeResult
} from '../../src/utils/memory/octoVectorTypes';
import type { MemoryEmbeddingDocument } from '../../src/utils/memory/memoryVectorIndex';
import { filterSupersededConversationChunks, isConversationSourceActive } from '../../src/utils/memory/octoVectorRecords';

import {
  embeddingRetrieval,
  requireEmbeddingModel,
  type EmbeddingModel
} from './embeddingRetrieval';

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA > 0 && normB > 0 ? dot / Math.sqrt(normA * normB) : 0;
}

/**
 * Takes hits in rank order, but a hit nearly identical to one already chosen (a repeated
 * question, a restated answer) waits until distinct records have had their slot.
 */
function selectDistinctHits(ranked: VectorProbeHit[], topK: number, vectors: Map<string, number[]>): VectorProbeHit[] {
  const chosen: VectorProbeHit[] = [];
  const deferred: VectorProbeHit[] = [];
  for (const hit of ranked) {
    if (chosen.length >= topK) break;
    const vector = vectors.get(hit.sourceKey);
    const duplicate = vector !== undefined && chosen.some((picked) => {
      const other = vectors.get(picked.sourceKey);
      return other !== undefined && cosineSimilarity(vector, other) >= MEMORY_PROBE_DEFAULTS.duplicateSimilarity;
    });
    if (duplicate) deferred.push(hit);
    else chosen.push(hit);
  }
  return [...chosen, ...deferred].slice(0, topK);
}

/** The contiguous word window of the text that fits the budget and covers the most query terms. */
function excerptForQuery(text: string, query: string, maxTokens: number): string {
  const words = text.split(' ').filter(Boolean);
  const queryTerms = new Set(tokenizeWords(query.toLowerCase(), 2));
  const wordTerms = words.map((word) => tokenizeWords(word.toLowerCase(), 2).filter((term) => queryTerms.has(term)));
  const maxChars = Math.max(1, Math.floor(maxTokens * (text.length / Math.max(1, estimateTokenCount(text)))));
  let best = { start: 0, end: 0, score: -1 };
  let windowEnd = 0;
  let chars = 0;
  const windowTermCounts = new Map<string, number>();
  for (let start = 0; start < words.length; start++) {
    while (windowEnd < words.length && chars + words[windowEnd].length + 1 <= maxChars) {
      chars += words[windowEnd].length + 1;
      for (const term of wordTerms[windowEnd]) {
        windowTermCounts.set(term, (windowTermCounts.get(term) || 0) + 1);
      }
      windowEnd++;
    }
    if (windowTermCounts.size > best.score) best = { start, end: windowEnd, score: windowTermCounts.size };
    if (windowEnd >= words.length) break;
    if (windowEnd > start) {
      chars -= words[start].length + 1;
      for (const term of wordTerms[start]) {
        const nextCount = (windowTermCounts.get(term) || 1) - 1;
        if (nextCount <= 0) windowTermCounts.delete(term);
        else windowTermCounts.set(term, nextCount);
      }
    } else {
      windowEnd = start + 1;
    }
  }
  let { start, end } = best;
  const termCounts = new Map<string, number>();
  for (let i = start; i < end; i++) for (const term of wordTerms[i]) termCounts.set(term, (termCounts.get(term) || 0) + 1);
  const loss = (index: number) => wordTerms[index].filter((term) => termCounts.get(term) === 1).length;
  while (end > start && estimateTokenCount(words.slice(start, end).join(' ')) > maxTokens) {
    const dropStart = loss(start) <= loss(end - 1);
    const index = dropStart ? start : end - 1;
    for (const term of wordTerms[index]) termCounts.set(term, (termCounts.get(term) || 0) - 1);
    if (dropStart) start++;
    else end--;
  }
  return words.slice(start, end).join(' ');
}

/**
 * Shares the probe budget across every hit, smallest blocks first, so one long record cannot
 * crowd the rest out. A record larger than its share is cut to the part that best matches the
 * query and labelled as an excerpt, so the model never silently loses a ranked hit.
 */
function formatProbeContext(
  topHits: VectorProbeHit[],
  query: string,
  maxTokens: number,
  handleStart: number
): { context: string[]; references: VectorProbeReference[]; tokenCount: number } {
  // The model sees short handles; the cUID stays server-side in the returned references.
  const describe = (hit: VectorProbeHit) => {
    const kind = hit.recordType === 'conversation_turn'
      ? `Turn from "${hit.sessionTitle || 'Chat'}" (${hit.role || 'user'})`
      : `Directive "${hit.title}"`;
    return `${kind} | ${hit.createdAt.slice(0, 10)} | relevance ${hit.hybridScore.toFixed(2)}`;
  };
  const widestHandle = `M${handleStart + topHits.length}`;
  const blocks = topHits.map((hit) => {
    const sizing = `[${widestHandle} | ${describe(hit)}`;
    return { hit, cost: estimateTokenCount(`${sizing}]\n${hit.text}`), allowance: 0 };
  });
  let remaining = maxTokens;
  const byCost = [...blocks].sort((a, b) => a.cost - b.cost);
  byCost.forEach((block, index) => {
    block.allowance = Math.min(block.cost, Math.floor(remaining / (byCost.length - index)));
    remaining -= block.allowance;
  });
  const context: string[] = [];
  const references: VectorProbeReference[] = [];
  let tokenCount = 0;
  for (const block of blocks) {
    const handle = `M${handleStart + references.length}`;
    const baseHeader = `[${handle} | ${describe(block.hit)}`;
    let rendered = `${baseHeader}]\n${block.hit.text}`;
    if (block.cost > block.allowance) {
      const header = `${baseHeader} | excerpt]\n... `;
      const excerpt = excerptForQuery(block.hit.text, query, block.allowance - estimateTokenCount(`${header} ...`));
      if (!excerpt) continue;
      rendered = `${header}${excerpt} ...`;
    }
    const tokens = estimateTokenCount(rendered);
    if (tokenCount + tokens > maxTokens) continue;
    context.push(rendered);
    references.push({
      handle,
      cuid: block.hit.cuid,
      title: block.hit.title,
      recordType: block.hit.recordType,
      cosineScore: block.hit.cosineScore
    });
    tokenCount += tokens;
  }
  if (context.length === 0 && topHits.length > 1) {
    return formatProbeContext(topHits.slice(0, -1), query, maxTokens, handleStart);
  }
  return { context, references, tokenCount };
}

export function inferProjectScope(
  query: string,
  records: Array<Pick<VectorDbRecord, 'title' | 'sessionTitle'>>
): string | null {
  const words = tokenizeWords(query, 1);
  if (words.length < 2) return null;
  const generic = new Set([
    'project', 'thread', 'research', 'schedule', 'team', 'details', 'context',
    'current', 'stored', 'previous', 'all', 'the', 'this', 'that'
  ]);
  const searchableTitles = records.map((record) =>
    `${record.sessionTitle || ''} ${record.title || ''}`.toLowerCase()
  );
  let bestPhrase: string | null = null;
  let bestCount = 0;
  for (let index = 0; index < words.length - 1; index++) {
    const pair = words.slice(index, index + 2);
    if (pair.some((word) => generic.has(word))) continue;
    const phrase = pair.join(' ');
    const count = searchableTitles.filter((title) => title.includes(phrase)).length;
    if (count > bestCount) {
      bestCount = count;
      bestPhrase = phrase;
    }
  }
  return bestCount > 0 ? bestPhrase : null;
}

export async function probeWorkspaceMemory(
  localDb: Pick<LocalDatabaseSchema, 'memoryEmbeddingConfig' | 'memories' | 'messagesBySession' | 'sessions'>,
  options: VectorProbeOptions & {
    currentSessionId?: string;
    activeMessageIds?: string[];
  }
): Promise<VectorProbeResult> {
  const query = options.query.trim();
  if (!query) throw new Error('A nonempty query is required for Nomic memory retrieval.');
  const config = localDb.memoryEmbeddingConfig;
  const model = requireEmbeddingModel(String(config.embeddingModel || ''), 'Memory retrieval');
  octoVectorDb.syncFromStores({
    messagesBySession: localDb.messagesBySession,
    memories: localDb.memories,
    sessions: localDb.sessions
  });
  const dimensions = resolveEmbeddingDimensions(config);
  const batchSize = resolveEmbeddingBatchSize(config);
  return probeOctoMemoryWithModel({
    ...options,
    query,
    includeArchivedSessionId: options.currentSessionId,
    activeSourceKeys: options.activeMessageIds?.map((id) => `turn:${options.currentSessionId}:${id}`),
    maxTokens: Math.max(
      1,
      Math.min(4000, Number(options.maxTokens) || APP_ENV.memoryProbeMaxTokens)
    )
  }, model, dimensions, batchSize, undefined, config.normalizeEmbeddings !== false);
}

export async function probeOctoMemoryWithModel(
  options: VectorProbeOptions,
  model: EmbeddingModel,
  dimensions: number,
  batchSize: number,
  retriever: Pick<typeof embeddingRetrieval, 'search'> = embeddingRetrieval,
  normalize = true
): Promise<VectorProbeResult> {
  const start = performance.now();
  const cleanQuery = options.query.trim();
  const activeKeys = new Set(options.activeSourceKeys || []);
  const records = filterSupersededConversationChunks(octoVectorDb.getAllRecords()).filter((record) => {
    if (isPrunedOrAbortedTurnText(record.text)) return false;
    // Deactivated memory directives stay stored but are not injected as active rules.
    if (record.recordType === 'memory_directive' && !record.sourceActive) return false;
    // Deleted-chat turns must not remain searchable, even if a leftover inactive record is still on disk.
    if (record.recordType === 'conversation_turn' && !record.sourceActive) return false;
    if (options.scope === 'memories' && record.recordType !== 'memory_directive') return false;
    if (options.scope === 'conversations' && record.recordType !== 'conversation_turn') return false;
    if (options.excludeSessionId && record.sessionId === options.excludeSessionId) return false;
    if (options.includeArchivedSessionId &&
        record.sessionId === options.includeArchivedSessionId &&
        isConversationSourceActive(record.sourceKey, activeKeys)) return false;
    return true;
  });

  if (!cleanQuery || records.length === 0) {
    return {
      query: cleanQuery,
      queryCuid: createCuid(),
      model: model.fileName,
      dimensions,
      totalIndexedRecords: octoVectorDb.getAllRecords().length,
      searchedRecords: cleanQuery ? records.length : 0,
      hits: [],
      formattedContext: '',
      references: [],
      estimatedTokens: 0,
      durationMs: Number((performance.now() - start).toFixed(2))
    };
  }

  // Each record must stay a single embedding chunk; cached vectors are stored per record, not per chunk.
  const documents: MemoryEmbeddingDocument[] = records.map((record) => ({
    id: record.cuid,
    title: record.title,
    category: record.originRole,
    content: record.text.slice(0, MEMORY_PROBE_DEFAULTS.maxEmbeddedRecordChars)
  }));
  const recordByCuid = new Map(records.map((record) => [record.cuid, record]));
  const currentVector = (record: VectorDbRecord): number[] | undefined =>
    record.embeddingModel === model.fileName &&
    record.embeddingRevision === model.revision &&
    record.embeddingHash === getNeuralEmbeddingHash(record) &&
    record.embeddingNormalized === normalize &&
    record.embeddingVector?.length === dimensions ? record.embeddingVector : undefined;
  const precomputedVectors: Record<string, number[]> = {};
  const knownVectorsBySource = new Map<string, number[]>();
  for (const record of records) {
    const vector = currentVector(record);
    if (vector) {
      precomputedVectors[record.cuid] = vector;
      knownVectorsBySource.set(record.sourceKey, vector);
    }
  }
  const retrievalHits = await retriever.search({
    query: cleanQuery,
    documents,
    model: model.fileName,
    dimensions,
    batchSize,
    normalize,
    chunkSize: MEMORY_PROBE_DEFAULTS.recordChunkSize,
    chunkOverlap: 0,
    topK: records.length,
    minScore: 0,
    hybridDenseWeight: options.hybridDenseWeight ?? MEMORY_PROBE_DEFAULTS.hybridDenseWeight,
    precomputedVectors,
    onIndexedVectors: (vectors) => {
      for (const entry of vectors) {
        const record = recordByCuid.get(entry.docId);
        if (record) knownVectorsBySource.set(record.sourceKey, entry.vector);
      }
      octoVectorDb.updateNeuralEmbeddings(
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
    }
  }, model);
  const minScore = options.minCosineScore ?? MEMORY_PROBE_DEFAULTS.minCosineScore;
  const hits: VectorProbeHit[] = [];
  const seeksPersonalIdentity = /\b(?:personal|preferred)\s+name\b|\bmy name is\b|\bcall me\b/i
    .test(cleanQuery);

  for (const result of retrievalHits) {
    const record = recordByCuid.get(result.docId);
    if (!record) continue;
    const originRole = record.originRole;
    const importanceBoost = typeof record.importance === 'number'
      ? MEMORY_PROBE_DEFAULTS.importanceMultipliers[Math.max(1, Math.min(5, Math.round(record.importance))) - 1]
      : 1;
    let score = Number((
      result.similarityScore *
      importanceBoost *
      ORIGIN_SCORE_MULTIPLIERS[originRole]
    ).toFixed(4));
    if (seeksPersonalIdentity && record.role === 'user') {
      const text = record.text.trim();
      if (/\bmy\s+name\s+is\b|\bcall me\b/i.test(text)) score *= 1.2;
      else if (text.includes('?')) score *= 0.6;
      score = Number(score.toFixed(4));
    }
    if (score < minScore) continue;
    hits.push({
      cuid: record.cuid,
      sourceKey: record.sourceKey,
      recordType: record.recordType,
      originRole,
      title: record.title,
      text: record.text,
      role: record.role,
      sessionId: record.sessionId,
      sessionTitle: record.sessionTitle,
      cosineScore: result.similarityScore,
      hybridScore: score,
      createdAt: record.createdAt
    });
  }

  hits.sort((a, b) => b.hybridScore - a.hybridScore);

  const projectScope = inferProjectScope(cleanQuery, records);
  const scopedHits = projectScope
    ? hits.filter((hit) => `${hit.sessionTitle || ''} ${hit.title || ''} ${hit.text}`.toLowerCase().includes(projectScope))
    : [];
  const rankedHits = scopedHits.length > 0 ? scopedHits : hits;

  const correctionTerms = new Set([
    'corrected', 'current', 'latest', 'authoritative', 'superseded',
    'reconcile', 'revised'
  ]);
  const seeksCorrection = tokenizeWords(cleanQuery.toLowerCase(), 2)
    .some((term) => correctionTerms.has(term));
  const conversationTimes = rankedHits
    .filter((hit) => hit.recordType === 'conversation_turn')
    .map((hit) => Date.parse(hit.createdAt))
    .filter(Number.isFinite);
  if (seeksCorrection && conversationTimes.length > 1) {
    const oldest = Math.min(...conversationTimes);
    const newest = Math.max(...conversationTimes);
    const span = Math.max(1, newest - oldest);
    for (const hit of rankedHits) {
      if (hit.recordType !== 'conversation_turn') continue;
      const ageWeight = (Date.parse(hit.createdAt) - oldest) / span;
      hit.hybridScore = Number((hit.hybridScore * (0.9 + (ageWeight * 0.2))).toFixed(4));
    }
    rankedHits.sort((a, b) => b.hybridScore - a.hybridScore);
  }

  const strongestHit = rankedHits[0]?.hybridScore ?? 0;
  const relativeFloor = strongestHit * MEMORY_PROBE_DEFAULTS.relativeFloorRatio;
  const meaningfulHits = rankedHits.filter((hit) => hit.hybridScore >= Math.max(minScore, relativeFloor));

  const topHits = selectDistinctHits(meaningfulHits, options.topK ?? MEMORY_PROBE_DEFAULTS.topK, knownVectorsBySource);
  const { context, references, tokenCount } = formatProbeContext(topHits, cleanQuery,
    options.maxTokens ?? MEMORY_PROBE_DEFAULTS.maxTokens, Math.max(1, Math.floor(options.handleStart ?? 1)));

  return {
    query: cleanQuery,
    queryCuid: createCuid(),
    model: model.fileName,
    dimensions,
    totalIndexedRecords: octoVectorDb.getAllRecords().length,
    searchedRecords: records.length,
    hits: topHits,
    formattedContext: context.join('\n\n'),
    references,
    estimatedTokens: tokenCount,
    durationMs: Number((performance.now() - start).toFixed(2))
  };
}
