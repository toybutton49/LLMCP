import { MEMORY_DIRECTIVE_DEFAULTS } from '../../data/runtimeDefaults';
import { estimateTokenCount } from '../tokens';
import type { MemoryFactInput } from '../workspaceTypes';

export interface DirectiveSelection {
  selected: MemoryFactInput[];
  omittedCount: number;
  tokens: number;
}

export function directivePromptLine(memory: MemoryFactInput): string {
  return `- [${memory.category.toUpperCase()}] ${memory.key}: ${memory.fact}`;
}

export function isPromptDirective(memory: MemoryFactInput): boolean {
  return memory.isActive && memory.category !== 'reference';
}

/**
 * Every active directive applies to every chat. When they outgrow the prompt budget, the most
 * important (then most recently updated) are injected and the rest stay reachable through memory_probe.
 * Reference memories (saved replies) are only reachable through memory_probe.
 */
export function selectPromptDirectives(
  memories: MemoryFactInput[],
  budgetTokens: number = MEMORY_DIRECTIVE_DEFAULTS.promptTokenBudget
): DirectiveSelection {
  const active = memories.filter(isPromptDirective);
  const importance = (memory: MemoryFactInput) =>
    typeof memory.importance === 'number' ? memory.importance : MEMORY_DIRECTIVE_DEFAULTS.defaultImportance;
  const ranked = [...active].sort((a, b) =>
    importance(b) - importance(a) ||
    String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
  );
  const selected: MemoryFactInput[] = [];
  let tokens = 0;
  for (const memory of ranked) {
    const cost = estimateTokenCount(directivePromptLine(memory));
    if (selected.length > 0 && tokens + cost > budgetTokens) continue;
    selected.push(memory);
    tokens += cost;
  }
  return { selected, omittedCount: active.length - selected.length, tokens };
}
