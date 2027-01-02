import { GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { alwaysOnOctopusTools, composeOctopusTurnInstruction } from '../../src/utils/octopusTurnPrompt';
import type { MemoryFactInput } from '../../src/utils/workspaceTypes';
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
import { imageTokenCount } from './chatVisionPayload';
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

export function clipToolOutputForPrompt(rawOutput: string, maxTokens: number): string {
  const output = String(rawOutput || '').trim();
  if (!output || estimateTokenCount(output) <= maxTokens) return output;
  const marker = '\n\n[Tool evidence truncated for context; full result remains in sources and the debug export.]';
  const markerTokens = estimateTokenCount(marker);
  const contentBudget = Math.max(1, maxTokens - markerTokens);
  let low = 0;
  let high = output.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokenCount(output.slice(0, middle)) <= contentBudget) low = middle;
    else high = middle - 1;
  }
  return `${output.slice(0, low).trimEnd()}${marker}`;
}

export function shouldRetryExplicitCalculatorRequest(
  prompt: string,
  calculatorUsed: boolean,
  retryIssued: boolean,
  round: number,
  maxRounds: number
): boolean {
  const lower = prompt.toLowerCase();
  const explicitlyRequested =
    lower.includes('precision_calculator') ||
    lower.includes('use calculator') ||
    lower.includes('using the calculator');
  return explicitlyRequested && !calculatorUsed && !retryIssued && round < maxRounds;
}

export function buildToolRoundPromptMessages(
  answer: string,
  completedCalls: Array<{
    call: { id: string; name: string; arguments: string };
    value: { outputSummary: string };
  }>
): Array<Record<string, unknown>> {
  const perToolTokens = Math.max(
    1,
    Math.floor(GENERATION_DEFAULTS.toolResultContextTokens / Math.max(1, completedCalls.length))
  );
  return [
    {
      role: 'assistant',
      content: answer || null,
      tool_calls: completedCalls.map(({ call }) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments || '{}' }
      }))
    },
    ...completedCalls.map(({ call, value }) => ({
      role: 'tool',
      tool_call_id: call.id,
      name: call.name,
      content: clipToolOutputForPrompt(value.outputSummary, perToolTokens)
    }))
  ];
}

export function normalizeChatGenerationParams(
  body: Record<string, unknown>,
  localDb: LocalDatabaseSchema,
  sessionId: string
): NormalizedChatGenerationParams {
  const session = localDb.sessions.find((s) => s.id === sessionId);
  const savedWebSearch = session?.webSearchEnabled;
  const requestedEffort = body.reasoningEffort ?? session?.reasoningEffort ?? localDb.engineSettings.reasoningEffort;
  const allowWebSearch =
    typeof body.webSearchEnabled === 'boolean'
      ? body.webSearchEnabled
      : savedWebSearch ?? GENERATION_DEFAULTS.webSearchEnabled;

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
    thinkingEnabled: typeof body.thinkingEnabled === 'boolean'
      ? body.thinkingEnabled
      : session?.thinkingEnabled ?? localDb.engineSettings.thinkingEnabled ?? GENERATION_DEFAULTS.thinkingEnabled,
    reasoningEffort: requestedEffort === 'low' || requestedEffort === 'medium' || requestedEffort === 'high'
      ? requestedEffort : GENERATION_DEFAULTS.reasoningEffort,
    ttlSeconds: clampInt(
      body.ttlSeconds,
      0,
      GENERATION_DEFAULTS.maxModelTtlSeconds,
      localDb.engineSettings.modelTtlSeconds ?? APP_ENV.modelTtlSeconds
    )
  };
}

export function buildRoundUnifiedSystemPrompt(params: {
  preparedSystemPrompt?: string;
  sessionId?: string;
  modelId?: string;
  userPrompt?: string;
  memories?: MemoryFactInput[];
  offeredTools?: string[];
  toolInvocations: Array<{
    pluginId: string;
    pluginName: string;
    inputSummary: string;
    query?: string;
    outputSummary: string;
    durationMs: number;
  }>;
  automaticMemoryContext?: string;
  includeSystemTools: boolean;
  compactedSummary: string;
  generationTokens: number;
  contextWindowTokens?: number;
  activeContextBudgetTokens?: number;
  contextPressure?: {
    usedTokens: number;
    rawUsedTokens: number;
    usedPercent: number;
    thresholdPercent: number;
    pressure: 'normal' | 'high';
    pressureAdjusted: boolean;
    compactedMessageCount: number;
  };
  gen: NormalizedChatGenerationParams;
  startMs: number;
}): string {
  const webSearchEnabled = params.gen.allowWebSearch === true;
  return composeOctopusTurnInstruction({
    sessionId: params.sessionId?.trim() || 'session',
    modelId: params.modelId?.trim() || 'model',
    userPrompt: params.userPrompt?.trim() || 'prompt',
    memories: params.memories ?? [],
    selectDirectives: true,
    probedMemoryContext: params.automaticMemoryContext,
    toolResults: params.includeSystemTools ? params.toolInvocations : null,
    compactedContextSummary: params.compactedSummary,
    thinkingEnabled: params.gen.thinkingEnabled,
    reasoningEffort: params.gen.reasoningEffort,
    currentTime: new Date(params.startMs),
    webSearchEnabled,
    tools: params.offeredTools ?? alwaysOnOctopusTools(webSearchEnabled),
    responseBudget: {
      contextWindowTokens: params.contextWindowTokens,
      activeContextBudgetTokens: params.activeContextBudgetTokens,
      contextUsedTokens: params.contextPressure?.usedTokens,
      contextUsedPercent: params.contextPressure?.usedPercent,
      contextThresholdPercent: params.contextPressure?.thresholdPercent,
      contextPressure: params.contextPressure?.pressure,
      pressureAdjusted: params.contextPressure?.pressureAdjusted,
      compactedMessageCount: params.contextPressure?.compactedMessageCount,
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

export function createChatRoundPromptBuilder(params: {
  sessionId: string;
  modelId: string;
  userPrompt: string;
  memories: MemoryFactInput[];
  offeredTools: string[];
  automaticMemoryContext?: string;
  toolInvocations: Parameters<typeof buildRoundUnifiedSystemPrompt>[0]['toolInvocations'];
  gen: NormalizedChatGenerationParams;
  startMs: number;
  contextWindowTokens: number;
  maxTokens: number;
}) {
  return (
    includeSystemTools: boolean,
    compactedSummary = '',
    generationTokens = params.maxTokens,
    activeContextBudgetTokens = params.contextWindowTokens,
    contextPressure?: Parameters<typeof buildRoundUnifiedSystemPrompt>[0]['contextPressure']
  ) =>
    buildRoundUnifiedSystemPrompt({
      sessionId: params.sessionId,
      modelId: params.modelId,
      userPrompt: params.userPrompt,
      memories: params.memories,
      offeredTools: params.offeredTools,
      automaticMemoryContext: params.automaticMemoryContext,
      toolInvocations: params.toolInvocations,
      includeSystemTools,
      compactedSummary,
      generationTokens,
      contextWindowTokens: params.contextWindowTokens,
      activeContextBudgetTokens,
      contextPressure,
      gen: params.gen,
      startMs: params.startMs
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
  buildPrompt: (
    includeSystemTools: boolean,
    compactedSummary?: string,
    generationTokens?: number,
    activeContextBudgetTokens?: number,
    contextPressure?: Parameters<typeof buildRoundUnifiedSystemPrompt>[0]['contextPressure']
  ) => string;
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
      (sum, message) => sum + estimateTokenCount(JSON.stringify(message)) + imageTokenCount(message),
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
  const contextPressurePrompt = {
    usedTokens: rawContextTokens,
    rawUsedTokens: rawContextTokens,
    usedPercent: contextBudget.contextPressure.usedPercent,
    thresholdPercent: contextBudget.contextPressure.thresholdPercent,
    pressure: contextBudget.contextPressure.pressure,
    pressureAdjusted: contextBudget.pressureAdjusted,
    compactedMessageCount: params.prePrunedMessages.length
  };
  unifiedSystemPrompt = params.buildPrompt(
    !params.hasAppendedRoleToolMessages, '', params.gen.maxTokens, contextBudget.effectiveTokens,
    contextPressurePrompt
  );

  let notified = params.notifiedContextPressure;
  if (contextBudget.pressureAdjusted && !notified) {
    notified = true;
    params.sendContextPressureNotice(
      `Full chat history is ${contextBudget.contextPressure.usedPercent}% of ${params.configuredContextTokens} max tokens (>= ${contextBudget.contextPressure.thresholdPercent}%); active prompt budget compacted to ${contextBudget.effectiveTokens} tokens.`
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
  const fittedPressurePrompt = {
    ...contextPressurePrompt,
    usedTokens: fittedContext.usedTokens,
    compactedMessageCount: params.prePrunedMessages.length + fittedContext.evictedMessages.length
  };
  unifiedSystemPrompt = params.buildPrompt(
    !params.hasAppendedRoleToolMessages,
    '',
    params.gen.maxTokens,
    contextBudget.effectiveTokens,
    fittedPressurePrompt
  );
  fittedContext = fitConversationToContext(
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
      const withSummaryPrompt = params.buildPrompt(
        !params.hasAppendedRoleToolMessages,
        summaryCandidate,
        params.gen.maxTokens,
        contextBudget.effectiveTokens,
        {
          ...fittedPressurePrompt,
          usedTokens: fittedContext.usedTokens,
          compactedMessageCount: params.prePrunedMessages.length + fittedContext.evictedMessages.length
        }
      );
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

  let describedGenerationTokens = params.gen.maxTokens;
  while (fittedContext.maxGenerationTokens !== describedGenerationTokens) {
    describedGenerationTokens = fittedContext.maxGenerationTokens;
    unifiedSystemPrompt = params.buildPrompt(
      !params.hasAppendedRoleToolMessages,
      compactedSummaryUsed,
      describedGenerationTokens,
      contextBudget.effectiveTokens,
      {
        ...fittedPressurePrompt,
        usedTokens: fittedContext.usedTokens,
        compactedMessageCount: params.prePrunedMessages.length + fittedContext.evictedMessages.length
      }
    );
    fittedContext = fitConversationToContext(
      params.normalizedConversation,
      unifiedSystemPrompt,
      params.activeToolSchemas,
      describedGenerationTokens,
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
