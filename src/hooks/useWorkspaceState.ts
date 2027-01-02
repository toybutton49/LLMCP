import { useState, useEffect, useCallback, useRef } from 'react';
import {
  WorkspaceSession, WorkspaceMessage, DEFAULT_BRANDING,
  INITIAL_SESSIONS, INITIAL_MESSAGES_BY_SESSION, INITIAL_MEMORIES
} from '../data/seedData';

import {
  WorkspaceBranding, MemoryEmbeddingConfig, MemoryFactInput, LocalProviderId,
  type GlobalWorkflowSettings
} from '../utils/workspaceTypes';
import { mutateMemoryItem } from '../utils/promptAndMutations';
import { deduplicateModelIds, isNomicEmbeddingModel } from '../utils/modelIdResolver';
import { pickDefaultChatModelId, pickDefaultNomicModelId } from '../utils/defaultModelSelection';
import { formatGgufDisplayName } from '../components/settings/GgufAndHardwareSection';
import { sanitizeLoopbackEndpoint } from '../utils/endpointSecurity';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS, RUNTIME_DEFAULTS, TTS_DEFAULTS } from '../data/runtimeDefaults';
import { WorkspaceTab } from '../components/layout/Sidebar';
import { ProviderOption } from '../components/ChatView';
import { orchestrator } from '../orchestrators';
import { useStatusNotices } from './useStatusNotices';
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
import { queueWorkspaceWrite, saveWorkspaceSettings, setKnownWorkspaceRevision, withBaseRevision, workspaceWriteQueue } from '../utils/workspaceRevision';

export { DEFAULT_MEMORY_EMBEDDING_CONFIG, DEFAULT_PROVIDERS };

const WORKSPACE_TABS: readonly string[] = ['chat', 'memory', 'analytics', 'gateway'];

/**
 * Workspace state is owned by the server (.local-data). The browser keeps nothing between
 * page loads: every load hydrates from GET /api/local-db, and edits are synced back with the
 * revision this page last saw so a stale tab can never overwrite newer data.
 */
export function useWorkspaceState() {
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
  const [syncBlocked, setSyncBlocked] = useState(false);
  const syncQueueRef = workspaceWriteQueue;
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSyncRef = useRef<(object & { engineSettings?: Record<string, unknown>; sessions?: WorkspaceSession[] }) | null>(null);
  const unsavedRef = useRef(0);
  const mountedRef = useRef(true);
  const syncBlockedRef = useRef(false);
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

  const refreshProviders = useCallback(async () => {
    const reqId = ++providersReqIdRef.current;
    providersAbortRef.current?.abort();
    const controller = new AbortController();
    providersAbortRef.current = controller;
    try {
      const response = await fetch('/api/providers', { cache: 'no-store', signal: controller.signal });
      if (!mountedRef.current || reqId !== providersReqIdRef.current || controller.signal.aborted) return;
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
          models: ids.map((id) => {
            const source = (provider.models || []).find((model) => model.id === id);
            return {
              id, name: formatGgufDisplayName({ id, name: id }), contextWindow: 'Installed Local Model', recommendedFor: provider.name,
              visionReady: source?.visionReady === true
            };
          })
        };
      });
      setProviders(normalizedProviders);
      setProvidersLoaded(true);
      const provider = normalizedProviders.find((item) => item.id === 'llamacpp') || normalizedProviders[0];
      const availableIds = (provider?.models || []).map((model) => model.id);
      if (availableIds.length > 0) {
        const serverModel = typeof data.activeModelId === 'string' ? data.activeModelId : '';
        setActiveModelId((current) => {
          const reconciled = reconcileProviderModelSelection([], current || serverModel, availableIds).activeModelId;
          return pickDefaultChatModelId(availableIds, reconciled || current || serverModel);
        });
        setSessions((sessions) => reconcileProviderModelSelection(sessions, serverModel, availableIds).sessions);
      }
      const nomicModels = (Array.isArray(data.embeddingModels) ? data.embeddingModels : [])
        .filter((id) => isNomicEmbeddingModel(id));
      if (nomicModels.length > 0 || (!Array.isArray(data.embeddingModels) && data.octoHeartModel)) {
        setMemoryEmbeddingConfig((prev) => {
          if (prev.embeddingModel) return prev;
          const fallback = nomicModels.length > 0
            ? nomicModels
            : (data.octoHeartModel ? [data.octoHeartModel] : []);
          const next = pickDefaultNomicModelId(fallback, prev.embeddingModel);
          return next ? { ...prev, embeddingModel: next } : prev;
        });
      }
    } catch (error) {
      if (!mountedRef.current || reqId !== providersReqIdRef.current || controller.signal.aborted) return;
      setStatusNotice(
        `Available models could not be refreshed: ${error instanceof Error ? error.message : 'Unknown error.'}`,
        'error'
      );
    }
  }, [setStatusNotice]);

  const hydrateWorkspace = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch('/api/local-db', { cache: 'no-store', signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (signal?.aborted) return;
    if (!data || !Array.isArray(data.sessions) || !data.messagesBySession || typeof data.messagesBySession !== 'object') {
      throw new Error('Invalid server workspace response');
    }
    const normalizedSessions = normalizeLoadedSessions(data.sessions, data.messagesBySession);
    setKnownWorkspaceRevision(data.revision);
    setSessions(normalizedSessions);
    setMessagesBySession(data.messagesBySession);
    applyHydratedUiAndCollections(data, normalizedSessions, WORKSPACE_TABS, {
      setActiveSessionId,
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
      setMaxContextTokens
    });
    setIsHydrated(true);
    setHydrationError(null);
    void refreshProviders();
  }, [refreshProviders]);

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
    if (!isHydrated) return;
    if (activeTab === 'chat' || activeTab === 'gateway') void refreshProviders();
    const onFocus = () => void refreshProviders();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isHydrated, activeTab, refreshProviders]);

  useEffect(() => {
    if (!isHydrated) return;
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
      ttsSpeed
    };
    const payload = {
      branding,
      engineSettings,
      memoryEmbeddingConfig,
      uiState: { sidebarCollapsed, activeTab, activeSessionId },
      sessions,
      messagesBySession,
      memories
    };
    latestSyncRef.current = payload;
    if (syncBlockedRef.current) return;
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      unsavedRef.current++;
      void queueWorkspaceWrite(async () => {
        if (syncBlockedRef.current) return;
        const response = await fetch('/api/local-db/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(withBaseRevision(latestSyncRef.current || payload))
        });
        const result = await response.json().catch(() => ({})) as { revision?: number; error?: string };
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
    activeSessionId,
    activeTab, sidebarCollapsed, isHydrated, syncBlocked, setStatusNotice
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

  const handleApplyGlobalWorkflowSettings = useCallback((next: GlobalWorkflowSettings) => {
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

  const handleTogglePinSession = useCallback((sessionId: string) => {
    setSessions((prev) => {
      const current = prev.find((session) => session.id === sessionId);
      if (!current) return prev;
      return orchestrator.chatOrchestrator.updateSessionInList(prev, sessionId, { pinned: current.pinned !== true });
    });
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
  return {
    isHydrated, hydrationError,
    providersLoaded,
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
    handleUpdateSession, handleRenameSession, handleTogglePinSession, handleDeleteSession, handleFactoryResetWorkspace,
    mutateMemoryItem
  };
}
