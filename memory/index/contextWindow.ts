// Shared active-context window estimation. Mirrors the inference-side compaction so
// context meters report the tokens that are actually sent after oldest-first trimming,
// instead of staying pegged once older turns are evicted to the Nomic vector DB.
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS, TELEMETRY_DEFAULTS } from '../data/runtimeDefaults';
import { estimateTokenCount } from './tokens';

/** Number of most recent messages per chat that stay in active prompt context (the rest are archivable). */
export const ACTIVE_CONTEXT_MESSAGES = 39;

export function selectActiveWindowMessageIds(
  messages: Array<{ id?: string; content?: string; tokenCount?: number; role?: string }>,
  maxHistoryTokens?: number,
  maxMessages: number = ACTIVE_CONTEXT_MESSAGES
): string[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const turns: number[][] = [];
  for (let index = 0; index < messages.length; index++) {
    if (messages[index].role === 'user' && turns.length > 0) turns.push([]);
    if (turns.length === 0) turns.push([]);
    turns[turns.length - 1].push(index);
  }

  const selectedTurns: number[][] = [];
  let selectedCount = 0;
  let accumulatedTokens = 0;
  const messageLimit = Math.max(1, Math.round(maxMessages));
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex--) {
    const turn = turns[turnIndex];
    const turnTokens = turn.reduce((sum, index) => {
      const message = messages[index];
      return sum + (typeof message.tokenCount === 'number' && message.tokenCount > 0
        ? message.tokenCount
        : estimateTokenCount(message.content || ''));
    }, 0);
    if (selectedTurns.length > 0 &&
        (selectedCount + turn.length > messageLimit ||
          (typeof maxHistoryTokens === 'number' && Number.isFinite(maxHistoryTokens) &&
            maxHistoryTokens > 0 && accumulatedTokens + turnTokens > maxHistoryTokens))) {
      break;
    }
    selectedTurns.unshift(turn);
    selectedCount += turn.length;
    accumulatedTokens += turnTokens;
  }
  return selectedTurns.flatMap((turn) => turn.map((index) => messages[index].id || String(index)));
}

export interface ActiveWindowMessage {
  id?: string;
  content?: string;
  tokenCount?: number;
}

export interface ActiveWindowUsage {
  rawTokens: number;
  trimmedTokens: number;
  trimmed: boolean;
  activeMessageIds: string[];
}

function messageTokens(message: ActiveWindowMessage): number {
  return typeof message.tokenCount === 'number' && message.tokenCount > 0
    ? message.tokenCount
    : estimateTokenCount(message.content || '');
}

export function estimateActiveWindowUsage(
  messages: ActiveWindowMessage[],
  fixedTokens: number,
  configuredContextTokens: number,
  thresholdPercent: number = TELEMETRY_DEFAULTS.contextPressureThresholdPercent,
  budgetRatio: number = TELEMETRY_DEFAULTS.contextPressureBudgetRatio
): ActiveWindowUsage {
  const safeFixed = Math.max(0, Math.round(Number.isFinite(fixedTokens) ? fixedTokens : 0));
  const maxContextTokens = Math.max(
    HARDWARE_DEFAULTS.minContextSize,
    Math.round(Number.isFinite(configuredContextTokens) ? configuredContextTokens : HARDWARE_DEFAULTS.contextSize)
  );
  const allMessages = Array.isArray(messages) ? messages : [];
  const recentIds = selectActiveWindowMessageIds(allMessages, undefined, ACTIVE_CONTEXT_MESSAGES);
  const recentSet = new Set(recentIds);
  const recent = allMessages.flatMap((message, index) =>
    recentSet.has(message.id || String(index)) ? [{ message, index }] : []
  );
  const rawTokens = safeFixed + recent.reduce((sum, entry) => sum + messageTokens(entry.message), 0);
  if ((rawTokens / maxContextTokens) * 100 < thresholdPercent) {
    return { rawTokens, trimmedTokens: rawTokens, trimmed: false, activeMessageIds: recentIds };
  }
  // >= threshold: the prompt budget compacts to budgetRatio of max context and the
  // oldest turns are evicted first; evicted turns are what the offloader vector-indexes.
  const compactedBudget = Math.min(
    maxContextTokens,
    Math.max(HARDWARE_DEFAULTS.minContextSize, Math.floor((maxContextTokens * budgetRatio) / 256) * 256)
  );
  const historyBudget = Math.max(
    GENERATION_DEFAULTS.minHistoryWindowTokens,
    compactedBudget - safeFixed - GENERATION_DEFAULTS.safetyReserveTokens - GENERATION_DEFAULTS.minGenerationTokens
  );
  const activeMessageIds = selectActiveWindowMessageIds(allMessages, historyBudget, ACTIVE_CONTEXT_MESSAGES);
  const activeSet = new Set(activeMessageIds);
  const trimmedHistoryTokens = recent.reduce((sum, entry) =>
    activeSet.has(entry.message.id || String(entry.index)) ? sum + messageTokens(entry.message) : sum, 0);
  return {
    rawTokens,
    trimmedTokens: safeFixed + trimmedHistoryTokens,
    trimmed: activeMessageIds.length < recent.length,
    activeMessageIds
  };
}
