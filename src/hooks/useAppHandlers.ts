import { useCallback, useState } from 'react';
import type { MemoryEmbeddingConfig, MemoryFactInput, WorkspaceBranding } from '../utils/workspaceTypes';
import { RUNTIME_DEFAULTS } from '../data/runtimeDefaults';
import { DUPLICATE_DIRECTIVE_TEXT } from '../data/memoryUiText';
import {
  guardDirectiveSave,
  requestDirectiveDuplicates,
  type DirectiveDuplicateMatch
} from '../utils/memory/directiveDuplicates';
import { readMemoryEmbeddingConfigSource } from '../utils/legacyWorkspaceFields';
import { sanitizeLoopbackEndpoint } from '../utils/endpointSecurity';
import type { useWorkspaceState } from './useWorkspaceState';
import { orchestrator } from '../orchestrators';

export interface PendingDuplicateDirective {
  directive: Omit<MemoryFactInput, 'id'>;
  matches: DirectiveDuplicateMatch[];
}

/**
 * Application Domain Action Handlers:
 * Routes every domain mutation through its corresponding Arm Orchestrator
 * on the central Octopus core (`orchestrator.*`).
 */
export function useAppHandlers(
  ws: ReturnType<typeof useWorkspaceState>
) {
  const handleUpdateBranding = useCallback(
    (updates: Partial<WorkspaceBranding>) => {
      ws.setBranding((prev) => ({ ...prev, ...updates }));
    },
    [ws]
  );

  // Persistent memory handlers
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingDuplicateDirective | null>(null);

  const commitAddMemory = useCallback(
    (memInput: Omit<MemoryFactInput, 'id'>) => {
      ws.setMemories((prev) => orchestrator.memoryOrchestrator.addMemory(prev, memInput));
      ws.setStatusNotice(`Saved rule "${memInput.key}" to Persistent Memory.`, 'success');
    },
    [ws]
  );

  // Every save path runs through the Nomic near-duplicate check before the directive is stored.
  const handleAddMemory = useCallback(
    (memInput: Omit<MemoryFactInput, 'id'>) => {
      ws.setStatusNotice(DUPLICATE_DIRECTIVE_TEXT.checking, 'info');
      void guardDirectiveSave(memInput.fact, (fact) => requestDirectiveDuplicates(fact, undefined, fetch, memInput.key)).then((decision) => {
        ws.clearStatusNoticeMessage(DUPLICATE_DIRECTIVE_TEXT.checking);
        if (decision.kind === 'duplicate') {
          setPendingDuplicate({ directive: memInput, matches: decision.matches });
          return;
        }
        commitAddMemory(memInput);
        if (decision.warning) ws.setStatusNotice(decision.warning, 'warning');
      });
    },
    [ws, commitAddMemory]
  );

  const resolvePendingDuplicate = useCallback(
    (choice: { kind: 'save' } | { kind: 'update'; memoryId: string } | { kind: 'cancel' }) => {
      const pending = pendingDuplicate;
      setPendingDuplicate(null);
      if (!pending || choice.kind === 'cancel') return;
      if (choice.kind === 'save') {
        commitAddMemory(pending.directive);
        return;
      }
      const existing = pending.matches.find((match) => match.memoryId === choice.memoryId);
      ws.setMemories((prev) => orchestrator.memoryOrchestrator.updateMemory(prev, choice.memoryId, {
        fact: pending.directive.fact,
        isActive: true
      }));
      ws.setStatusNotice(DUPLICATE_DIRECTIVE_TEXT.updated(existing?.key || pending.directive.key), 'success');
    },
    [ws, pendingDuplicate, commitAddMemory]
  );

  const handleUpdateMemory = useCallback(
    (id: string, updates: Partial<Omit<MemoryFactInput, 'id'>>) => {
      ws.setMemories((prev) =>
        orchestrator.memoryOrchestrator.updateMemory(prev, id, updates)
      );
      ws.setStatusNotice('Memory rule updated.', 'success');
    },
    [ws]
  );

  const handleToggleMemory = useCallback(
    (id: string) => {
      ws.setMemories((prev) => orchestrator.memoryOrchestrator.toggleMemory(prev, id));
    },
    [ws]
  );

  const handleDeleteMemory = useCallback(
    (id: string) => {
      ws.setMemories((prev) => orchestrator.memoryOrchestrator.deleteMemory(prev, id));
      ws.setStatusNotice('Memory rule deleted.', 'success');
    },
    [ws]
  );

  const handleImportMemories = useCallback(
    (imported: MemoryFactInput[]) => {
      ws.setMemories(imported);
      ws.setStatusNotice(`Imported ${imported.length} directive(s) into Persistent Memory.`, 'success');
    },
    [ws]
  );

  // Storage & Snapshot Arm Orchestrator Handlers
  const handleExportWorkspaceJson = useCallback(() => {
    const jsonString = orchestrator.storageOrchestrator.serializeSnapshot({
      workbench: ws.branding.appName,
      branding: ws.branding,
      engineSettings: {
        activeProviderId: 'llamacpp',
        activeModelId: ws.activeModelId,
        llamaCppBaseUrl: ws.llamaCppBaseUrl,
        defaultTemperature: ws.defaultTemperature,
        topP: ws.topP,
        maxTokens: ws.maxTokens,
        repeatPenalty: ws.repeatPenalty,
        thinkingEnabled: ws.thinkingEnabled,
        reasoningEffort: ws.reasoningEffort,
        thinkingBudget: ws.thinkingBudget,
        modelTtlSeconds: ws.modelTtlSeconds,
        contextSize: ws.maxContextTokens,
        accentTheme: ws.accentTheme,
        uiDensity: ws.uiDensity
      },
      memoryEmbeddingConfig: ws.memoryEmbeddingConfig,
      sessions: ws.sessions,
      messagesBySession: ws.messagesBySession,
      memories: ws.memories
    });
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `llmcp-local-db-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    ws.setStatusNotice('Exported local database snapshot (.json).', 'success');
  }, [ws]);

  const handleImportWorkspaceJson = useCallback(
    (jsonText: string) => {
      const parsed = orchestrator.storageOrchestrator.parseSnapshot(jsonText);
      if (!parsed) {
        ws.setStatusNotice('Failed to parse uploaded JSON snapshot file.', 'error');
        throw new Error('Invalid JSON snapshot file.');
      }
      if (parsed.branding) ws.setBranding(parsed.branding);
      if (parsed.engineSettings) {
        if (typeof parsed.engineSettings.activeModelId === 'string') ws.setActiveModelId(parsed.engineSettings.activeModelId);
        if (typeof parsed.engineSettings.llamaCppBaseUrl === 'string' && parsed.engineSettings.llamaCppBaseUrl.trim()) {
          const safeUrl = sanitizeLoopbackEndpoint(parsed.engineSettings.llamaCppBaseUrl, RUNTIME_DEFAULTS.llamaCppBaseUrl);
          ws.setLlamaCppBaseUrl(safeUrl);
          orchestrator.inferenceOrchestrator.setEndpoints(safeUrl);
        }
        if (typeof parsed.engineSettings.defaultTemperature === 'number') ws.setDefaultTemperature(parsed.engineSettings.defaultTemperature);
        if (typeof parsed.engineSettings.topP === 'number') ws.setTopP(parsed.engineSettings.topP);
        if (typeof parsed.engineSettings.maxTokens === 'number') ws.setMaxTokens(parsed.engineSettings.maxTokens);
        if (typeof parsed.engineSettings.repeatPenalty === 'number') ws.setRepeatPenalty(parsed.engineSettings.repeatPenalty);
        if (typeof parsed.engineSettings.thinkingEnabled === 'boolean') ws.setThinkingEnabled(parsed.engineSettings.thinkingEnabled);
        if (parsed.engineSettings.reasoningEffort === 'low' || parsed.engineSettings.reasoningEffort === 'medium' || parsed.engineSettings.reasoningEffort === 'high') {
          ws.setReasoningEffort(parsed.engineSettings.reasoningEffort);
        }
        if (typeof parsed.engineSettings.thinkingBudget === 'number') ws.setThinkingBudget(parsed.engineSettings.thinkingBudget);
        if (typeof parsed.engineSettings.modelTtlSeconds === 'number') ws.setModelTtlSeconds(parsed.engineSettings.modelTtlSeconds);
        const importedCfg = parsed.engineSettings.modelConfigs?.[parsed.engineSettings.activeModelId || ''] ?? Object.values(parsed.engineSettings.modelConfigs || {})[0];
        const importedContextSize = parsed.engineSettings.contextSize ?? importedCfg?.contextSize;
        if (typeof importedContextSize === 'number' && Number.isFinite(importedContextSize)) ws.setMaxContextTokens(importedContextSize);
        if (parsed.engineSettings.accentTheme) ws.setAccentTheme(parsed.engineSettings.accentTheme);
        if (parsed.engineSettings.uiDensity) ws.setUiDensity(parsed.engineSettings.uiDensity);
      }
      const importedEmbeddingConfig = readMemoryEmbeddingConfigSource(parsed as Record<string, unknown>);
      if (importedEmbeddingConfig && typeof importedEmbeddingConfig === 'object' && !Array.isArray(importedEmbeddingConfig)) {
        const source = importedEmbeddingConfig as Partial<MemoryEmbeddingConfig>;
        ws.setMemoryEmbeddingConfig((prev) => ({
          embeddingModel: typeof source.embeddingModel === 'string' ? source.embeddingModel : prev.embeddingModel,
          embeddingDimensions: typeof source.embeddingDimensions === 'number' ? source.embeddingDimensions : prev.embeddingDimensions,
          embeddingBatchSize: typeof source.embeddingBatchSize === 'number' ? source.embeddingBatchSize : prev.embeddingBatchSize,
          normalizeEmbeddings: typeof source.normalizeEmbeddings === 'boolean' ? source.normalizeEmbeddings : prev.normalizeEmbeddings,
          hybridDenseWeight: typeof source.hybridDenseWeight === 'number' ? source.hybridDenseWeight : prev.hybridDenseWeight,
          minScore: typeof source.minScore === 'number' ? source.minScore : prev.minScore
        }));
      }
      if (Array.isArray(parsed.sessions) && parsed.sessions.length > 0) {
        ws.setSessions(parsed.sessions);
        ws.setActiveSessionId(parsed.sessions[0].id);
      }
      if (parsed.messagesBySession && typeof parsed.messagesBySession === 'object') {
        ws.setMessagesBySession(parsed.messagesBySession);
      }
      if (Array.isArray(parsed.memories)) ws.setMemories(parsed.memories);
      ws.setStatusNotice('Imported local database snapshot.', 'success');
    },
    [ws]
  );

  return {
    handleUpdateBranding,
    handleAddMemory,
    pendingDuplicate,
    resolvePendingDuplicate,
    handleUpdateMemory,
    handleToggleMemory,
    handleImportMemories,
    handleDeleteMemory,
    handleExportWorkspaceJson,
    handleImportWorkspaceJson
  };
}
