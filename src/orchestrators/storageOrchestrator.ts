import {
  WorkspaceSession,
  WorkspaceMessage,
  DEFAULT_BRANDING,
  INITIAL_SESSIONS,
  INITIAL_MESSAGES_BY_SESSION,
  INITIAL_MEMORIES
} from '../data/seedData';
import { WorkspaceBranding, MemoryEmbeddingConfig, MemoryFactInput, WorkbenchAccentId, UiDensityId } from '../utils/workspaceTypes';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS, MEMORY_EMBEDDING_DEFAULTS, RUNTIME_DEFAULTS, TTS_DEFAULTS } from '../data/runtimeDefaults';
import { validateWorkspaceSync } from '../utils/workspaceValidation';

export interface WorkspaceSnapshot {
  exportedAt: string;
  workbench: string;
  activeSessionId?: string;
  activeTab?: string;
  sidebarCollapsed?: boolean;
  darkMode?: boolean;
  branding: WorkspaceBranding;
  engineSettings: {
    activeProviderId: 'llamacpp';
    activeModelId: string;
    llamaCppBaseUrl?: string;
    defaultTemperature: number;
    topP?: number;
    maxTokens?: number;
    repeatPenalty?: number;
    thinkingEnabled?: boolean;
    reasoningEffort?: 'low' | 'medium' | 'high';
    thinkingBudget?: number;
    modelTtlSeconds?: number;
    ttsModelId?: string;
    ttsVoice?: string;
    ttsSpeed?: number;
    contextSize?: number;
    modelConfigs?: Record<string, { contextSize?: number }>;
    preferredLocalPort?: number;
    accentTheme: WorkbenchAccentId;
    uiDensity: UiDensityId;
  };
  memoryEmbeddingConfig: MemoryEmbeddingConfig;
  sessions: WorkspaceSession[];
  messagesBySession: Record<string, WorkspaceMessage[]>;
  memories: MemoryFactInput[];
}

/**
 * Storage Arm Orchestrator: the server (.local-data) is the single source of truth.
 * Nothing is persisted in the browser; this class only builds fresh-install snapshots
 * and serializes/parses JSON snapshot files.
 */
export class StorageOrchestrator {
  public readonly domain = 'storage_and_persistence';
  public readonly suctionCups = [
    'GET /api/local-db',
    'POST /api/local-db/sync',
    'POST /api/local-db/reset',
    'POST /api/local-db/encrypt-export',
    'POST /api/local-db/decrypt-import',
    'POST /api/local-auth/verify'
  ];

  public createFreshInstallSnapshot(): WorkspaceSnapshot {
    const now = new Date().toISOString();
    const cleanSession: WorkspaceSession = {
      ...INITIAL_SESSIONS[0],
      id: RUNTIME_DEFAULTS.defaultSessionId,
      title: 'New Chat',
      providerId: 'llamacpp',
      modelId: '',
      enabledPluginIds: [],
      messageCount: 0,
      createdAt: now,
      updatedAt: now
    };
    return {
      exportedAt: now,
      workbench: DEFAULT_BRANDING.appName,
      branding: { ...DEFAULT_BRANDING },
      engineSettings: {
        activeProviderId: 'llamacpp',
        activeModelId: '',
        llamaCppBaseUrl: RUNTIME_DEFAULTS.llamaCppBaseUrl,
        defaultTemperature: GENERATION_DEFAULTS.temperature,
        topP: GENERATION_DEFAULTS.topP,
        maxTokens: GENERATION_DEFAULTS.maxTokens,
        repeatPenalty: GENERATION_DEFAULTS.repeatPenalty,
        thinkingEnabled: GENERATION_DEFAULTS.thinkingEnabled,
        reasoningEffort: GENERATION_DEFAULTS.reasoningEffort,
        thinkingBudget: GENERATION_DEFAULTS.thinkingBudget,
        modelTtlSeconds: GENERATION_DEFAULTS.modelTtlSeconds,
        ttsModelId: '',
        ttsVoice: TTS_DEFAULTS.voice,
        ttsSpeed: TTS_DEFAULTS.speed,
        contextSize: HARDWARE_DEFAULTS.contextSize,
        preferredLocalPort: RUNTIME_DEFAULTS.uiPort,
        accentTheme: 'copper',
        uiDensity: 'comfortable'
      },
      memoryEmbeddingConfig: {
        embeddingModel: MEMORY_EMBEDDING_DEFAULTS.embeddingModel,
        embeddingDimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions,
        embeddingBatchSize: MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize,
        normalizeEmbeddings: MEMORY_EMBEDDING_DEFAULTS.normalizeEmbeddings,
        hybridDenseWeight: MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight,
        minScore: MEMORY_EMBEDDING_DEFAULTS.minScore
      },
      sessions: [cleanSession],
      messagesBySession: { [cleanSession.id]: [] },
      memories: [...INITIAL_MEMORIES]
    };
  }

  public serializeSnapshot(snapshot: Omit<WorkspaceSnapshot, 'exportedAt'>): string {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        ...snapshot
      },
      null,
      2
    );
  }

  public parseSnapshot(jsonText: string): Partial<WorkspaceSnapshot> | null {
    try {
      const parsed = JSON.parse(jsonText);
      if (validateWorkspaceSync(parsed)) return null;
      return parsed as Partial<WorkspaceSnapshot>;
    } catch {
      return null;
    }
  }
}
