import { MemoryFactInput, WorkspaceBranding, LocalProviderId } from '../utils/workspaceTypes';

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

export interface WorkspaceMessage {
  id: string;
  sessionId?: string;
  ownerId?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoningContent?: string;
  thinkingDurationMs?: number;
  providerId?: string;
  modelId?: string;
  citationsSummary?: string;
  timestamp?: string;
  createdAt?: string;
  providerBadge?: string;
  latencyMs?: number;
  generationMs?: number;
  tokenCount?: number;
  tokenEstimate?: number;
  /** Set when the model stopped at the Maximum Response Tokens limit. */
  truncated?: boolean;
  toolInvocations?: Array<{
    pluginId: string;
    pluginName: string;
    inputSummary: string;
    outputSummary: string;
    durationMs: number;
  }>;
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
    webSearchEnabled: false,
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
