// Prompt Composition, Context Compaction, Arithmetic, and Pure State Mutations
import { evaluateArithmeticPratt, tokenizeWords } from './structuredParsers';
import { extractDiamondMemoryCandidate } from './memory/memoryScanner';
import type { MemoryFactInput, ToolInvocationResult } from './workspaceTypes';
import { composeOctopusTurnInstruction } from './octopusTurnPrompt';
import { CONTEXT_SUMMARY_DEFAULTS } from '../data/runtimeDefaults';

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

function flattenSummaryText(text: string): string {
  return text
    .split('\n')
    .join(' ')
    .split('\r')
    .join(' ')
    .split('\t')
    .join(' ')
    .split(' ')
    .filter(Boolean)
    .join(' ')
    .trim();
}

function splitSentenceLikeChunks(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '\n') {
      const piece = flattenSummaryText(text.slice(start, i + 1));
      if (piece) chunks.push(piece);
      start = i + 1;
    }
  }
  const tail = flattenSummaryText(text.slice(start));
  if (tail) chunks.push(tail);
  return chunks;
}

function clipHeadAndTail(text: string, cap: number): string {
  if (text.length <= cap) return text;
  if (cap <= 8) return text.slice(0, Math.max(0, cap));
  const marker = CONTEXT_SUMMARY_DEFAULTS.ellipsis;
  const inner = cap - marker.length;
  if (inner < 4) return text.slice(0, cap);
  const head = Math.ceil(inner / 2);
  const tail = inner - head;
  return `${text.slice(0, head)}${marker}${text.slice(text.length - tail)}`;
}

function compactTurnText(flat: string, chunks: string[], cap: number, preferComplete: boolean): string {
  if (!flat) return '';
  if (flat.length <= cap) return flat;

  const marker = CONTEXT_SUMMARY_DEFAULTS.ellipsis;
  if (chunks.length >= 2) {
    const first = chunks[0];
    const last = chunks[chunks.length - 1];
    if (first !== last) {
      if (preferComplete) {
        let built = first;
        for (let i = 1; i < chunks.length - 1; i++) {
          const next = `${built} ${chunks[i]}`;
          if (`${next}${marker}${last}`.length <= cap) built = next;
          else break;
        }
        const expanded = built === first ? `${first}${marker}${last}` : `${built}${marker}${last}`;
        if (expanded.length <= cap) return expanded;
      } else {
        const combined = `${first}${marker}${last}`;
        if (combined.length <= cap) return combined;
      }

      const room = cap - marker.length;
      if (room > 8) {
        const firstBudget = preferComplete
          ? Math.min(first.length, Math.max(Math.floor(room * 0.55), Math.floor(room / 2)))
          : Math.min(first.length, Math.floor(room / 2));
        const lastBudget = Math.max(1, room - firstBudget);
        const clippedFirst = first.length <= firstBudget ? first : first.slice(0, firstBudget);
        const clippedLast = last.length <= lastBudget ? last : last.slice(last.length - lastBudget);
        const clipped = `${clippedFirst}${marker}${clippedLast}`;
        if (clipped.length <= cap) return clipped;
      }
    }
  }

  return clipHeadAndTail(flat, cap);
}

function joinSummaryLines(lines: string[]): string {
  return lines.join('\n');
}

function fitSummaryToBudget(
  lines: string[],
  isUserFlags: boolean[],
  budget: number
): string {
  const joined = joinSummaryLines(lines);
  if (joined.length <= budget) return joined;

  const keep = lines.map(() => true);
  const render = (): string => {
    const kept: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (keep[i]) kept.push(lines[i]);
    }
    return joinSummaryLines(kept);
  };

  for (let i = lines.length - 2; i >= 1; i--) {
    if (render().length <= budget) break;
    if (!isUserFlags[i]) keep[i] = false;
  }
  for (let i = lines.length - 2; i >= 1; i--) {
    if (render().length <= budget) break;
    if (isUserFlags[i]) keep[i] = false;
  }

  let summary = render();
  if (summary.length > budget) {
    const firstKept = lines.find((_, index) => keep[index]) || lines[0] || '';
    summary = firstKept.length <= budget ? firstKept : clipHeadAndTail(firstKept, budget);
  }
  return summary.length <= budget ? summary : summary.slice(0, budget);
}

/**
 * Deterministically compacts evicted conversation messages when the context window
 * is hot-resized or sliding-window pruned so prior context is preserved without abrupt cutoff.
 */
export function compactEvictedContext(
  evictedMessages: Array<{ role: string; content: string }>,
  maxSummaryChars: number = CONTEXT_SUMMARY_DEFAULTS.maxSummaryChars
): string {
  if (!Array.isArray(evictedMessages) || evictedMessages.length === 0) return '';

  const budget = Math.max(CONTEXT_SUMMARY_DEFAULTS.minSummaryChars, maxSummaryChars);
  const turns: Array<{
    index: number;
    roleTag: string;
    isUser: boolean;
    flat: string;
    chunks: string[];
  }> = [];

  for (let i = 0; i < evictedMessages.length; i++) {
    const msg = evictedMessages[i];
    if (!msg || typeof msg.content !== 'string') continue;
    const flat = flattenSummaryText(msg.content);
    if (!flat) continue;
    const isUser = msg.role !== 'assistant';
    turns.push({
      index: i,
      roleTag: isUser ? 'User' : 'Assistant',
      isUser,
      flat,
      chunks: splitSentenceLikeChunks(msg.content)
    });
  }
  if (turns.length === 0) return '';

  const prefixes = turns.map((turn) => `- [Turn ${turn.index + 1} ${turn.roleTag}]: `);
  let prefixChars = 0;
  for (const prefix of prefixes) prefixChars += prefix.length;
  const newlineChars = Math.max(0, turns.length - 1);
  const contentBudget = Math.max(turns.length * 8, budget - prefixChars - newlineChars);

  let userCount = 0;
  for (const turn of turns) {
    if (turn.isUser) userCount++;
  }
  const assistantCount = turns.length - userCount;
  const weightTotal =
    userCount * CONTEXT_SUMMARY_DEFAULTS.userTurnWeight +
    assistantCount * CONTEXT_SUMMARY_DEFAULTS.assistantTurnWeight;
  const userPool =
    weightTotal > 0
      ? Math.floor((contentBudget * userCount * CONTEXT_SUMMARY_DEFAULTS.userTurnWeight) / weightTotal)
      : 0;
  const assistantPool = Math.max(0, contentBudget - userPool);

  let userCap =
    userCount > 0
      ? Math.min(
          CONTEXT_SUMMARY_DEFAULTS.maxUserTurnChars,
          Math.max(CONTEXT_SUMMARY_DEFAULTS.minUserTurnChars, Math.floor(userPool / userCount))
        )
      : 0;
  let assistantCap =
    assistantCount > 0
      ? Math.min(
          CONTEXT_SUMMARY_DEFAULTS.maxAssistantTurnChars,
          Math.max(CONTEXT_SUMMARY_DEFAULTS.minAssistantTurnChars, Math.floor(assistantPool / Math.max(1, assistantCount)))
        )
      : 0;

  const buildLines = (nextUserCap: number, nextAssistantCap: number): string[] => {
    const lines: string[] = [];
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      const cap = Math.max(8, turn.isUser ? nextUserCap : nextAssistantCap);
      const snippet = compactTurnText(turn.flat, turn.chunks, cap, turn.isUser);
      lines.push(`${prefixes[i]}${snippet}`);
    }
    return lines;
  };

  let lines = buildLines(userCap, assistantCap);
  let summary = joinSummaryLines(lines);
  let guard = 0;
  while (summary.length > budget && guard < 48) {
    guard++;
    if (assistantCount > 0 && assistantCap > 8) {
      assistantCap = Math.max(8, assistantCap - Math.max(8, Math.ceil((summary.length - budget) / assistantCount)));
    } else if (userCount > 0 && userCap > 8) {
      userCap = Math.max(8, userCap - Math.max(8, Math.ceil((summary.length - budget) / userCount)));
    } else {
      break;
    }
    lines = buildLines(userCap, assistantCap);
    summary = joinSummaryLines(lines);
  }

  return fitSummaryToBudget(
    lines,
    turns.map((turn) => turn.isUser),
    budget
  );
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
  history: Array<{ role: 'user' | 'assistant' | 'system'; content: string; imageIds?: string[] }>,
  maxTurns: number = 10
): Array<{ role: 'user' | 'assistant'; content: string; imageIds?: string[] }> {
  return normalizeConversationWithSourceIds(history, maxTurns).messages;
}

export function normalizeConversationWithSourceIds(
  history: Array<{ id?: string; role: 'user' | 'assistant' | 'system'; content: string; imageIds?: string[] }>,
  maxTurns: number = 10
): {
  messages: Array<{ role: 'user' | 'assistant'; content: string; imageIds?: string[] }>;
  sourceIdsByTurn: Map<object, string[]>;
  hasIncomingIds: boolean;
} {
  const sourceIdsByTurn = new Map<object, string[]>();
  if (!Array.isArray(history) || history.length === 0) {
    return { messages: [], sourceIdsByTurn, hasIncomingIds: false };
  }

  let hasIncomingIds = false;
  const merged: Array<{ role: 'user' | 'assistant'; content: string; imageIds?: string[] }> = [];

  for (const msg of history.slice(-maxTurns * 2)) {
    if (!msg || typeof msg.content !== 'string') continue;
    const trimmed = msg.content.trim();
    if (!trimmed) continue;
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;

    const msgId = typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : '';
    if (msgId) hasIncomingIds = true;

    const last = merged[merged.length - 1];
    const incomingImages = Array.isArray(msg.imageIds) ? msg.imageIds.filter((id) => typeof id === 'string' && id.trim()) : [];
    if (last && last.role === msg.role) {
      last.content = `${last.content}\n\n${trimmed}`;
      if (incomingImages.length > 0) last.imageIds = [...(last.imageIds || []), ...incomingImages];
      if (msgId) {
        const existingIds = sourceIdsByTurn.get(last) || [];
        existingIds.push(msgId);
        sourceIdsByTurn.set(last, existingIds);
      }
    } else {
      const turn = incomingImages.length > 0
        ? { role: msg.role, content: trimmed, imageIds: incomingImages }
        : { role: msg.role, content: trimmed };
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

