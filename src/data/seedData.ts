import { MemoryFactInput, WorkspaceBranding, LocalProviderId, ToolInvocationResult } from '../utils/workspaceTypes';
import { GENERATION_DEFAULTS } from './runtimeDefaults';

export interface WorkspaceSession {
  id: string;
  ownerId?: string;
  title: string;
  providerId: LocalProviderId;
  modelId: string;
  temperature: number;
  webSearchEnabled?: boolean;
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  pinned?: boolean;
  enabledPluginIds: string[];
  createdAt?: string;
  updatedAt: string;
  messageCount: number;
}

export function stripLegacySessionFeatureFlags(session: WorkspaceSession): WorkspaceSession {
  const clean = { ...session } as WorkspaceSession & {
    ragEnabled?: unknown;
    vaultEnabled?: unknown;
    vaultScopeMode?: unknown;
    memoryEnabled?: unknown;
    systemPrompt?: unknown;
    systemPromptId?: unknown;
  };
  delete clean.ragEnabled;
  delete clean.vaultEnabled;
  delete clean.vaultScopeMode;
  delete clean.memoryEnabled;
  delete clean.systemPrompt;
  delete clean.systemPromptId;
  return clean;
}

export interface MemoryProbeRecord {
  query: string;
  scope: string;
  requestedScope?: string;
  searchedRecords: number;
  totalIndexedRecords: number;
  hits: number;
  /** Handles the model saw (M1, M2...) mapped back to the stored records' cUIDs. */
  references?: MemoryProbeReference[];
}

export interface MemoryProbeReference {
  handle: string;
  cuid: string;
  title: string;
}

export interface WorkspaceMessage {
  id: string;
  sessionId?: string;
  ownerId?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoningContent?: string;
  thinkingDurationMs?: number;
  reasoningTruncated?: boolean;
  providerId?: string;
  modelId?: string;
  citationsSummary?: string;
  timestamp?: string;
  createdAt?: string;
  providerBadge?: string;
  latencyMs?: number;
  generationMs?: number;
  tokenCount?: number;
  visibleTokenCount?: number;
  reasoningTokenCount?: number;
  tokenEstimate?: number;
  /** Set when the model stopped at the Maximum Response Tokens limit. */
  truncated?: boolean;
  /** Memory probes the model ran while writing this answer; such answers are indexed as recollections. */
  memoryProbeCount?: number;
  /** What each of those probes searched for and found, kept on the answer for transparency. */
  memoryProbes?: MemoryProbeRecord[];
  toolInvocations?: ToolInvocationResult[];
  images?: import('../utils/chatImages').ChatImageAttachment[];
}

export const DEFAULT_BRANDING: WorkspaceBranding = {
  appName: 'LLMCP',
  appMonogram: 'LLM',
  appSubtitle: 'Large Language Model Control Portal'
};

// Fresh install: zero pre-populated memories
export const INITIAL_MEMORIES: MemoryFactInput[] = [];

export const INITIAL_SESSIONS: WorkspaceSession[] = [
  {
    id: 'session_default_1',
    ownerId: 'local_operator',
    title: 'New Chat',
    providerId: 'llamacpp',
    modelId: '',
    temperature: 0.7,
    webSearchEnabled: GENERATION_DEFAULTS.webSearchEnabled,
    thinkingEnabled: true,
    reasoningEffort: 'medium',
    enabledPluginIds: [],
    createdAt: '2025-05-12T09:00:00.000Z',
    updatedAt: '2025-05-12T09:00:00.000Z',
    messageCount: 0
  }
];

export const INITIAL_MESSAGES_BY_SESSION: Record<string, WorkspaceMessage[]> = {
  session_default_1: []
};
