export type VectorRecordOriginRole =
  | 'persistent_rule'
  | 'user'
  | 'tool_verified'
  | 'assistant_synthesis'
  | 'memory_recall';

export type VectorRecordType = 'conversation_turn' | 'memory_directive';

export interface VectorDbRecord {
  cuid: string;
  sourceKey: string;
  recordType: VectorRecordType;
  originRole: VectorRecordOriginRole;
  sessionId?: string;
  sessionTitle?: string;
  role?: 'user' | 'assistant' | 'tool';
  title: string;
  text: string;
  embeddingVector?: number[];
  embeddingModel?: string;
  embeddingRevision?: string;
  embeddingHash?: string;
  embeddingNormalized?: boolean;
  importance?: number;
  /** False once the source chat or memory is deleted or deactivated; the record itself is never removed. */
  sourceActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VectorDbFileSchema {
  version: number;
  embeddingModel: string | null;
  dimensions: number;
  updatedAt: string;
  records: VectorDbRecord[];
}

export interface VectorProbeHit {
  cuid: string;
  sourceKey: string;
  recordType: VectorRecordType;
  originRole: VectorRecordOriginRole;
  title: string;
  text: string;
  role?: 'user' | 'assistant' | 'tool';
  sessionId?: string;
  sessionTitle?: string;
  cosineScore: number;
  hybridScore: number;
  createdAt: string;
}

export interface VectorProbeSummary {
  model: string;
  totalRecordsScanned: number;
  conversationHits: number;
  directiveHits: number;
  durationMs: number;
}

export interface VectorProbeOptions {
  query: string;
  topK?: number;
  minCosineScore?: number;
  hybridDenseWeight?: number;
  excludeSessionId?: string;
  includeArchivedSessionId?: string;
  activeSourceKeys?: string[];
  scope?: 'all' | 'memories' | 'conversations' | 'memory_context';
  maxTokens?: number;
  /** First short record handle (M1, M2...) to assign, so handles stay unique across probes in one turn. */
  handleStart?: number;
}

export interface VectorProbeReference {
  handle: string;
  cuid: string;
  title: string;
  recordType: VectorRecordType;
  cosineScore: number;
}

export interface VectorProbeResult {
  query: string;
  queryCuid: string;
  model: string;
  dimensions: number;
  totalIndexedRecords: number;
  /** Records inside the requested scope that were ranked by this probe. */
  searchedRecords: number;
  hits: VectorProbeHit[];
  formattedContext: string;
  /** Maps each handle shown to the model back to the stored record's cUID. */
  references: VectorProbeReference[];
  estimatedTokens: number;
  durationMs: number;
}

export interface EmbedWriteInput {
  cuid?: string;
  sourceKey?: string;
  recordType: VectorRecordType;
  originRole?: VectorRecordOriginRole;
  title: string;
  text: string;
  sessionId?: string;
  sessionTitle?: string;
  role?: 'user' | 'assistant' | 'tool';
  importance?: number;
  createdAt?: string;
}
