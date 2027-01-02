// Prompt Composition, Context Compaction, Arithmetic, and Pure State Mutations
import { evaluateArithmeticPratt, tokenizeWords } from './structuredParsers';
import { extractDiamondMemoryCandidate } from './memory/memoryScanner';
import type { MemoryFactInput, ToolInvocationResult } from './workspaceTypes';
import { composeOctopusTurnInstruction } from './octopusTurnPrompt';

export function mutateMemoryItem(
  memories: MemoryFactInput[],
  id: string,
  updates: Partial<Omit<MemoryFactInput, 'id'>>
): MemoryFactInput[] {
  return memories.map((item) => {
    if (item.id !== id) return item;
    const nextKey = typeof updates.key === 'string' ? updates.key.trim() : item.key;
    const nextFact = typeof updates.fact === 'string' ? updates.fact.trim() : item.fact;
    const nextCategory = updates.category ?? item.category;
    const nextActive = typeof updates.isActive === 'boolean' ? updates.isActive : item.isActive;
    const nextImportance = typeof updates.importance === 'number' ? updates.importance : item.importance;
    const nextTags = Array.isArray(updates.tags) ? updates.tags : item.tags;
    const nextPromptType = updates.promptType ?? item.promptType;
    return {
      ...item,
      key: nextKey || item.key,
      fact: nextFact || item.fact,
      category: nextCategory,
      isActive: nextActive,
      importance: nextImportance,
      tags: nextTags,
      promptType: nextPromptType,
      updatedAt: new Date().toISOString()
    };
  });
}

export function safeEvaluateArithmetic(expr: string): number | null {
  if (!expr || typeof expr !== 'string') return null;
  const normalized = expr.replaceAll('^', '**').replaceAll(',', '');
  let hasOp = false;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%') {
      hasOp = true;
      break;
    }
  }
  if (!hasOp) return null;
  const result = evaluateArithmeticPratt(normalized);
  if (result === null || !Number.isFinite(result)) return null;
  return Number(result.toFixed(6));
}

export function extractMemoryCandidate(
  prompt: string
): Omit<MemoryFactInput, 'id'> | null {
  const diamond = extractDiamondMemoryCandidate(prompt);
  if (diamond) {
    return diamond.candidate;
  }

  const trimmed = (prompt || '').trim();
  if (!trimmed || trimmed.length < 8) return null;
  const lower = trimmed.toLowerCase();

  const hasSignal =
    lower.includes('remember') ||
    lower.includes('always ') ||
    lower.includes('never ') ||
    lower.includes('prefer ') ||
    lower.includes('standard:') ||
    lower.includes('constraint:') ||
    lower.includes('we use ');

  if (!hasSignal) return null;

  let cleanedFact = trimmed;
  const lowerTrimmed = cleanedFact.toLowerCase();
  if (lowerTrimmed.startsWith('please ')) {
    cleanedFact = cleanedFact.slice(7).trim();
  }
  if (cleanedFact.toLowerCase().startsWith('remember ')) {
    cleanedFact = cleanedFact.slice(9).trim();
  }
  if (cleanedFact.toLowerCase().startsWith('that ')) {
    cleanedFact = cleanedFact.slice(5).trim();
  }

  let category: MemoryFactInput['category'] = 'preference';
  if (lower.includes('never ') || lower.includes('must not') || lower.includes('only allow') || lower.includes('constraint')) {
    category = 'constraint';
  } else if (lower.includes('architecture') || lower.includes('database') || lower.includes('schema') || lower.includes('stack')) {
    category = 'architecture';
  } else if (lower.includes('project') || lower.includes('repo') || lower.includes('port')) {
    category = 'project';
  }

  const words = tokenizeWords(cleanedFact, 3).slice(0, 3);
  const key =
    words.length > 0
      ? words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
      : 'Session Rule';

  return {
    key,
    fact: cleanedFact.slice(0, 280),
    category,
    isActive: true,
    importance: category === 'constraint' ? 5 : 3
  };
}

// A saved reply is reference material, not an instruction: it is never injected as a directive.
export function buildReferenceMemoryFromReply(text: string): Omit<MemoryFactInput, 'id'> {
  const flat = text.split('\n').join(' ').split('\r').join(' ').split('\t').join(' ').split(' ').filter(Boolean).join(' ');
  const words = tokenizeWords(flat, 3).slice(0, 3);
  const key =
    words.length > 0
      ? words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
      : 'Chat Insight';
  return {
    key,
    fact: (flat || text).slice(0, 240),
    category: 'reference',
    promptType: 'user',
    isActive: true,
    source: 'manual'
  };
}

/**
 * Deterministically compacts evicted conversation messages when the context window
 * is hot-resized or sliding-window pruned so prior context is preserved without abrupt cutoff.
 */
export function compactEvictedContext(
  evictedMessages: Array<{ role: string; content: string }>,
  maxSummaryChars: number = 900
): string {
  if (!Array.isArray(evictedMessages) || evictedMessages.length === 0) return '';
  const summaryLines: string[] = [];
  let charBudget = Math.max(160, maxSummaryChars);

  for (let i = 0; i < evictedMessages.length; i++) {
    const msg = evictedMessages[i];
    if (!msg || typeof msg.content !== 'string') continue;
    const flat = msg.content
      .split('\n')
      .join(' ')
      .split('\r')
      .join(' ')
      .split(' ')
      .filter(Boolean)
      .join(' ')
      .trim();
    if (!flat) continue;

    const roleTag = msg.role === 'assistant' ? 'Assistant' : 'User';
    const perTurnCap = Math.min(200, Math.max(60, Math.floor(maxSummaryChars / Math.max(2, evictedMessages.length))));
    const snippet = flat.length > perTurnCap ? `${flat.slice(0, perTurnCap)}...` : flat;
    const entry = `- [Turn ${i + 1} ${roleTag}]: ${snippet}`;

    if (entry.length > charBudget && summaryLines.length > 0) {
      break;
    }
    summaryLines.push(entry);
    charBudget -= entry.length;
  }

  return summaryLines.join('\n');
}

export function composeSystemInstruction(params: {
  memories: MemoryFactInput[];
  omittedDirectiveCount?: number;
  toolResults: ToolInvocationResult[];
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  compactedContextSummary?: string;
  probedMemoryContext?: string;
  preparedSystemPrompt?: string;
  currentTime?: Date;
  webSearchEnabled?: boolean;
  responseBudget?: {
    maxGenerationTokens: number;
    reasoningBudgetTokens: number;
    contextWindowTokens?: number;
    activeContextBudgetTokens?: number;
    contextUsedTokens?: number;
    rawContextTokens?: number;
    contextUsedPercent?: number;
    contextThresholdPercent?: number;
    contextPressure?: 'normal' | 'high';
    pressureAdjusted?: boolean;
    compactedMessageCount?: number;
  };
}): string {
  return composeOctopusTurnInstruction({
    sessionId: 'preview',
    modelId: 'preview',
    userPrompt: 'preview',
    memories: params.memories,
    omittedDirectiveCount: params.omittedDirectiveCount,
    toolResults: params.toolResults,
    thinkingEnabled: params.thinkingEnabled,
    reasoningEffort: params.reasoningEffort,
    compactedContextSummary: params.compactedContextSummary,
    probedMemoryContext: params.probedMemoryContext,
    currentTime: params.currentTime,
    webSearchEnabled: params.webSearchEnabled,
    responseBudget: params.responseBudget
  });
}

export function normalizeConversationHistory(
  history: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>,
  maxTurns: number = 10
): Array<{ role: 'user' | 'assistant'; content: string }> {
  return normalizeConversationWithSourceIds(history, maxTurns).messages;
}

export function normalizeConversationWithSourceIds(
  history: Array<{ id?: string; role: 'user' | 'assistant' | 'system'; content: string }>,
  maxTurns: number = 10
): {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  sourceIdsByTurn: Map<object, string[]>;
  hasIncomingIds: boolean;
} {
  const sourceIdsByTurn = new Map<object, string[]>();
  if (!Array.isArray(history) || history.length === 0) {
    return { messages: [], sourceIdsByTurn, hasIncomingIds: false };
  }

  let hasIncomingIds = false;
  const merged: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (const msg of history.slice(-maxTurns * 2)) {
    if (!msg || typeof msg.content !== 'string') continue;
    const trimmed = msg.content.trim();
    if (!trimmed) continue;
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;

    const msgId = typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : '';
    if (msgId) hasIncomingIds = true;

    const last = merged[merged.length - 1];
    if (last && last.role === msg.role) {
      last.content = `${last.content}\n\n${trimmed}`;
      if (msgId) {
        const existingIds = sourceIdsByTurn.get(last) || [];
        existingIds.push(msgId);
        sourceIdsByTurn.set(last, existingIds);
      }
    } else {
      const turn = { role: msg.role, content: trimmed };
      merged.push(turn);
      sourceIdsByTurn.set(turn, msgId ? [msgId] : []);
    }
  }

  while (merged.length > 0 && merged[0].role !== 'user') {
    const dropped = merged.shift();
    if (dropped) sourceIdsByTurn.delete(dropped);
  }
  while (merged.length > maxTurns * 2) {
    const nextUserIndex = merged.findIndex((message, index) => index > 0 && message.role === 'user');
    if (nextUserIndex < 0) break;
    const removed = merged.splice(0, nextUserIndex);
    for (const item of removed) sourceIdsByTurn.delete(item);
  }

  return { messages: merged, sourceIdsByTurn, hasIncomingIds };
}

export function removeOldestConversationTurn<T extends { role?: string }>(
  messages: T[],
  preserveTrailingUser = false
): T[] {
  const firstTurnStart = messages.findIndex((message) => message.role !== 'system');
  if (firstTurnStart < 0) return [];
  const nextUserIndex = messages.findIndex(
    (message, index) => index > firstTurnStart && message.role === 'user'
  );
  if (
    nextUserIndex < 0 &&
    preserveTrailingUser &&
    messages.slice(firstTurnStart).some((message) => message.role === 'user')
  ) {
    return messages;
  }
  const end = nextUserIndex < 0 ? messages.length : nextUserIndex;
  if (end <= firstTurnStart) return [];
  return [...messages.slice(0, firstTurnStart), ...messages.slice(end)];
}

export function stripThinkingTags(text: string): string {
  let clean = String(text || '');
  const tagPairs = [
    { open: '<think>', close: '</think>' },
    { open: '<thought>', close: '</thought>' },
    { open: '<|thought>', close: '<thought|>' },
    { open: '<reasoning>', close: '</reasoning>' },
    { open: '[thinking]', close: '[/thinking]' },
    { open: '[reasoning]', close: '[/reasoning]' }
  ];

  for (const tag of tagPairs) {
    let guard = 0;
    while (clean.length > 0 && guard < 100) {
      guard++;
      const lower = clean.toLowerCase();
      const openIdx = lower.indexOf(tag.open);
      const closeIdx = lower.indexOf(tag.close);

      if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
        clean = clean.slice(closeIdx + tag.close.length);
        continue;
      }

      if (openIdx === -1) break;

      const matchedCloseIdx = lower.indexOf(tag.close, openIdx + tag.open.length);
      if (matchedCloseIdx !== -1) {
        clean = clean.slice(0, openIdx) + clean.slice(matchedCloseIdx + tag.close.length);
      } else {
        clean = clean.slice(0, openIdx);
        break;
      }
    }

    let closeGuard = 0;
    while (clean.length > 0 && closeGuard < 50) {
      closeGuard++;
      const lower = clean.toLowerCase();
      const cIdx = lower.indexOf(tag.close);
      if (cIdx === -1) break;
      clean = clean.slice(0, cIdx) + clean.slice(cIdx + tag.close.length);
    }
  }

  return clean.trim();
}

