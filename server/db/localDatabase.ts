import fs from 'fs';
import path from 'path';
import {
  DEFAULT_BRANDING, INITIAL_MEMORIES, INITIAL_MESSAGES_BY_SESSION, INITIAL_SESSIONS,
  stripLegacySessionFeatureFlags, WorkspaceMessage, WorkspaceSession
} from '../../src/data/seedData';
import {
  LocalProviderId, MemoryEmbeddingConfig, MemoryFactInput, ReasoningEffortLevel, UiDensityId,
  WorkbenchAccentId, WorkspaceBranding
} from '../../src/utils/workspaceTypes';
import { deduplicateModelIds, resolveCanonicalModelId } from '../../src/utils/modelIdResolver';
import { sanitizeJsonObject, sanitizeLoopbackEndpoint, DEFAULT_LLAMA_CPP_BASE_URL } from '../../src/utils/endpointSecurity';
import { APP_ENV, WORKSPACE_ROOT } from '../config/env';
import { normalizeModelConfigs, type LlamaCppModelConfig } from './modelConfigs';
import { GENERATION_DEFAULTS, MEMORY_EMBEDDING_DEFAULTS, RUNTIME_DEFAULTS, TTS_DEFAULTS } from '../../src/data/runtimeDefaults';
import { clampTtsSpeed, isKnownKokoroVoice } from '../../src/utils/ttsText';
import { readMemoryEmbeddingConfigSource, stripLegacyWorkspaceFields } from '../../src/utils/legacyWorkspaceFields';
import { atomicWriteJsonFile, readSettingsDatabase, writeSettingsDatabase } from './settingsStore';

export { readMemoryEmbeddingConfigSource, stripLegacyWorkspaceFields };

export interface LocalEngineSettings {
  activeProviderId: LocalProviderId;
  activeModelId: string;
  llamaCppBaseUrl: string;
  defaultTemperature: number;
  topP: number;
  maxTokens: number;
  repeatPenalty: number;
  thinkingEnabled?: boolean;
  reasoningEffort?: ReasoningEffortLevel;
  thinkingBudget?: number;
  modelTtlSeconds?: number;
  modelConfigs?: Record<string, LlamaCppModelConfig>;
  customGgufModels: string[];
  preferredLocalPort: number;
  databaseFilePath?: string;
  ttsModelId?: string;
  ttsVoice?: string;
  ttsSpeed?: number;
  accentTheme: WorkbenchAccentId;
  uiDensity: UiDensityId;
  branding: WorkspaceBranding;
}

export * from './workspaceRevision';

export const WORKSPACE_TABS = ['chat', 'memory', 'analytics', 'gateway'] as const;

export interface UiState {
  darkMode: boolean;
  sidebarCollapsed: boolean;
  activeTab: (typeof WORKSPACE_TABS)[number];
  activeSessionId: string;
}

export interface LocalDatabaseSchema {
  schemaVersion: number;
  vaultMasterHash: string | null;
  vaultLocked: boolean;
  uiState: UiState;
  engineSettings: LocalEngineSettings;
  memoryEmbeddingConfig: MemoryEmbeddingConfig;
  sessions: WorkspaceSession[];
  messagesBySession: Record<string, WorkspaceMessage[]>;
  memories: MemoryFactInput[];
}


function isInsideDirectory(root: string, candidate: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidate);
  return normalizedCandidate.startsWith(normalizedRoot + path.sep);
}

function resolveNearestExistingRealPath(targetPath: string): string | null {
  let cursor = path.resolve(targetPath);
  while (true) {
    if (fs.existsSync(cursor)) {
      try {
        return fs.realpathSync(cursor);
      } catch {
        return null;
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return null;
    cursor = parent;
  }
}

export function validateWorkspaceDatabasePath(
  rawPath: unknown,
  targetWorkspaceRoot?: string
): { valid: boolean; relativePath?: string; resolvedPath?: string; error?: string } {
  if (typeof rawPath !== 'string') {
    return { valid: false, error: 'Database file path must be a string.' };
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
    return { valid: false, error: 'Database file path must be a relative POSIX path inside the workspace.' };
  }
  if (path.isAbsolute(trimmed) || trimmed.startsWith('/') || (trimmed.length >= 2 && trimmed[1] === ':')) {
    return { valid: false, error: 'Absolute database file paths are not allowed.' };
  }
  const segments = trimmed.split('/');
  if (segments.some((seg, idx) => seg === '..' || (seg === '' && idx > 0) || (seg === '.' && idx > 0))) {
    return { valid: false, error: 'Database file path must not contain parent directory traversal.' };
  }
  if (!trimmed.toLowerCase().endsWith('.json')) {
    return { valid: false, error: 'Database file path must end with .json.' };
  }
  if (['.json.settings.json', '.json.location.json'].some((suffix) => trimmed.toLowerCase().endsWith(suffix))) {
    return { valid: false, error: 'Database file path must not use a reserved settings or location filename.' };
  }

  const root = targetWorkspaceRoot ? path.resolve(targetWorkspaceRoot) : WORKSPACE_ROOT;
  const resolved = path.resolve(root, trimmed);
  if (!isInsideDirectory(root, resolved)) {
    return { valid: false, error: 'Database file path escapes workspace root.' };
  }

  let realRoot = root;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    realRoot = root;
  }
  const realNearest = resolveNearestExistingRealPath(resolved);
  if (realNearest && realNearest !== realRoot && !isInsideDirectory(realRoot, realNearest)) {
    return { valid: false, error: 'Database file path escapes workspace root via symlink.' };
  }

  const relativePath = path.relative(root, resolved).split(path.sep).join('/');
  return { valid: true, relativePath, resolvedPath: resolved };
}

function resolveSafeLocalDbPath(
  targetWorkspaceRoot?: string
): { dataDir: string; dbFile: string; relativePath: string } {
  const root = targetWorkspaceRoot ? path.resolve(targetWorkspaceRoot) : WORKSPACE_ROOT;
  const rawEnv = targetWorkspaceRoot
    ? RUNTIME_DEFAULTS.localDbPath
    : (process.env.LOCAL_DB_PATH?.trim() || APP_ENV.localDbPath);
  const configuredPath = path.isAbsolute(rawEnv) ? path.relative(root, rawEnv) : rawEnv;
  const envCheck = validateWorkspaceDatabasePath(configuredPath.replaceAll('\\', '/'), root);
  if (!envCheck.valid) {
    throw new Error(`Invalid LOCAL_DB_PATH: ${envCheck.error}`);
  }
  if (envCheck.valid && envCheck.resolvedPath && envCheck.relativePath) {
    const candidate = envCheck.resolvedPath;
    const locationFile = `${candidate}.location.json`;
    if (!targetWorkspaceRoot && fs.existsSync(locationFile)) {
      const location: unknown = JSON.parse(fs.readFileSync(locationFile, 'utf-8'));
      const selected = location && typeof location === 'object' && 'databaseFilePath' in location
        ? location.databaseFilePath : undefined;
      const selectedCheck = validateWorkspaceDatabasePath(selected, root);
      if (!selectedCheck.valid || !selectedCheck.resolvedPath || !selectedCheck.relativePath) {
        throw new Error(`Invalid database location file: ${locationFile}`);
      }
      const dbFile = selectedCheck.resolvedPath;
      if (!fs.existsSync(dbFile)) throw new Error(`Selected database does not exist: ${dbFile}`);
      return { dataDir: path.dirname(dbFile), dbFile, relativePath: selectedCheck.relativePath };
    }
    return {
      dataDir: path.dirname(candidate),
      dbFile: candidate,
      relativePath: envCheck.relativePath
    };
  }
  throw new Error('Configured database path could not be resolved.');
}

export function getLocalDbRelativePath(): string {
  return resolveSafeLocalDbPath().relativePath;
}

export function normalizeUiState(raw?: Partial<UiState> | null): UiState {
  const tab = WORKSPACE_TABS.find((candidate) => candidate === raw?.activeTab);
  return {
    darkMode: typeof raw?.darkMode === 'boolean' ? raw.darkMode : true,
    sidebarCollapsed: typeof raw?.sidebarCollapsed === 'boolean' ? raw.sidebarCollapsed : false,
    activeTab: tab || 'chat',
    activeSessionId: typeof raw?.activeSessionId === 'string' ? raw.activeSessionId.slice(0, 120) : ''
  };
}

const DEFAULT_DB: LocalDatabaseSchema = {
  schemaVersion: 9,
  vaultMasterHash: null,
  vaultLocked: false,
  uiState: normalizeUiState(null),
  engineSettings: {
    activeProviderId: 'llamacpp',
    activeModelId: '',
    llamaCppBaseUrl: sanitizeLoopbackEndpoint(APP_ENV.llamaCppBaseUrl, DEFAULT_LLAMA_CPP_BASE_URL),
    defaultTemperature: GENERATION_DEFAULTS.temperature,
    topP: GENERATION_DEFAULTS.topP,
    maxTokens: GENERATION_DEFAULTS.maxTokens,
    repeatPenalty: GENERATION_DEFAULTS.repeatPenalty,
    thinkingEnabled: APP_ENV.enableThinking,
    reasoningEffort: APP_ENV.reasoningEffort,
    thinkingBudget: GENERATION_DEFAULTS.thinkingBudget,
    modelTtlSeconds: APP_ENV.modelTtlSeconds,
    modelConfigs: {},
    customGgufModels: [],
    preferredLocalPort: APP_ENV.port,
    databaseFilePath: APP_ENV.localDbPath,
    ttsModelId: TTS_DEFAULTS.modelId,
    ttsVoice: APP_ENV.ttsVoice,
    ttsSpeed: APP_ENV.ttsSpeed,
    accentTheme: 'copper',
    uiDensity: 'comfortable',
    branding: DEFAULT_BRANDING
  },
  memoryEmbeddingConfig: {
    embeddingModel: MEMORY_EMBEDDING_DEFAULTS.embeddingModel,
    embeddingDimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions,
    embeddingBatchSize: MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize,
    normalizeEmbeddings: MEMORY_EMBEDDING_DEFAULTS.normalizeEmbeddings,
    hybridDenseWeight: MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight,
    minScore: MEMORY_EMBEDDING_DEFAULTS.minScore
  },
  sessions: INITIAL_SESSIONS,
  messagesBySession: INITIAL_MESSAGES_BY_SESSION,
  memories: INITIAL_MEMORIES
};

export function normalizeProviderId(_raw?: string): LocalProviderId {
  // Built-in llama.cpp is the sole AI inference engine
  return 'llamacpp';
}

export function normalizeAccentTheme(raw?: string): WorkbenchAccentId {
  if (raw === 'emerald' || raw === 'crimson' || raw === 'violet') return raw;
  return 'copper';
}

export function normalizeUiDensity(raw?: string): UiDensityId {
  if (raw === 'compact') return 'compact';
  return 'comfortable';
}

export function normalizeReasoningEffort(raw: unknown, fallback: ReasoningEffortLevel = APP_ENV.reasoningEffort): ReasoningEffortLevel {
  return typeof raw === 'string' && ['off', 'low', 'medium', 'high'].includes(raw)
    ? raw as ReasoningEffortLevel
    : fallback;
}

export function normalizeMemoryEmbeddingConfig(
  raw?: Partial<MemoryEmbeddingConfig> | null,
  fallback?: MemoryEmbeddingConfig
): MemoryEmbeddingConfig {
  const base = fallback || DEFAULT_DB.memoryEmbeddingConfig;
  const defaults = MEMORY_EMBEDDING_DEFAULTS;
  return {
    embeddingModel: typeof raw?.embeddingModel === 'string'
      ? raw.embeddingModel.trim().slice(0, 120)
      : base.embeddingModel,
    embeddingDimensions: typeof raw?.embeddingDimensions === 'number' && Number.isFinite(raw.embeddingDimensions)
      ? Math.max(defaults.minEmbeddingDimensions, Math.min(defaults.maxEmbeddingDimensions, Math.round(raw.embeddingDimensions)))
      : base.embeddingDimensions,
    embeddingBatchSize: typeof raw?.embeddingBatchSize === 'number' && Number.isFinite(raw.embeddingBatchSize)
      ? Math.max(defaults.minEmbeddingBatchSize, Math.min(defaults.maxEmbeddingBatchSize, Math.round(raw.embeddingBatchSize)))
      : base.embeddingBatchSize,
    normalizeEmbeddings: typeof raw?.normalizeEmbeddings === 'boolean'
      ? raw.normalizeEmbeddings
      : base.normalizeEmbeddings,
    hybridDenseWeight: typeof raw?.hybridDenseWeight === 'number' && Number.isFinite(raw.hybridDenseWeight)
      ? Math.max(0, Math.min(1, Number(raw.hybridDenseWeight.toFixed(2))))
      : base.hybridDenseWeight,
    // 0.08 was the pre-Nomic default that passed nearly every record; upgrade stored copies of it.
    minScore: typeof raw?.minScore === 'number' && Number.isFinite(raw.minScore) && raw.minScore !== defaults.legacyPreNomicMinScore
      ? Math.max(defaults.minAllowedScore, Math.min(defaults.maxAllowedScore, raw.minScore))
      : base.minScore
  };
}

export function migrateMemoryEmbeddingConfig(raw: Record<string, unknown>): MemoryEmbeddingConfig {
  const candidate = readMemoryEmbeddingConfigSource(raw);
  return normalizeMemoryEmbeddingConfig(
    candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      ? candidate as Partial<MemoryEmbeddingConfig>
      : null
  );
}

export function normalizeBranding(raw?: Partial<WorkspaceBranding>): WorkspaceBranding {
  const rawAppName = typeof raw?.appName === 'string' ? raw.appName.trim() : '';
  const lowerApp = rawAppName.toLowerCase();
  const cleanAppName =
    rawAppName && !lowerApp.includes('vektor') && !lowerApp.includes('ironclad')
      ? rawAppName.slice(0, 60)
      : DEFAULT_BRANDING.appName;

  return {
    appName: cleanAppName,
    appMonogram:
      typeof raw?.appMonogram === 'string' && raw.appMonogram.trim()
        ? raw.appMonogram.trim().slice(0, 4).toUpperCase()
        : DEFAULT_BRANDING.appMonogram,
    appSubtitle:
      typeof raw?.appSubtitle === 'string' && raw.appSubtitle.trim()
        ? raw.appSubtitle.trim().slice(0, 90)
        : DEFAULT_BRANDING.appSubtitle
  };
}

function atomicWriteDbFile(dbFile: string, dataDir: string, payload: LocalDatabaseSchema): void {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  }
  const bakFile = dbFile.endsWith('.json')
    ? `${dbFile.slice(0, -5)}.bak.json`
    : `${dbFile}.bak.json`;

  if (fs.existsSync(dbFile)) {
    fs.copyFileSync(dbFile, bakFile);
  }
  atomicWriteJsonFile(dbFile, { ...payload, schemaVersion: 9 });
}

export function ensureLocalDb(): LocalDatabaseSchema {
  try {
    const { dataDir, dbFile } = resolveSafeLocalDbPath();
    const settings = readSettingsDatabase(dbFile);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    }
    const isNewWorkspace = !fs.existsSync(dbFile);
    const raw = isNewWorkspace ? JSON.stringify(createDefaultDb()) : fs.readFileSync(dbFile, 'utf-8');
    const parsed = sanitizeJsonObject(
      JSON.parse(raw) as Partial<LocalDatabaseSchema> & Record<string, unknown>
    );

    if (parsed.schemaVersion !== 9) {
      throw new Error(`Unsupported local database schema: ${String(parsed.schemaVersion)}`);
    }
    // The workspace snapshot stays export/backward compatible; the sidecar is authoritative.
    // Session navigation, messages, memories and vault state always belong to the workspace.
    if (settings) {
      parsed.engineSettings = settings.engineSettings;
      parsed.memoryEmbeddingConfig = settings.memoryEmbeddingConfig;
      parsed.uiState = { ...normalizeUiState(parsed.uiState), ...settings.uiPreferences };
    }

    const rawEngine: Partial<LocalEngineSettings> =
      parsed.engineSettings || {};
    const llamaCppBaseUrl = sanitizeLoopbackEndpoint(
      typeof rawEngine.llamaCppBaseUrl === 'string' && rawEngine.llamaCppBaseUrl.trim()
        ? rawEngine.llamaCppBaseUrl
        : APP_ENV.llamaCppBaseUrl,
      APP_ENV.llamaCppBaseUrl
    );

    const customGgufModels = Array.isArray(rawEngine.customGgufModels)
      ? deduplicateModelIds(
          rawEngine.customGgufModels.filter((m) => typeof m === 'string' && m.trim())
        )
      : [];

    const activeModelId = resolveCanonicalModelId(
      typeof rawEngine.activeModelId === 'string' ? rawEngine.activeModelId.trim() : '',
      customGgufModels
    );

    const memoryEmbeddingConfig = migrateMemoryEmbeddingConfig(parsed as Record<string, unknown>);

    const loadedMessagesBySession = parsed.messagesBySession || DEFAULT_DB.messagesBySession;
    const sessions = (
      Array.isArray(parsed.sessions) && parsed.sessions.length > 0
        ? parsed.sessions
        : DEFAULT_DB.sessions
    ).map((s) => {
      const rawIds = Array.isArray(s.enabledPluginIds) ? s.enabledPluginIds.slice() : [];
      const canonicalSet = new Set<string>();
      for (const id of rawIds) {
        if (['web_search', 'web_fetch', 'web_context', 'web_tool', 'web_ops'].includes(id)) {
          // Web search is built-in to the engine runtime; excluded from optional plugin IDs
          continue;
        } else if (
          ['agent_file_ops', 'file_ops', 'knowledge_file_inspector', 'codex_vault_inspector',
            'agent_symbol_navigator', 'code_complexity_analyzer', 'vector_rag_search'].includes(id)
        ) {
          continue;
        } else if (['system_context', 'sys_context', 'system_time', 'precision_calculator', 'calculator'].includes(id)) {
          continue;
        } else if (['python_sandbox', 'json_schema_validator', 'text_summarizer', 'code_sandbox', 'sandbox_compute'].includes(id)) {
          continue;
        } else {
          canonicalSet.add(id);
        }
      }
      const sessionMsgs = loadedMessagesBySession[s.id];
      return {
        ...stripLegacySessionFeatureFlags(s),
        providerId: 'llamacpp' as LocalProviderId,
        messageCount: Array.isArray(sessionMsgs) ? sessionMsgs.length : (s.messageCount ?? 0),
        thinkingEnabled: typeof s.thinkingEnabled === 'boolean' ? s.thinkingEnabled : true,
        reasoningEffort: normalizeReasoningEffort(s.reasoningEffort, 'medium'),
        enabledPluginIds: Array.from(canonicalSet),
        webSearchEnabled: typeof s.webSearchEnabled === 'boolean' ? s.webSearchEnabled : false
      };
    });

    const loaded: LocalDatabaseSchema = {
      schemaVersion: 9,
      vaultMasterHash: typeof parsed.vaultMasterHash === 'string' ? parsed.vaultMasterHash : null,
      vaultLocked: Boolean(parsed.vaultLocked),
      uiState: normalizeUiState(parsed.uiState),
      engineSettings: {
        activeProviderId: 'llamacpp',
        activeModelId,
        llamaCppBaseUrl,
        defaultTemperature: typeof rawEngine.defaultTemperature === 'number' && Number.isFinite(rawEngine.defaultTemperature) && rawEngine.defaultTemperature >= GENERATION_DEFAULTS.minTemperature ? Math.max(GENERATION_DEFAULTS.minTemperature, Math.min(GENERATION_DEFAULTS.maxTemperature, rawEngine.defaultTemperature)) : GENERATION_DEFAULTS.temperature,
        topP: typeof rawEngine.topP === 'number' ? Math.max(GENERATION_DEFAULTS.minTopP, Math.min(GENERATION_DEFAULTS.maxTopP, rawEngine.topP)) : GENERATION_DEFAULTS.topP,
        maxTokens: typeof rawEngine.maxTokens === 'number' ? Math.max(GENERATION_DEFAULTS.minMaxTokens, Math.min(GENERATION_DEFAULTS.maxMaxTokens, Math.round(rawEngine.maxTokens))) : GENERATION_DEFAULTS.maxTokens,
        repeatPenalty: typeof rawEngine.repeatPenalty === 'number' ? Math.max(GENERATION_DEFAULTS.minRepeatPenalty, Math.min(GENERATION_DEFAULTS.maxRepeatPenalty, rawEngine.repeatPenalty)) : GENERATION_DEFAULTS.repeatPenalty,
        thinkingEnabled: typeof rawEngine.thinkingEnabled === 'boolean' ? rawEngine.thinkingEnabled : APP_ENV.enableThinking,
        reasoningEffort: normalizeReasoningEffort(rawEngine.reasoningEffort),
        thinkingBudget: typeof rawEngine.thinkingBudget === 'number' ? Math.max(GENERATION_DEFAULTS.minThinkingBudget, Math.min(GENERATION_DEFAULTS.maxThinkingBudget, Math.round(rawEngine.thinkingBudget))) : GENERATION_DEFAULTS.thinkingBudget,
        modelTtlSeconds:
          typeof rawEngine.modelTtlSeconds === 'number' && Number.isFinite(rawEngine.modelTtlSeconds) && rawEngine.modelTtlSeconds >= 0
            ? Math.min(GENERATION_DEFAULTS.maxModelTtlSeconds, Math.round(rawEngine.modelTtlSeconds))
            : APP_ENV.modelTtlSeconds,
        modelConfigs: normalizeModelConfigs(rawEngine.modelConfigs),
        customGgufModels,
        preferredLocalPort:
          typeof rawEngine.preferredLocalPort === 'number' &&
          rawEngine.preferredLocalPort >= RUNTIME_DEFAULTS.minPort &&
          rawEngine.preferredLocalPort <= RUNTIME_DEFAULTS.maxPort
            ? rawEngine.preferredLocalPort
            : APP_ENV.port,
        databaseFilePath: getLocalDbRelativePath(),
        ttsModelId:
          typeof rawEngine.ttsModelId === 'string' && rawEngine.ttsModelId.trim()
            ? rawEngine.ttsModelId.trim().slice(0, 120)
            : TTS_DEFAULTS.modelId,
        ttsVoice:
          typeof rawEngine.ttsVoice === 'string' && isKnownKokoroVoice(rawEngine.ttsVoice.trim())
            ? rawEngine.ttsVoice.trim()
            : APP_ENV.ttsVoice,
        ttsSpeed:
          typeof rawEngine.ttsSpeed === 'number' && Number.isFinite(rawEngine.ttsSpeed)
            ? clampTtsSpeed(rawEngine.ttsSpeed)
            : APP_ENV.ttsSpeed,
        accentTheme: normalizeAccentTheme(rawEngine.accentTheme),
        uiDensity: normalizeUiDensity(rawEngine.uiDensity),
        branding: normalizeBranding(rawEngine.branding)
      },
      memoryEmbeddingConfig,
      sessions,
      messagesBySession: parsed.messagesBySession || DEFAULT_DB.messagesBySession,
      memories: Array.isArray(parsed.memories) ? stripRetiredMemoryFields(parsed.memories) : DEFAULT_DB.memories
    };
    if (isNewWorkspace) atomicWriteDbFile(dbFile, dataDir, loaded);
    if (!settings) writeSettingsDatabase(dbFile, loaded);
    return loaded;
  } catch (error) {
    throw new Error('Failed to load local database; existing data was not reset', { cause: error });
  }
}

/** Drops fields of removed features (directive pinning) so stored memories match the current shape. */
export function stripRetiredMemoryFields(memories: MemoryFactInput[]): MemoryFactInput[] {
  return memories.map((memory) => {
    if (!memory || typeof memory !== 'object' || !('pinned' in memory)) return memory;
    const { pinned: _pinned, ...current } = memory as MemoryFactInput & { pinned?: unknown };
    return current;
  });
}

function createDefaultDb(): LocalDatabaseSchema {
  const next = structuredClone(DEFAULT_DB);
  next.engineSettings = {
    ...next.engineSettings,
    llamaCppBaseUrl: sanitizeLoopbackEndpoint(APP_ENV.llamaCppBaseUrl, DEFAULT_LLAMA_CPP_BASE_URL),
    preferredLocalPort: APP_ENV.port,
    thinkingEnabled: APP_ENV.enableThinking, reasoningEffort: APP_ENV.reasoningEffort,
    modelTtlSeconds: APP_ENV.modelTtlSeconds, databaseFilePath: getLocalDbRelativePath(),
    ttsModelId: TTS_DEFAULTS.modelId,
    ttsVoice: APP_ENV.ttsVoice,
    ttsSpeed: APP_ENV.ttsSpeed
  };
  return next;
}

export function resetLocalDbToFreshInstall(targetWorkspaceRoot?: string): LocalDatabaseSchema {
  const { dataDir, dbFile, relativePath } = resolveSafeLocalDbPath(targetWorkspaceRoot);
  const freshState = createDefaultDb();
  freshState.engineSettings.databaseFilePath = relativePath;
  const bakFile = dbFile.endsWith('.json') ? `${dbFile.slice(0, -5)}.bak.json` : `${dbFile}.bak.json`;
  for (const target of [bakFile, dbFile]) fs.rmSync(target, { force: true });
  atomicWriteDbFile(dbFile, dataDir, freshState);
  writeSettingsDatabase(dbFile, freshState);
  return freshState;
}

export function saveLocalDb(nextState: LocalDatabaseSchema): void {
  try {
    const current = resolveSafeLocalDbPath();
    const customDbRel = nextState.engineSettings?.databaseFilePath?.trim();
    let target = current.dbFile;
    let normalizedRel = current.relativePath;
    if (customDbRel) {
      const check = validateWorkspaceDatabasePath(customDbRel);
      if (!check.valid || !check.resolvedPath || !check.relativePath) {
        throw new Error(check.error || 'Database file path must be a JSON file inside the workspace.');
      }
      target = check.resolvedPath;
      normalizedRel = check.relativePath;
    }
    // Refuse to overwrite corrupt settings during ordinary saves, imports or path changes.
    readSettingsDatabase(current.dbFile);
    if (target !== current.dbFile) readSettingsDatabase(target);
    nextState.engineSettings.databaseFilePath = normalizedRel;
    nextState.engineSettings.modelConfigs = normalizeModelConfigs(nextState.engineSettings.modelConfigs);
    atomicWriteDbFile(target, path.dirname(target), nextState);
    writeSettingsDatabase(target, nextState);
    if (target !== current.dbFile) {
      const bootstrap = path.resolve(WORKSPACE_ROOT, process.env.LOCAL_DB_PATH?.trim() || APP_ENV.localDbPath);
      const locationFile = `${bootstrap}.location.json`;
      atomicWriteJsonFile(locationFile, { databaseFilePath: normalizedRel });
    }

  } catch (err) {
    throw new Error('Failed to persist local database to disk', { cause: err });
  }
}
