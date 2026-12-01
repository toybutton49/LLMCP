import { useState, useEffect, useCallback, useRef } from 'react';
import {
  WorkspaceSession, WorkspaceMessage, DEFAULT_BRANDING,
  INITIAL_SESSIONS, INITIAL_MESSAGES_BY_SESSION, INITIAL_MEMORIES
} from '../data/seedData';

import { WorkspaceBranding, MemoryEmbeddingConfig, MemoryFactInput, WorkbenchAccentId, UiDensityId, LocalProviderId } from '../utils/workspaceTypes';
import { mutateMemoryItem } from '../utils/promptAndMutations';
import { deduplicateModelIds, isNomicEmbeddingModel } from '../utils/modelIdResolver';
import { sanitizeLoopbackEndpoint } from '../utils/endpointSecurity';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS, RUNTIME_DEFAULTS, TTS_DEFAULTS } from '../data/runtimeDefaults';
import { WorkspaceTab } from '../components/layout/Sidebar';
import { ProviderOption } from '../components/ChatView';
import { orchestrator } from '../orchestrators';
import { useStatusNotices } from './useStatusNotices';
import { exportEncryptedWorkspace, restoreEncryptedWorkspace } from './restoreEncryptedWorkspace';
import {
  DEFAULT_MEMORY_EMBEDDING_CONFIG, DEFAULT_PROVIDERS,
  normalizeLoadedSessions, normalizeLoadedBranding,
  reconcileProviderModelSelection
} from './workspaceStateDefaults';
import {
  applyFreshWorkspaceSnapshot,
  applyHydratedEngineSettings,
  applyHydratedUiAndCollections
} from './workspaceHydration';
import { saveWorkspaceSettings, setKnownWorkspaceRevision, withBaseRevision, workspaceWriteQueue } from '../utils/workspaceRevision';

export { DEFAULT_MEMORY_EMBEDDING_CONFIG, DEFAULT_PROVIDERS };

const WORKSPACE_TABS: readonly string[] = ['chat', 'memory', 'analytics', 'gateway'];

/**
 * Workspace state is owned by the server (.local-data). The browser keeps nothing between
 * page loads: every load hydrates from GET /api/local-db, and edits are synced back with the
 * revision this page last saw so a stale tab can never overwrite newer data.
 */
export function useWorkspaceState() {
  const [darkMode, setDarkMode] = useState<boolean>(true);
  const [accentTheme, setAccentTheme] = useState<WorkbenchAccentId>('copper');
  const [uiDensity, setUiDensity] = useState<UiDensityId>('comfortable');
  const [branding, setBranding] = useState<WorkspaceBranding>(() => normalizeLoadedBranding(DEFAULT_BRANDING));
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('chat');
  const [searchQuery, setSearchQuery] = useState('');
  const { statusNotices, setStatusNotice, dismissStatusNotice, clearStatusNoticeMessage } = useStatusNotices();

  const [providers, setProviders] = useState<ProviderOption[]>(DEFAULT_PROVIDERS);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [activeProviderId, setActiveProviderId] = useState<LocalProviderId>('llamacpp');
  const [activeModelId, setActiveModelId] = useState<string>('');
  const [llamaCppBaseUrl, setLlamaCppBaseUrl] = useState<string>(RUNTIME_DEFAULTS.llamaCppBaseUrl);
  const [defaultTemperature, setDefaultTemperature] = useState<number>(GENERATION_DEFAULTS.temperature);
  const [topP, setTopP] = useState<number>(GENERATION_DEFAULTS.topP);
  const [maxTokens, setMaxTokens] = useState<number>(GENERATION_DEFAULTS.maxTokens);
  const [repeatPenalty, setRepeatPenalty] = useState<number>(GENERATION_DEFAULTS.repeatPenalty);
  const [thinkingEnabled, setThinkingEnabled] = useState<boolean>(GENERATION_DEFAULTS.thinkingEnabled);
  const [reasoningEffort, setReasoningEffort] = useState<'low' | 'medium' | 'high'>(GENERATION_DEFAULTS.reasoningEffort);
  const [thinkingBudget, setThinkingBudget] = useState<number>(GENERATION_DEFAULTS.thinkingBudget);
  const [modelTtlSeconds, setModelTtlSeconds] = useState<number>(GENERATION_DEFAULTS.modelTtlSeconds);
  const [ttsModelId, setTtsModelId] = useState<string>('');
  const [ttsVoice, setTtsVoice] = useState<string>(TTS_DEFAULTS.voice);
  const [ttsSpeed, setTtsSpeed] = useState<number>(TTS_DEFAULTS.speed);
  const [maxContextTokens, setMaxContextTokens] = useState<number>(HARDWARE_DEFAULTS.contextSize);
  const [memoryEmbeddingConfig, setMemoryEmbeddingConfig] = useState<MemoryEmbeddingConfig>(DEFAULT_MEMORY_EMBEDDING_CONFIG);
  const [messagesBySession, setMessagesBySession] = useState<Record<string, WorkspaceMessage[]>>(
    INITIAL_MESSAGES_BY_SESSION
  );
  const [sessions, setSessions] = useState<WorkspaceSession[]>(INITIAL_SESSIONS);
  const [activeSessionId, setActiveSessionId] = useState<string>(INITIAL_SESSIONS[0].id);
  const [memories, setMemories] = useState<MemoryFactInput[]>(INITIAL_MEMORIES);

  const [isHydrated, setIsHydrated] = useState(false);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [vaultLocked, setVaultLocked] = useState(false);
  const [hasMasterPassphrase, setHasMasterPassphrase] = useState(false);
  const [syncBlocked, setSyncBlocked] = useState(false);
  const syncQueueRef = workspaceWriteQueue;
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSyncRef = useRef<(object & { engineSettings?: Record<string, unknown>; sessions?: WorkspaceSession[] }) | null>(null);
  const restoringRef = useRef(false);
  const unsavedRef = useRef(0);
  const mountedRef = useRef(true);
  const syncBlockedRef = useRef(false);
  const vaultLockedRef = useRef(false);
  const providersReqIdRef = useRef(0);
  const providersAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      providersAbortRef.current?.abort();
      providersAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    root.setAttribute('data-accent', accentTheme);
    root.setAttribute('data-density', uiDensity);
  }, [darkMode, accentTheme, uiDensity]);

  useEffect(() => {
    if (typeof document !== 'undefined' && branding.appName) {
      document.title = `${branding.appName} - Large Language Model Control Portal`;
    }
  }, [branding.appName]);

  useEffect(() => {
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (syncTimerRef.current || unsavedRef.current > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, []);

  const handleVaultStateChanged = useCallback((locked: boolean, hasPassphrase = true) => {
    vaultLockedRef.current = locked;
    setHasMasterPassphrase(hasPassphrase);
    setVaultLocked(locked);
    if (locked) {
      providersReqIdRef.current += 1;
      providersAbortRef.current?.abort();
      providersAbortRef.current = null;
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      setIsHydrated(false);
      setHydrationError(null);
      setSessions(INITIAL_SESSIONS);
      setMessagesBySession(INITIAL_MESSAGES_BY_SESSION);
      setMemories(INITIAL_MEMORIES);
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    const reqId = ++providersReqIdRef.current;
    providersAbortRef.current?.abort();
    const controller = new AbortController();
    providersAbortRef.current = controller;
    try {
      const response = await fetch('/api/providers', { cache: 'no-store', signal: controller.signal });
      if (!mountedRef.current || reqId !== providersReqIdRef.current || controller.signal.aborted) return;
      if (response.status === 423) {
        handleVaultStateChanged(true, true);
        return;
      }
      if (!response.ok) throw new Error(`Provider request failed (${response.status}).`);
      const data = await response.json() as {
        providers?: ProviderOption[];
        activeModelId?: string;
        embeddingModels?: string[];
        octoHeartModel?: string;
      };
      if (!mountedRef.current || reqId !== providersReqIdRef.current || controller.signal.aborted) return;
      if (!Array.isArray(data.providers)) throw new Error('Provider response did not include a model list.');
      const normalizedProviders: ProviderOption[] = data.providers.map((provider) => {
        const ids = deduplicateModelIds((provider.models || []).map((model) => model.id));
        return {
          ...provider,
          models: ids.map((id) => ({
            id, name: id, contextWindow: 'Installed Local Model', recommendedFor: provider.name
          }))
        };
      });
      setProviders(normalizedProviders);
      setProvidersLoaded(true);
      const provider = normalizedProviders.find((item) => item.id === 'llamacpp') || normalizedProviders[0];
      const availableIds = (provider?.models || []).map((model) => model.id);
      if (availableIds.length > 0) {
        const serverModel = typeof data.activeModelId === 'string' ? data.activeModelId : '';
        setActiveModelId((current) =>
          reconcileProviderModelSelection([], current || serverModel, availableIds).activeModelId
        );
        setSessions((sessions) => reconcileProviderModelSelection(sessions, serverModel, availableIds).sessions);
      }
      const nomicModels = (Array.isArray(data.embeddingModels) ? data.embeddingModels : [])
        .filter((id) => isNomicEmbeddingModel(id));
      const uniqueEmbedding = nomicModels.length === 1
        ? nomicModels[0]
        : (!Array.isArray(data.embeddingModels) && data.octoHeartModel ? data.octoHeartModel : null);
      if (uniqueEmbedding) {
        setMemoryEmbeddingConfig((prev) => prev.embeddingModel
          ? prev
          : { ...prev, embeddingModel: uniqueEmbedding });
      }
    } catch (error) {
      if (!mountedRef.current || reqId !== providersReqIdRef.current || controller.signal.aborted) return;
      setStatusNotice(
        `Available models could not be refreshed: ${error instanceof Error ? error.message : 'Unknown error.'}`,
        'error'
      );
    }
  }, [handleVaultStateChanged, setStatusNotice]);

  const hydrateWorkspace = useCallback(async (signal?: AbortSignal) => {
    const authResponse = await fetch('/api/local-auth/status', { cache: 'no-store', signal });
    if (authResponse.ok) {
      const authData = await authResponse.json() as { vaultLocked?: boolean; hasMasterPassphrase?: boolean };
      if (signal?.aborted) return;
      setHasMasterPassphrase(Boolean(authData.hasMasterPassphrase));
      if (authData.vaultLocked) {
        handleVaultStateChanged(true, Boolean(authData.hasMasterPassphrase));
        return;
      }
    }
    const response = await fetch('/api/local-db', { cache: 'no-store', signal });
    if (response.status === 423) {
      const lockedBody = await response.json().catch(() => ({})) as { hasMasterPassphrase?: boolean };
      if (!signal?.aborted) handleVaultStateChanged(true, lockedBody.hasMasterPassphrase ?? true);
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (signal?.aborted) return;
    if (!data || !Array.isArray(data.sessions) || !data.messagesBySession || typeof data.messagesBySession !== 'object') {
      throw new Error('Invalid server workspace response');
    }
    vaultLockedRef.current = Boolean(data.vaultLocked);
    setHasMasterPassphrase(Boolean(data.hasMasterPassphrase));
    setVaultLocked(Boolean(data.vaultLocked));
    const normalizedSessions = normalizeLoadedSessions(data.sessions, data.messagesBySession);
    setKnownWorkspaceRevision(data.revision);
    setSessions(normalizedSessions);
    setMessagesBySession(data.messagesBySession);
    applyHydratedUiAndCollections(data, normalizedSessions, WORKSPACE_TABS, {
      setActiveSessionId,
      setDarkMode,
      setSidebarCollapsed,
      setActiveTab,
      setMemories,
      setMemoryEmbeddingConfig,
      setBranding
    });
    applyHydratedEngineSettings(data.engineSettings, {
      setBranding,
      setMemoryEmbeddingConfig,
      setActiveModelId,
      setLlamaCppBaseUrl,
      setDefaultTemperature,
      setTopP,
      setMaxTokens,
      setRepeatPenalty,
      setThinkingEnabled,
      setReasoningEffort,
      setThinkingBudget,
      setModelTtlSeconds,
      setTtsModelId,
      setTtsVoice,
      setTtsSpeed,
      setMaxContextTokens,
      setAccentTheme,
      setUiDensity
    });
    setIsHydrated(true);
    setHydrationError(null);
    void refreshProviders();
  }, [handleVaultStateChanged, refreshProviders]);

  const unlockVault = useCallback(async (passphrase: string) => {
    const response = await fetch('/api/local-auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: passphrase.trim(), action: 'unlock' })
    });
    const data = await response.json().catch(() => ({})) as { error?: string; vaultLocked?: boolean };
    if (!response.ok) throw new Error(data.error || 'Invalid local vault passphrase.');
    vaultLockedRef.current = Boolean(data.vaultLocked);
    setVaultLocked(Boolean(data.vaultLocked));
    setHasMasterPassphrase(true);
    await hydrateWorkspace();
  }, [hydrateWorkspace]);

  // Hydrate exclusively from the server; there is no browser-side fallback copy.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    hydrateWorkspace(controller.signal)
      .catch((error: unknown) => {
        if (cancelled) return;
        setHydrationError(`Workspace could not be loaded from the server: ${error instanceof Error ? error.message : String(error)}. Reload to try again.`);
      })
      .finally(() => clearTimeout(timeout));
    return () => { cancelled = true; clearTimeout(timeout); controller.abort(); };
  }, [hydrateWorkspace]);

  // Auto-discover chat models in ./models whenever switching to Chat/Settings or refocusing the window
  useEffect(() => {
    if (!isHydrated || vaultLocked) return;
    if (activeTab === 'chat' || activeTab === 'gateway') void refreshProviders();
    const onFocus = () => void refreshProviders();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isHydrated, vaultLocked, activeTab, refreshProviders]);

  useEffect(() => {
    if (!isHydrated || vaultLocked) return;
    const engineSettings = {
      activeProviderId: 'llamacpp' as const,
      activeModelId,
      llamaCppBaseUrl,
      defaultTemperature,
      topP,
      maxTokens,
      repeatPenalty,
      thinkingEnabled,
      reasoningEffort,
      thinkingBudget,
      modelTtlSeconds,
      ttsModelId,
      ttsVoice,
      ttsSpeed,
      accentTheme,
      uiDensity
    };
    const payload = {
      branding,
      engineSettings,
      memoryEmbeddingConfig,
      uiState: { darkMode, sidebarCollapsed, activeTab, activeSessionId },
      sessions,
      messagesBySession,
      memories
    };
    latestSyncRef.current = payload;
    if (syncBlockedRef.current || restoringRef.current) return;
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      unsavedRef.current++;
      syncQueueRef.current = syncQueueRef.current.then(async () => {
        if (restoringRef.current || syncBlockedRef.current || vaultLockedRef.current) return;
        const response = await fetch('/api/local-db/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withBaseRevision(latestSyncRef.current || payload))
        });
        const result = await response.json().catch(() => ({})) as { revision?: number; error?: string };
        if (response.status === 423) {
          handleVaultStateChanged(true, true);
          return;
        }
        if (response.status === 409) {
          syncBlockedRef.current = true;
          setSyncBlocked(true);
          setStatusNotice(
            'This workspace was changed elsewhere (another tab or an import). Saving is paused to protect newer data. Reload the page to continue.',
            'error'
          );
          return;
        }
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        setKnownWorkspaceRevision(result.revision);
      }).catch((error: unknown) => {
        if (!mountedRef.current) return;
        setStatusNotice(`Workspace changes could not be saved to the server: ${error instanceof Error ? error.message : String(error)}. Keep this page open and retry.`, 'error');
      }).finally(() => { unsavedRef.current--; });
    }, 250);
    return () => { if (syncTimerRef.current) clearTimeout(syncTimerRef.current); syncTimerRef.current = null; };
  }, [
    branding, sessions, messagesBySession, memories, memoryEmbeddingConfig,
    activeProviderId, activeModelId, llamaCppBaseUrl, defaultTemperature, topP, maxTokens,
    repeatPenalty, thinkingEnabled, reasoningEffort, thinkingBudget, modelTtlSeconds,
    ttsModelId, ttsVoice, ttsSpeed,
    accentTheme, uiDensity, activeSessionId,
    activeTab, sidebarCollapsed, darkMode, isHydrated, vaultLocked, syncBlocked, handleVaultStateChanged, setStatusNotice
  ]);

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) || sessions[0] || INITIAL_SESSIONS[0];
  const activeMessages = messagesBySession[activeSession.id] || [];

  const handleSelectGlobalProviderAndModel = useCallback(
    (_nextProviderId: LocalProviderId, nextModelId: string, nextTemp?: number) => {
      const patch = {
        activeProviderId: 'llamacpp',
        activeModelId: nextModelId,
        ...(typeof nextTemp === 'number' ? { defaultTemperature: nextTemp } : {})
      };
      void saveWorkspaceSettings(patch, () => {
        if (latestSyncRef.current) latestSyncRef.current = {
          ...latestSyncRef.current, engineSettings: { ...latestSyncRef.current.engineSettings, ...patch }
        };
        setActiveProviderId('llamacpp');
        setActiveModelId(nextModelId);
        if (typeof nextTemp === 'number') setDefaultTemperature(nextTemp);
      }).catch((error: unknown) => {
        setStatusNotice(
          `Model settings could not be saved: ${error instanceof Error ? error.message : 'Unknown error.'}`,
          'error'
        );
      });
    },
    [setStatusNotice]
  );

  const handleApplyGlobalWorkflowSettings = useCallback((next: {
    llamaCppBaseUrl?: string;
    activeModelId: string;
    defaultTemperature: number;
    thinkingEnabled: boolean;
    reasoningEffort: 'low' | 'medium' | 'high';
    thinkingBudget?: number;
    modelTtlSeconds?: number;
    contextSize?: number;
    topP: number;
    maxTokens: number;
    repeatPenalty: number;
  }) => {
    const nextSessions = (prev: WorkspaceSession[]) => prev.map((s) => ({
      ...s, modelId: '', temperature: next.defaultTemperature,
      thinkingEnabled: next.thinkingEnabled, reasoningEffort: next.reasoningEffort
    }));
    if (latestSyncRef.current) latestSyncRef.current = {
      ...latestSyncRef.current,
      engineSettings: { ...latestSyncRef.current.engineSettings, ...next },
      sessions: nextSessions(latestSyncRef.current.sessions || [])
    };
    if (typeof next.llamaCppBaseUrl === 'string' && next.llamaCppBaseUrl.trim()) {
      const safeUrl = sanitizeLoopbackEndpoint(next.llamaCppBaseUrl, RUNTIME_DEFAULTS.llamaCppBaseUrl);
      setLlamaCppBaseUrl(safeUrl);
      orchestrator.inferenceOrchestrator.setEndpoints(safeUrl);
    }
    setActiveModelId(next.activeModelId);
    setDefaultTemperature(next.defaultTemperature);
    setTopP(next.topP);
    setMaxTokens(next.maxTokens);
    setRepeatPenalty(next.repeatPenalty);
    setThinkingEnabled(next.thinkingEnabled);
    setReasoningEffort(next.reasoningEffort);
    if (typeof next.thinkingBudget === 'number') setThinkingBudget(next.thinkingBudget);
    if (typeof next.modelTtlSeconds === 'number') setModelTtlSeconds(next.modelTtlSeconds);
    if (typeof next.contextSize === 'number' && Number.isFinite(next.contextSize)) setMaxContextTokens(next.contextSize);
    setSessions(nextSessions);
  }, []);

  const handleNewSession = useCallback(() => {
    const reusable = sessions.find((s) => (messagesBySession[s.id] || []).length === 0);
    if (reusable) {
      setActiveSessionId(reusable.id);
      setStatusNotice('Switched to your existing empty chat.', 'info');
      return;
    }
    const newSession = orchestrator.chatOrchestrator.createNewSession({
      existingCount: sessions.length,
      modelId: '',
      temperature: defaultTemperature,
    });
    newSession.thinkingEnabled = thinkingEnabled;
    newSession.reasoningEffort = reasoningEffort;
    setSessions((prev) => [newSession, ...prev]);
    setMessagesBySession((prev) => ({ ...prev, [newSession.id]: [] }));
    setActiveSessionId(newSession.id);
    setStatusNotice('New chat created.', 'info');
  }, [sessions, messagesBySession, defaultTemperature, thinkingEnabled, reasoningEffort, setStatusNotice]);

  const handleUpdateSession = useCallback(
    (updates: Partial<WorkspaceSession>) => {
      setSessions((prev) => orchestrator.chatOrchestrator.updateSessionInList(prev, activeSession.id, updates));
    },
    [activeSession.id]
  );

  const handleRenameSession = useCallback((sessionId: string, title: string) => {
    const clean = title.trim();
    if (!clean) return;
    setSessions((prev) => orchestrator.chatOrchestrator.updateSessionInList(prev, sessionId, { title: clean }));
  }, []);

  const handleDeleteSession = useCallback(
    (sessionId: string) => {
      const result = orchestrator.chatOrchestrator.deleteSessionFromState(
        sessions,
        messagesBySession,
        sessionId,
        activeSessionId
      );
      const nextSessions = sessions.length <= 1
        ? result.sessions.map((s) => ({ ...s, temperature: defaultTemperature, thinkingEnabled, reasoningEffort }))
        : result.sessions;
      setSessions(nextSessions);
      setMessagesBySession(result.messagesBySession);
      setActiveSessionId(result.nextActiveSessionId);
      setStatusNotice('Chat deleted.', 'success');
    },
    [sessions, messagesBySession, activeSessionId, defaultTemperature, thinkingEnabled, reasoningEffort, setStatusNotice]
  );

  const handleFactoryResetWorkspace = useCallback(() => {
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    syncBlockedRef.current = false;
    setSyncBlocked(false);
    applyFreshWorkspaceSnapshot({
      setBranding,
      setMemoryEmbeddingConfig,
      setActiveModelId,
      setLlamaCppBaseUrl,
      setDefaultTemperature,
      setTopP,
      setMaxTokens,
      setRepeatPenalty,
      setThinkingEnabled,
      setReasoningEffort,
      setThinkingBudget,
      setModelTtlSeconds,
      setTtsModelId,
      setTtsVoice,
      setTtsSpeed,
      setMaxContextTokens,
      setAccentTheme,
      setUiDensity,
      setSessions,
      setActiveSessionId,
      setMessagesBySession,
      setMemories
    });
    syncQueueRef.current = syncQueueRef.current.then(async () => {
      const response = await fetch('/api/local-db/reset', { method: 'POST' });
      const result = await response.json().catch(() => ({})) as { revision?: number };
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setKnownWorkspaceRevision(result.revision);
    }).then(() => {
      if (mountedRef.current) setStatusNotice('Server workspace reset.', 'success');
    }).catch((error: unknown) => {
      if (mountedRef.current) {
        setStatusNotice(`Server workspace reset failed: ${error instanceof Error ? error.message : String(error)}.`, 'error');
      }
    });
  }, [setStatusNotice]);
  const snapshotSync = { queue: syncQueueRef, timer: syncTimerRef, latest: latestSyncRef,
    restoring: restoringRef, available: isHydrated && !syncBlocked };
  return {
    isHydrated, hydrationError, vaultLocked, hasMasterPassphrase, unlockVault, handleVaultStateChanged,
    providersLoaded, darkMode, setDarkMode, accentTheme, setAccentTheme, uiDensity, setUiDensity,
    branding, setBranding, sidebarCollapsed, setSidebarCollapsed, activeTab, setActiveTab,
    searchQuery, setSearchQuery, statusNotices, setStatusNotice, dismissStatusNotice, clearStatusNoticeMessage, providers, activeProviderId,
    activeModelId, setActiveModelId, llamaCppBaseUrl, setLlamaCppBaseUrl, defaultTemperature, setDefaultTemperature,
    topP, setTopP, maxTokens, setMaxTokens, repeatPenalty, setRepeatPenalty,
    thinkingEnabled, setThinkingEnabled, reasoningEffort, setReasoningEffort, thinkingBudget, setThinkingBudget,
    modelTtlSeconds, setModelTtlSeconds, ttsModelId, setTtsModelId, ttsVoice, setTtsVoice, ttsSpeed, setTtsSpeed,
    maxContextTokens, setMaxContextTokens, handleApplyGlobalWorkflowSettings,
    memoryEmbeddingConfig, setMemoryEmbeddingConfig, sessions, setSessions, activeSessionId, setActiveSessionId,
    activeSession, messagesBySession, setMessagesBySession, activeMessages,
    memories, setMemories,
    refreshProviders, handleSelectGlobalProviderAndModel, handleNewSession,
    handleUpdateSession, handleRenameSession, handleDeleteSession, handleFactoryResetWorkspace,
    restoreEncryptedWorkspace: (envelope: unknown, passphrase: string) => restoreEncryptedWorkspace(envelope, passphrase, snapshotSync,
      { setBranding, setMemoryEmbeddingConfig, setSessions, setActiveSessionId, setMessagesBySession, setMemories,
        setActiveModelId, setLlamaCppBaseUrl, setDefaultTemperature, setTopP, setMaxTokens, setRepeatPenalty,
        setThinkingEnabled, setReasoningEffort, setThinkingBudget, setModelTtlSeconds,
        setTtsModelId, setTtsVoice, setTtsSpeed, setMaxContextTokens, setAccentTheme, setUiDensity }),
    exportEncryptedWorkspace: (passphrase: string) => exportEncryptedWorkspace(passphrase, snapshotSync),
    mutateMemoryItem
  };
}
