import { GENERATION_DEFAULTS } from '../data/runtimeDefaults';

export type ReasoningEffort = 'low' | 'medium' | 'high';

/**
 * Reasoning tokens count toward llama.cpp's max_tokens, so the per-request
 * reasoning budget is capped by the selected effort and always leaves room
 * for the visible answer. Shared by the server request builder and Settings UI.
 */
export function resolveReasoningBudget(params: {
  thinkingEnabled: boolean;
  reasoningEffort: ReasoningEffort;
  thinkingBudget?: number;
  maxTokens: number;
}): number {
  if (!params.thinkingEnabled) return 0;
  const maxTokens = Math.max(1, Math.floor(params.maxTokens));
  const answerReserve = Math.min(
    GENERATION_DEFAULTS.reasoningAnswerReserveTokens,
    Math.floor(maxTokens / 2)
  );
  const effortRatio = GENERATION_DEFAULTS.reasoningEffortRatios[params.reasoningEffort];
  const effortCap = Math.min(maxTokens - answerReserve, Math.floor(maxTokens * effortRatio));
  const requested =
    typeof params.thinkingBudget === 'number' && Number.isFinite(params.thinkingBudget) && params.thinkingBudget > 0
      ? Math.floor(params.thinkingBudget)
      : GENERATION_DEFAULTS.thinkingBudget;
  return Math.max(1, Math.min(requested, effortCap));
}
