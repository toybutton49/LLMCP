import { GENERATION_DEFAULTS, VISION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { estimateTokenCount } from '../../src/utils/tokens';
import { isChatImageId } from '../../src/utils/chatImages';
import { removeOldestConversationTurn } from '../../src/utils/promptAndMutations';

export interface BudgetedChatMessage {
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

export interface FittedContext {
  messages: BudgetedChatMessage[];
  evictedMessages: BudgetedChatMessage[];
  usedTokens: number;
  prunedCount: number;
  maxGenerationTokens: number;
  /** Room left for model output before the configured response limit is applied. */
  availableGenerationTokens: number;
}

export function fitConversationToContext(
  messages: BudgetedChatMessage[],
  systemPrompt: string,
  toolSchemas: unknown,
  generationTokens: number,
  budgetTokens: number,
  calibrationScale = 1
): FittedContext {
  const safeScale = Number.isFinite(calibrationScale) && calibrationScale > 0 ? calibrationScale : 1;
  const scaledTokens = (raw: number) => (raw > 0 ? Math.max(1, Math.round(raw * safeScale)) : 0);
  const activeMessages = [...messages];
  const evictedMessages: BudgetedChatMessage[] = [];
  const fixedTokens = scaledTokens(
    estimateTokenCount(systemPrompt) + estimateTokenCount(JSON.stringify(toolSchemas))
  );
  const safetyReserve = GENERATION_DEFAULTS.safetyReserveTokens;
  const minimumGenerationTokens = Math.min(GENERATION_DEFAULTS.minGenerationTokens, generationTokens);
  const historyTokenCount = () => activeMessages.reduce((sum, message) => {
    const imageCount = Array.isArray(message.imageIds) ? message.imageIds.filter(isChatImageId).length : 0;
    return sum + scaledTokens(
      estimateTokenCount(JSON.stringify(message)) +
      imageCount * VISION_DEFAULTS.imageTokenEstimate
    );
  }, 0);
  let prunedCount = 0;
  const pruneOldestTurn = () => {
    const retainedMessages = removeOldestConversationTurn(activeMessages, true);
    if (retainedMessages.length === activeMessages.length) return false;
    const retained = new Set(retainedMessages);
    const removed = activeMessages.filter((message) => !retained.has(message));
    evictedMessages.push(...removed);
    prunedCount += removed.length;
    activeMessages.splice(0, activeMessages.length, ...retainedMessages);
    return removed.length > 0;
  };
  // Archive oldest turns until the configured response length fits; only the newest turn may force a shorter reply.
  while (activeMessages.length > 1 &&
      fixedTokens + safetyReserve + generationTokens + historyTokenCount() > budgetTokens) {
    if (!pruneOldestTurn()) break;
  }
  const historyTokens = historyTokenCount();
  const availableGenerationTokens = Math.max(0, budgetTokens - fixedTokens - safetyReserve - historyTokens);
  const maxGenerationTokens = Math.min(generationTokens, availableGenerationTokens);
  if (maxGenerationTokens < minimumGenerationTokens) {
    throw new Error(`The system prompt and minimum response headroom exceed the effective ${budgetTokens}-token context budget.`);
  }
  return {
    messages: activeMessages,
    evictedMessages,
    usedTokens: fixedTokens + historyTokens,
    prunedCount,
    maxGenerationTokens,
    availableGenerationTokens
  };
}

/**
 * Token allowance for one memory_probe result. The probe may use whatever the follow-up answer does not need;
 * when the context cannot hold both at full size, they split the remaining room evenly.
 */
export function memoryProbeTokenBudget(params: {
  availableGenerationTokens: number;
  answerTokens: number;
  configuredMaxTokens: number;
}): number {
  const available = Math.max(0, params.availableGenerationTokens);
  const afterAnswer = available - Math.max(0, params.answerTokens);
  const evenShare = Math.floor(available / 2);
  return Math.max(1, Math.min(params.configuredMaxTokens, Math.max(afterAnswer, evenShare)));
}

/** Probe limit for the current tool round, in uncalibrated estimate tokens as used by the retrieval formatter. */
export function memoryProbeLimitForRound(params: {
  fitted: FittedContext;
  roundMessages: BudgetedChatMessage[];
  answerTokens: number;
  configuredMaxTokens: number;
  calibrationScale: number;
}): number {
  const scale = Number.isFinite(params.calibrationScale) && params.calibrationScale > 0 ? params.calibrationScale : 1;
  const roundTokens = Math.round(params.roundMessages.reduce(
    (sum, message) => sum + estimateTokenCount(JSON.stringify(message)), 0) * scale);
  let retained = params.fitted.messages;
  while (retained.length > 1) {
    const next = removeOldestConversationTurn(retained, true);
    if (next.length === retained.length) break;
    retained = next;
  }
  const retainedSet = new Set(retained);
  const reclaimableTokens = Math.round(params.fitted.messages.reduce((sum, message) =>
    sum + (retainedSet.has(message) ? 0 : estimateTokenCount(JSON.stringify(message))), 0) * scale);
  // The next tool round can archive older turns instead of starving the requested evidence.
  const calibratedLimit = memoryProbeTokenBudget({
    availableGenerationTokens: params.fitted.availableGenerationTokens + reclaimableTokens - roundTokens,
    answerTokens: params.answerTokens,
    configuredMaxTokens: Math.round(params.configuredMaxTokens * scale)
  });
  return Math.max(1, Math.floor(calibratedLimit / scale));
}

/** Archived turns stay reachable through memory_probe, so their summary only uses room the answer does not need. */
export function canAffordContextSummary(params: {
  fitted: FittedContext;
  summaryTokens: number;
  answerTokens: number;
}): boolean {
  const summaryOverheadTokens = 40;
  return params.summaryTokens > 0 &&
    params.summaryTokens + summaryOverheadTokens <= params.fitted.availableGenerationTokens - params.answerTokens;
}