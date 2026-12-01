// Shared workspace, memory, and tool domain types used by both the client and the server.

export type LocalProviderId = 'llamacpp';
export type WorkbenchAccentId = 'copper' | 'emerald' | 'crimson' | 'violet';
export type UiDensityId = 'comfortable' | 'compact';
export type ReasoningEffortLevel = 'low' | 'medium' | 'high';

export interface GlobalWorkflowSettings {
  llamaCppBaseUrl?: string;
  activeModelId: string;
  defaultTemperature: number;
  thinkingEnabled: boolean;
  reasoningEffort: ReasoningEffortLevel;
  thinkingBudget?: number;
  modelTtlSeconds?: number;
  contextSize?: number;
  topP: number;
  maxTokens: number;
  repeatPenalty: number;
}

export interface GlobalModelSettings extends GlobalWorkflowSettings {
  llamaCppBaseUrl: string;
}

export interface WorkspaceBranding {
  appName: string;
  appMonogram: string;
  appSubtitle: string;
}

/** Settings consumed by the always-on Nomic memory embedding pipeline. */
export interface MemoryEmbeddingConfig {
  embeddingModel: string;
  embeddingDimensions: number;
  embeddingBatchSize: number;
  normalizeEmbeddings: boolean;
  /** Weight of the embedding score versus keyword overlap when ranking memory records. */
  hybridDenseWeight: number;
  /** Minimum relevance score a memory record needs to be returned by memory_probe. */
  minScore: number;
}

export type MemoryCategory =
  | 'preference'
  | 'architecture'
  | 'project'
  | 'constraint'
  | 'system_directive'
  | 'user_prompt'
  | 'workflow';

export interface MemoryFactInput {
  id: string;
  cuid?: string;
  key: string;
  fact: string;
  category: MemoryCategory;
  promptType?: 'system' | 'user';
  isActive: boolean;
  importance?: number; // 1 to 5, default 3
  tags?: string[];
  cuidTags?: string[];
  source?: 'manual' | 'extracted' | 'tool' | 'import';
  sourceSessionId?: string;
  createdAt?: string;
  updatedAt?: string;
  lastAccessedAt?: string;
  accessCount?: number;
  confidence?: number;
  vector?: number[];
}

export interface MemorySearchResult {
  memory: MemoryFactInput;
  similarityScore: number;
  matchedTerms?: string[];
}

export interface MemoryCandidateExtraction {
  candidate: Omit<MemoryFactInput, 'id'>;
  confidence: number;
  triggerPhrase: string;
  isDuplicate?: boolean;
  existingMemoryId?: string;
  conflictWarning?: string;
}

export interface MemoryStatsReport {
  total: number;
  active: number;
  byCategory: Record<MemoryCategory, number>;
  totalTokens: number;
  activeTokens: number;
  avgImportance: number;
  topTags: Array<{ tag: string; count: number }>;
}

export interface PluginDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  parameterSummary: string;
  version?: string;
}

export interface ToolInvocationResult {
  pluginId: string;
  pluginName: string;
  inputSummary: string;
  /** Raw web search query, kept separate from the display summary. */
  query?: string;
  outputSummary: string;
  durationMs: number;
}
