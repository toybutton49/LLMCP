import { GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { resolveReasoningBudget } from '../../src/utils/reasoningBudget';
import type { NormalizedChatGenerationParams } from './chatRequestHelpers';

export function resolveChatTurnBudget(
  gen: NormalizedChatGenerationParams,
  usedCompletionTokens: number,
  usedReasoningTokens: number,
  toolsRequested: boolean
): {
  remainingGenerationTokens: number;
  remainingReasoningTokens: number;
  roundGenerationTokens: number;
  roundGen: NormalizedChatGenerationParams;
  toolsAllowed: boolean;
} | null {
  const remainingGenerationTokens = gen.maxTokens - usedCompletionTokens;
  if (remainingGenerationTokens <= 0) return null;
  const totalReasoningBudget = resolveReasoningBudget({
    thinkingEnabled: gen.thinkingEnabled,
    reasoningEffort: gen.reasoningEffort,
    thinkingBudget: gen.thinkingBudget,
    maxTokens: gen.maxTokens
  });
  const remainingReasoningTokens = Math.max(0, totalReasoningBudget - usedReasoningTokens);
  let toolsAllowed = toolsRequested;
  let roundGenerationTokens = remainingGenerationTokens;
  if (toolsAllowed) {
    const answerReserve = Math.min(
      GENERATION_DEFAULTS.reasoningAnswerReserveTokens,
      Math.max(
        GENERATION_DEFAULTS.minGenerationTokens,
        Math.floor(remainingGenerationTokens / 4)
      )
    );
    if (remainingGenerationTokens > answerReserve + GENERATION_DEFAULTS.minGenerationTokens) {
      roundGenerationTokens -= answerReserve;
    } else {
      toolsAllowed = false;
    }
  }
  return {
    remainingGenerationTokens,
    remainingReasoningTokens,
    roundGenerationTokens,
    roundGen: {
      ...gen,
      maxTokens: roundGenerationTokens,
      thinkingEnabled: gen.thinkingEnabled && remainingReasoningTokens > 0,
      thinkingBudget: remainingReasoningTokens
    },
    toolsAllowed
  };
}
