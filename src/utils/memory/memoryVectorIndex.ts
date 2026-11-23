// Chunking and hybrid ranking for Nomic memory records. Vectors always come from the embedding model.
import { normalizeLineEndings, splitParagraphs, tokenizeWords } from '../structuredParsers';
import { isBinaryOrImageFile } from '../binaryGuards';

export interface MemoryEmbeddingDocument {
  id: string;
  title: string;
  category: string;
  content: string;
}

export interface MemoryIndexChunk {
  chunkId: string;
  docId: string;
  docTitle: string;
  category: string;
  chunkIndex: number;
  text: string;
  vector: number[];
}

export interface MemoryRetrievalHit {
  chunkId: string;
  docId: string;
  docTitle: string;
  category: string;
  chunkIndex: number;
  text: string;
  similarityScore: number;
}

export function chunkMemoryText(
  text: string,
  maxChars: number = 420,
  overlapChars: number = 60
): string[] {
  const safeMax = Math.max(80, Math.min(4000, Number(maxChars) || 420));
  const parsedOverlap = Number(overlapChars);
  const safeOverlap = Math.max(0, Math.min(safeMax - 40, Number.isFinite(parsedOverlap) ? parsedOverlap : 60));

  const cleaned = normalizeLineEndings(text).trim();
  if (!cleaned) return [];
  if (cleaned.length <= safeMax) return [cleaned];

  const paragraphs = splitParagraphs(cleaned);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    const trimmedPara = para.trim();
    if (!trimmedPara) continue;

    if ((current + '\n\n' + trimmedPara).trim().length <= safeMax) {
      current = current ? `${current}\n\n${trimmedPara}` : trimmedPara;
    } else {
      if (current) {
        chunks.push(current);
      }
      if (trimmedPara.length <= safeMax) {
        current = trimmedPara;
      } else {
        let start = 0;
        while (start < trimmedPara.length) {
          const slice = trimmedPara.slice(start, start + safeMax).trim();
          if (slice) chunks.push(slice);
          if (start + safeMax >= trimmedPara.length) break;
          start += Math.max(1, safeMax - safeOverlap);
        }
        current = '';
      }
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

export function normalizeVector(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec.slice();
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export function cosineSimilarity(vecA: number[], vecB: number[]): number {
  const len = Math.min(vecA.length, vecB.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return Number((dot / denom).toFixed(4));
}

/** Splits memory documents into chunks awaiting embedding vectors; binary-looking records are skipped. */
export function buildMemoryChunks(
  documents: MemoryEmbeddingDocument[],
  chunkSize: number,
  chunkOverlap: number
): MemoryIndexChunk[] {
  const index: MemoryIndexChunk[] = [];
  for (const doc of documents) {
    if (
      isBinaryOrImageFile(doc.title, undefined, doc.content) ||
      doc.content.startsWith('[Binary Media:') ||
      doc.content.startsWith('[Attached Binary Media:')
    ) {
      continue;
    }
    chunkMemoryText(doc.content, chunkSize, chunkOverlap).forEach((text, idx) => {
      index.push({
        chunkId: `${doc.id}_c${idx}`,
        docId: doc.id,
        docTitle: doc.title,
        category: doc.category,
        chunkIndex: idx,
        text,
        vector: []
      });
    });
  }
  return index;
}

/** Ranks embedded chunks by a weighted blend of cosine similarity and query keyword overlap. */
export function rankMemoryChunks(
  query: string,
  chunks: MemoryIndexChunk[],
  queryVector: number[],
  topK: number,
  minScore: number,
  hybridDenseWeight: number
): MemoryRetrievalHit[] {
  const trimmed = query.trim();
  if (!trimmed || chunks.length === 0 || topK <= 0) return [];
  if (!Array.isArray(queryVector) || queryVector.length === 0) {
    throw new Error('A query embedding vector is required to rank memory records.');
  }
  if (chunks.some((chunk) => chunk.vector.length !== queryVector.length)) {
    throw new Error('Query and document embedding dimensions do not match.');
  }

  const denseWeight = Math.max(0, Math.min(1, Number(hybridDenseWeight)));
  const lexicalWeight = Number((1 - denseWeight).toFixed(4));
  const queryTerms = Array.from(new Set(tokenizeWords(trimmed, 3)));
  const scored: MemoryRetrievalHit[] = [];

  for (const chunk of chunks) {
    const denseSim = cosineSimilarity(queryVector, chunk.vector);
    const haystack = `${chunk.docTitle} ${chunk.category} ${chunk.text}`.toLowerCase();
    let matchedTerms = 0;
    for (const term of queryTerms) {
      if (haystack.includes(term)) matchedTerms += 1;
    }
    const lexicalScore = queryTerms.length > 0 ? matchedTerms / queryTerms.length : 0;
    const hybridScore = Number((denseSim * denseWeight + lexicalScore * lexicalWeight).toFixed(4));

    if (hybridScore >= minScore) {
      scored.push({
        chunkId: chunk.chunkId,
        docId: chunk.docId,
        docTitle: chunk.docTitle,
        category: chunk.category,
        chunkIndex: chunk.chunkIndex,
        text: chunk.text,
        similarityScore: Math.min(0.99, Math.max(0, hybridScore))
      });
    }
  }

  scored.sort((a, b) => b.similarityScore - a.similarityScore);
  return scored.slice(0, topK);
}
