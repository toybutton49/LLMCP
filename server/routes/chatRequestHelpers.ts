import { GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { composeSystemInstruction } from '../../src/utils/promptAndMutations';
import { resolveReasoningBudget } from '../../src/utils/reasoningBudget';
import { estimateTokenCount } from '../../src/utils/tokens';
import { compactEvictedContext } from '../../src/utils/promptAndMutations';
import type { ReasoningEffortLevel } from '../../src/utils/workspaceTypes';
import { APP_ENV } from '../config/env';
import type { LocalDatabaseSchema } from '../db/localDatabase';
import { canAffordContextSummary, fitConversationToContext } from '../llamacpp/contextBudget';
import { getContextBudgetForUsage, publishContextPressure, recordActiveContext } from '../llamacpp/runtimeTelemetry';
import {
  applyTokenCalibration,
  calibratePromptTokensWithServer,
  getPromptTokenCalibration
} from '../llamacpp/tokenEstimator';
import { clampInt, clampNumber } from './routeHelpers';

export interface NormalizedChatGenerationParams {
  allowWebSearch: boolean;
  temperature: number;
  topP: number;
  maxTokens: number;
  repeatPenalty: number;
  thinkingBudget: number;
  thinkingEnabled: boolean;
  reasoningEffort: ReasoningEffortLevel;
  ttlSeconds: number;
}

export function normalizeChatGenerationParams(
  body: Record<string, unknown>,
  localDb: LocalDatabaseSchema,
  sessionId: string
): NormalizedChatGenerationParams {
  const savedWebSearch = localDb.sessions.find((s) => s.id === sessionId)?.webSearchEnabled;
  const allowWebSearch =
    typeof body.webSearchEnabled === 'boolean' ? body.webSearchEnabled : savedWebSearch === true;

  const rawEffort = String(
    body.reasoningEffort || localDb.engineSettings.reasoningEffort || GENERATION_DEFAULTS.reasoningEffort
  ).toLowerCase();

  return {
    allowWebSearch,
    temperature: clampNumber(
      body.temperature,
      GENERATION_DEFAULTS.minTemperature,
      GENERATION_DEFAULTS.maxTemperature,
      localDb.engineSettings.defaultTemperature
    ),
    topP: clampNumber(
      body.topP,
      GENERATION_DEFAULTS.minTopP,
      GENERATION_DEFAULTS.maxTopP,
      localDb.engineSettings.topP
    ),
    maxTokens: clampInt(
      body.maxTokens,
      GENERATION_DEFAULTS.minMaxTokens,
      GENERATION_DEFAULTS.maxMaxTokens,
      localDb.engineSettings.maxTokens
    ),
    repeatPenalty: clampNumber(
      body.repeatPenalty,
      GENERATION_DEFAULTS.minRepeatPenalty,
      GENERATION_DEFAULTS.maxRepeatPenalty,
      localDb.engineSettings.repeatPenalty
    ),
    thinkingBudget: clampInt(
      body.thinkingBudget,
      GENERATION_DEFAULTS.minThinkingBudget,
      GENERATION_DEFAULTS.maxThinkingBudget,
      localDb.engineSettings.thinkingBudget ?? GENERATION_DEFAULTS.thinkingBudget
    ),
    thinkingEnabled:
      typeof body.thinkingEnabled === 'boolean'
        ? body.thinkingEnabled
        : Boolean(localDb.engineSettings.thinkingEnabled),
    reasoningEffort:
      rawEffort === 'low' || rawEffort === 'high' ? rawEffort : GENERATION_DEFAULTS.reasoningEffort,
    ttlSeconds: clampInt(
      body.ttlSeconds,
      0,
      GENERATION_DEFAULTS.maxModelTtlSeconds,
      localDb.engineSettings.modelTtlSeconds ?? APP_ENV.modelTtlSeconds
    )
  };
}

export function buildRoundUnifiedSystemPrompt(params: {
  preparedSystemPrompt: string;
  toolInvocations: Array<{
    pluginId: string;
    pluginName: string;
    inputSummary: string;
    query?: string;
    outputSummary: string;
    durationMs: number;
  }>;
  includeSystemTools: boolean;
  compactedSummary: string;
  generationTokens: number;
  gen: NormalizedChatGenerationParams;
  startMs: number;
}): string {
  return composeSystemInstruction({
    preparedSystemPrompt: params.preparedSystemPrompt,
    memories: [],
    toolResults: params.includeSystemTools ? params.toolInvocations : [],
    compactedContextSummary: params.compactedSummary,
    thinkingEnabled: params.gen.thinkingEnabled,
    reasoningEffort: params.gen.reasoningEffort,
    currentTime: new Date(params.startMs),
    webSearchEnabled: params.gen.allowWebSearch,
    responseBudget: {
      maxGenerationTokens: params.generationTokens,
      reasoningBudgetTokens: resolveReasoningBudget({
        thinkingEnabled: params.gen.thinkingEnabled,
        reasoningEffort: params.gen.reasoningEffort,
        thinkingBudget: params.gen.thinkingBudget,
        maxTokens: params.generationTokens
      })
    }
  });
}

export async function prepareFittedChatRound(params: {
  round: number;
  sessionId: string;
  runtimeModelId: string;
  llamaCppBase: string;
  configuredContextTokens: number;
  normalizedConversation: Array<Record<string, unknown>>;
  prePrunedMessages: Array<{ role: string; content: string }>;
  activeToolSchemas: Array<Record<string, unknown>>;
  hasAppendedRoleToolMessages: boolean;
  notifiedContextPressure: boolean;
  gen: NormalizedChatGenerationParams;
  buildPrompt: (includeSystemTools: boolean, compactedSummary?: string, generationTokens?: number) => string;
  abortSignal: AbortSignal;
  sendContextPressureNotice: (message: string) => void;
}) {
  let unifiedSystemPrompt = params.buildPrompt(!params.hasAppendedRoleToolMessages);
  if (params.round === 0 && getPromptTokenCalibration(params.runtimeModelId).samples === 0) {
    const sampleText = [
      unifiedSystemPrompt,
      ...params.normalizedConversation.map((m) =>
        typeof m.content === 'string' ? m.content : JSON.stringify(m)
      )
    ]
      .filter(Boolean)
      .join('\n');
    await calibratePromptTokensWithServer({
      baseUrl: params.llamaCppBase,
      modelId: params.runtimeModelId,
      sampleText,
      abortSignal: params.abortSignal
    });
    if (params.abortSignal.aborted) {
      return null;
    }
  }

  const calibrationScale = getPromptTokenCalibration(params.runtimeModelId).ratio;
  const rawEstimatedTokens =
    estimateTokenCount(unifiedSystemPrompt) +
    estimateTokenCount(JSON.stringify(params.activeToolSchemas)) +
    params.normalizedConversation.reduce(
      (sum, message) => sum + estimateTokenCount(JSON.stringify(message)),
      0
    );
  const rawContextTokens = applyTokenCalibration(rawEstimatedTokens, params.runtimeModelId);
  const contextBudget = getContextBudgetForUsage(
    params.configuredContextTokens,
    rawContextTokens,
    undefined,
    undefined,
    params.sessionId
  );
  publishContextPressure(contextBudget.contextPressure);

  let notified = params.notifiedContextPressure;
  if (contextBudget.pressureAdjusted && !notified) {
    notified = true;
    params.sendContextPressureNotice(
      `Context length reached ${contextBudget.contextPressure.usedPercent}% of ${params.configuredContextTokens} max tokens (>= ${contextBudget.contextPressure.thresholdPercent}%); active prompt budget compacted to ${contextBudget.effectiveTokens} tokens.`
    );
  }

  let fittedContext = fitConversationToContext(
    params.normalizedConversation,
    unifiedSystemPrompt,
    params.activeToolSchemas,
    params.gen.maxTokens,
    contextBudget.effectiveTokens,
    calibrationScale
  );

  let compactedSummaryUsed = '';
  if (
    !unifiedSystemPrompt.includes('Preserved Context Summary') &&
    (params.prePrunedMessages.length > 0 || fittedContext.evictedMessages.length > 0)
  ) {
    const evictedTextTurns = [
      ...params.prePrunedMessages,
      ...fittedContext.evictedMessages
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .map((m) => ({ role: String(m.role), content: String(m.content) }))
    ];
    const summaryCandidate = compactEvictedContext(evictedTextTurns, 600);
    const summaryCost = applyTokenCalibration(estimateTokenCount(summaryCandidate), params.runtimeModelId);
    if (
      canAffordContextSummary({
        fitted: fittedContext,
        summaryTokens: summaryCandidate ? summaryCost : 0,
        answerTokens: params.gen.maxTokens
      })
    ) {
      const withSummaryPrompt = params.buildPrompt(!params.hasAppendedRoleToolMessages, summaryCandidate);
      const refitted = fitConversationToContext(
        params.normalizedConversation,
        withSummaryPrompt,
        params.activeToolSchemas,
        params.gen.maxTokens,
        contextBudget.effectiveTokens,
        calibrationScale
      );
      unifiedSystemPrompt = withSummaryPrompt;
      fittedContext = refitted;
      compactedSummaryUsed = summaryCandidate;
    }
  }

  if (fittedContext.maxGenerationTokens !== params.gen.maxTokens) {
    unifiedSystemPrompt = params.buildPrompt(
      !params.hasAppendedRoleToolMessages,
      compactedSummaryUsed,
      fittedContext.maxGenerationTokens
    );
    fittedContext = fitConversationToContext(
      params.normalizedConversation,
      unifiedSystemPrompt,
      params.activeToolSchemas,
      fittedContext.maxGenerationTokens,
      contextBudget.effectiveTokens,
      calibrationScale
    );
  }

  recordActiveContext({
    sessionId: params.sessionId,
    modelId: params.runtimeModelId,
    usedTokens: fittedContext.usedTokens,
    rawUsedTokens: rawContextTokens,
    maxContextTokens: params.configuredContextTokens,
    usedPercent: contextBudget.contextPressure.usedPercent,
    budgetTokens: contextBudget.effectiveTokens,
    pressureAdjusted: contextBudget.pressureAdjusted
  });

  return {
    unifiedSystemPrompt,
    fittedContext,
    contextBudget,
    rawContextTokens,
    calibrationScale,
    notifiedContextPressure: notified
  };
}
