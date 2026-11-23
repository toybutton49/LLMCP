import type { LocalDatabaseSchema } from '../db/localDatabase';
import { MEMORY_DIRECTIVE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { octoVectorDb } from '../../src/utils/memory/octoVectorDatabase';
import type { OctoVectorDatabase } from '../../src/utils/memory/octoVectorDatabase';
import { cosineSimilarity } from '../../src/utils/memory/memoryVectorIndex';
import type { DirectiveDuplicateCheck, DirectiveDuplicateMatch } from '../../src/utils/memory/directiveDuplicates';
import { embeddingRetrieval, resolveEmbeddingModel } from './embeddingRetrieval';
import { synthesizeMemoryKey } from '../../src/utils/memory/memoryScanner';
import { neuralEmbeddingIsCurrent, resolveEmbeddingBatchSize, resolveEmbeddingDimensions } from './embeddingConfig';

export interface DirectiveSimilarityRequest {
  text: string;
  /** The directive key; stored directives embed it as their title, so the candidate must too. */
  title?: string;
  excludeId?: string;
}

export interface DirectiveSimilarityDependencies {
  vectorDb: Pick<OctoVectorDatabase, 'getAllRecords'>;
  embeddings: Pick<typeof embeddingRetrieval, 'indexDocuments'>;
  resolveModel: typeof resolveEmbeddingModel;
}

const CANDIDATE_DOC_ID = '__directive_candidate__';
const DIRECTIVE_DOC_CATEGORY = 'persistent_rule';

/**
 * Compares a directive about to be saved against every stored directive (on or off) with Nomic
 * document embeddings. Stored vectors are reused when current; only the candidate and directives
 * without a current vector are embedded.
 */
export async function findSimilarDirectives(
  localDb: Pick<LocalDatabaseSchema, 'memories' | 'memoryEmbeddingConfig'>,
  request: DirectiveSimilarityRequest,
  dependencies: Partial<DirectiveSimilarityDependencies> = {}
): Promise<DirectiveDuplicateCheck> {
  const deps: DirectiveSimilarityDependencies = {
    vectorDb: dependencies.vectorDb ?? octoVectorDb,
    embeddings: dependencies.embeddings ?? embeddingRetrieval,
    resolveModel: dependencies.resolveModel ?? resolveEmbeddingModel
  };
  const threshold = MEMORY_DIRECTIVE_DEFAULTS.duplicateSimilarity;
  const text = request.text.trim();
  if (!text) throw new Error('A nonempty directive is required for the duplicate check.');
  const config = localDb.memoryEmbeddingConfig;
  const modelName = String(config.embeddingModel || '');
  const model = deps.resolveModel(modelName);
  if (!model) {
    throw new Error(`Required Nomic embedding model is missing or not selected: "${modelName}". The directive duplicate check needs it.`);
  }
  const dimensions = resolveEmbeddingDimensions(config);
  const normalize = config.normalizeEmbeddings !== false;

  const directives = (localDb.memories || []).filter((memory) =>
    memory && memory.id !== request.excludeId && String(memory.fact || '').trim());
  if (directives.length === 0) return { threshold, matches: [] };

  const recordByKey = new Map(deps.vectorDb.getAllRecords().map((record) => [record.sourceKey, record]));
  const vectors = new Map<string, number[]>();
  const title = request.title?.trim() || synthesizeMemoryKey(text, 'system_directive');
  const toEmbed = [{ id: CANDIDATE_DOC_ID, title, category: DIRECTIVE_DOC_CATEGORY, content: text }];
  for (const memory of directives) {
    const record = recordByKey.get(`memory:${memory.id}`);
    if (record && record.text === memory.fact && record.embeddingVector &&
        neuralEmbeddingIsCurrent(record, model, normalize, dimensions)) {
      vectors.set(memory.id, record.embeddingVector);
    } else {
      toEmbed.push({ id: memory.id, title: memory.key, category: DIRECTIVE_DOC_CATEGORY, content: memory.fact });
    }
  }

  const embedded = await deps.embeddings.indexDocuments({
    documents: toEmbed,
    dimensions,
    batchSize: resolveEmbeddingBatchSize(config),
    normalize
  }, model);
  for (const entry of embedded) vectors.set(entry.docId, entry.vector);
  const candidate = vectors.get(CANDIDATE_DOC_ID);
  if (!candidate) throw new Error('Nomic returned no embedding for the directive candidate.');

  const matches: DirectiveDuplicateMatch[] = [];
  for (const memory of directives) {
    const vector = vectors.get(memory.id);
    if (!vector) continue;
    const similarity = cosineSimilarity(candidate, vector);
    if (similarity < threshold) continue;
    matches.push({ memoryId: memory.id, key: memory.key, fact: memory.fact, isActive: memory.isActive, similarity });
  }
  matches.sort((a, b) => b.similarity - a.similarity);
  return { threshold, matches };
}
