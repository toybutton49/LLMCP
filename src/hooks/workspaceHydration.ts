import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS, RUNTIME_DEFAULTS, TTS_DEFAULTS } from '../data/runtimeDefaults';
import { sanitizeLoopbackEndpoint } from '../utils/endpointSecurity';
import { clampTtsSpeed, isKnownKokoroVoice } from '../utils/ttsText';
import {
  MemoryEmbeddingConfig,
  MemoryFactInput,
  ReasoningEffortLevel,
  UiDensityId,
  WorkbenchAccentId,
  WorkspaceBranding
} from '../utils/workspaceTypes';
import type { WorkspaceMessage, WorkspaceSession } from '../data/seedData';
import type { WorkspaceTab } from '../components/layout/Sidebar';
import { orchestrator } from '../orchestrators';
import { DEFAULT_MEMORY_EMBEDDING_CONFIG, normalizeLoadedBranding } from './workspaceStateDefaults';

export interface WorkspaceEngineSetterGroup {
  setBranding: (b: WorkspaceBranding) => void;
  setMemoryEmbeddingConfig: (c: MemoryEmbeddingConfig) => void;
  setActiveModelId: (id: string) => void;
  setLlamaCppBaseUrl: (url: string) => void;
  setDefaultTemperature: (v: number) => void;
  setTopP: (v: number) => void;
  setMaxTokens: (v: number) => void;
  setRepeatPenalty: (v: number) => void;
  setThinkingEnabled: (v: boolean) => void;
  setReasoningEffort: (v: ReasoningEffortLevel) => void;
  setThinkingBudget: (v: number) => void;
  setModelTtlSeconds: (v: number) => void;
  setTtsModelId: (v: string) => void;
  setTtsVoice: (v: string) => void;
  setTtsSpeed: (v: number) => void;
  setMaxContextTokens: (v: number) => void;
  setAccentTheme: (v: WorkbenchAccentId) => void;
  setUiDensity: (v: UiDensityId) => void;
}

export function applyHydratedEngineSettings(
  eng: Record<string, any> | undefined,
  setters: WorkspaceEngineSetterGroup
): void {
  if (!eng) return;
  if (typeof eng.llamaCppBaseUrl === 'string' && eng.llamaCppBaseUrl.trim()) {
    const safeEndpoint = sanitizeLoopbackEndpoint(eng.llamaCppBaseUrl, RUNTIME_DEFAULTS.llamaCppBaseUrl);
    setters.setLlamaCppBaseUrl(safeEndpoint);
    orchestrator.inferenceOrchestrator.setEndpoints(safeEndpoint);
  }
  if (
    typeof eng.modelTtlSeconds === 'number' &&
    Number.isFinite(eng.modelTtlSeconds) &&
    eng.modelTtlSeconds >= 0 &&
    eng.modelTtlSeconds <= GENERATION_DEFAULTS.maxModelTtlSeconds
  ) {
    setters.setModelTtlSeconds(eng.modelTtlSeconds);
  }
  if (typeof eng.activeModelId === 'string') setters.setActiveModelId(eng.activeModelId);
  if (
    typeof eng.defaultTemperature === 'number' &&
    Number.isFinite(eng.defaultTemperature) &&
    eng.defaultTemperature >= GENERATION_DEFAULTS.minTemperature &&
    eng.defaultTemperature <= GENERATION_DEFAULTS.maxTemperature
  ) {
    setters.setDefaultTemperature(eng.defaultTemperature);
  }
  if (typeof eng.topP === 'number' && Number.isFinite(eng.topP)) {
    setters.setTopP(Math.max(GENERATION_DEFAULTS.minTopP, Math.min(GENERATION_DEFAULTS.maxTopP, eng.topP)));
  }
  if (typeof eng.maxTokens === 'number' && Number.isFinite(eng.maxTokens)) {
    setters.setMaxTokens(
      Math.max(GENERATION_DEFAULTS.minMaxTokens, Math.min(GENERATION_DEFAULTS.maxMaxTokens, Math.round(eng.maxTokens)))
    );
  }
  if (typeof eng.repeatPenalty === 'number' && Number.isFinite(eng.repeatPenalty)) {
    setters.setRepeatPenalty(
      Math.max(GENERATION_DEFAULTS.minRepeatPenalty, Math.min(GENERATION_DEFAULTS.maxRepeatPenalty, eng.repeatPenalty))
    );
  }
  if (typeof eng.thinkingEnabled === 'boolean') setters.setThinkingEnabled(eng.thinkingEnabled);
  if (eng.reasoningEffort === 'low' || eng.reasoningEffort === 'medium' || eng.reasoningEffort === 'high') {
    setters.setReasoningEffort(eng.reasoningEffort);
  }
  if (typeof eng.thinkingBudget === 'number' && Number.isFinite(eng.thinkingBudget)) {
    setters.setThinkingBudget(
      Math.max(
        GENERATION_DEFAULTS.minThinkingBudget,
        Math.min(GENERATION_DEFAULTS.maxThinkingBudget, Math.round(eng.thinkingBudget))
      )
    );
  }
  const activeCfg = eng.modelConfigs?.[eng.activeModelId] || Object.values(eng.modelConfigs || {})[0];
  if (activeCfg && typeof activeCfg === 'object' && typeof (activeCfg as { contextSize?: unknown }).contextSize === 'number') {
    setters.setMaxContextTokens((activeCfg as { contextSize: number }).contextSize);
  }
  if (eng.accentTheme === 'emerald' || eng.accentTheme === 'crimson' || eng.accentTheme === 'violet') {
    setters.setAccentTheme(eng.accentTheme);
  }
  if (eng.uiDensity === 'compact') setters.setUiDensity('compact');
  if (typeof eng.ttsModelId === 'string') setters.setTtsModelId(eng.ttsModelId);
  if (typeof eng.ttsVoice === 'string' && isKnownKokoroVoice(eng.ttsVoice)) setters.setTtsVoice(eng.ttsVoice);
  if (typeof eng.ttsSpeed === 'number' && Number.isFinite(eng.ttsSpeed)) setters.setTtsSpeed(clampTtsSpeed(eng.ttsSpeed));
}

export function applyFreshWorkspaceSnapshot(
  setters: WorkspaceEngineSetterGroup & {
    setSessions: (s: WorkspaceSession[]) => void;
    setActiveSessionId: (id: string) => void;
    setMessagesBySession: (m: Record<string, WorkspaceMessage[]>) => void;
    setMemories: (m: MemoryFactInput[]) => void;
  }
): void {
  const fresh = orchestrator.storageOrchestrator.createFreshInstallSnapshot();
  setters.setBranding(fresh.branding);
  setters.setMemoryEmbeddingConfig(fresh.memoryEmbeddingConfig);
  setters.setActiveModelId(fresh.engineSettings.activeModelId);
  const endpoint = fresh.engineSettings.llamaCppBaseUrl || RUNTIME_DEFAULTS.llamaCppBaseUrl;
  setters.setLlamaCppBaseUrl(endpoint);
  orchestrator.inferenceOrchestrator.setEndpoints(endpoint);
  setters.setDefaultTemperature(fresh.engineSettings.defaultTemperature);
  setters.setTopP(fresh.engineSettings.topP ?? GENERATION_DEFAULTS.topP);
  setters.setMaxTokens(fresh.engineSettings.maxTokens ?? GENERATION_DEFAULTS.maxTokens);
  setters.setRepeatPenalty(fresh.engineSettings.repeatPenalty ?? GENERATION_DEFAULTS.repeatPenalty);
  setters.setThinkingEnabled(fresh.engineSettings.thinkingEnabled ?? GENERATION_DEFAULTS.thinkingEnabled);
  setters.setReasoningEffort(fresh.engineSettings.reasoningEffort ?? GENERATION_DEFAULTS.reasoningEffort);
  setters.setThinkingBudget(fresh.engineSettings.thinkingBudget ?? GENERATION_DEFAULTS.thinkingBudget);
  setters.setModelTtlSeconds(fresh.engineSettings.modelTtlSeconds ?? GENERATION_DEFAULTS.modelTtlSeconds);
  setters.setTtsModelId(fresh.engineSettings.ttsModelId ?? '');
  setters.setTtsVoice(fresh.engineSettings.ttsVoice ?? TTS_DEFAULTS.voice);
  setters.setTtsSpeed(fresh.engineSettings.ttsSpeed ?? TTS_DEFAULTS.speed);
  setters.setMaxContextTokens(fresh.engineSettings.contextSize ?? HARDWARE_DEFAULTS.contextSize);
  setters.setAccentTheme(fresh.engineSettings.accentTheme);
  setters.setUiDensity(fresh.engineSettings.uiDensity);
  setters.setSessions(fresh.sessions);
  setters.setActiveSessionId(fresh.sessions[0].id);
  setters.setMessagesBySession(fresh.messagesBySession);
  setters.setMemories(fresh.memories);
}

export function applyHydratedUiAndCollections(
  data: Record<string, any>,
  normalizedSessions: WorkspaceSession[],
  workspaceTabs: readonly string[],
  setters: {
    setActiveSessionId: (id: string) => void;
    setDarkMode: (v: boolean) => void;
    setSidebarCollapsed: (v: boolean) => void;
    setActiveTab: (v: WorkspaceTab) => void;
    setMemories: (v: MemoryFactInput[]) => void;
    setMemoryEmbeddingConfig: (v: MemoryEmbeddingConfig) => void;
    setBranding: (v: WorkspaceBranding) => void;
  }
): void {
  const ui = data.uiState || {};
  setters.setActiveSessionId(
    typeof ui.activeSessionId === 'string' && normalizedSessions.some((s) => s.id === ui.activeSessionId)
      ? ui.activeSessionId
      : normalizedSessions[0].id
  );
  if (typeof ui.darkMode === 'boolean') setters.setDarkMode(ui.darkMode);
  if (typeof ui.sidebarCollapsed === 'boolean') setters.setSidebarCollapsed(ui.sidebarCollapsed);
  if (typeof ui.activeTab === 'string' && workspaceTabs.includes(ui.activeTab)) {
    setters.setActiveTab(ui.activeTab as WorkspaceTab);
  }
  if (Array.isArray(data.memories)) setters.setMemories(data.memories);
  if (data.memoryEmbeddingConfig) {
    setters.setMemoryEmbeddingConfig({ ...DEFAULT_MEMORY_EMBEDDING_CONFIG, ...data.memoryEmbeddingConfig });
  }
  if (data.branding) setters.setBranding(normalizeLoadedBranding(data.branding));
}
