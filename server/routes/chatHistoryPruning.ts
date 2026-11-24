import { removeOldestConversationTurn } from '../../src/utils/promptAndMutations';

export interface ChatHistoryMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export function pruneChatHistory(
  messages: Array<{ id?: string; role?: string; content?: string }>,
  maxHistoryMessages: number,
  maxHistoryChars: number
): { messages: ChatHistoryMessage[]; evictedMessages: ChatHistoryMessage[] } {
  const activeMessages: ChatHistoryMessage[] = messages
    .filter((message) => typeof message.content === 'string' && message.content.trim().length > 0)
    .map((message) => ({
      ...(typeof message.id === 'string' && message.id.trim() ? { id: message.id.trim() } : {}),
      role: message.role === 'assistant' || message.role === 'system' ? message.role : 'user',
      content: String(message.content).trim()
    }));
  const evictedMessages: ChatHistoryMessage[] = [];

  while (
    activeMessages.length > 1 &&
    (activeMessages.length > maxHistoryMessages ||
      activeMessages.reduce((total, message) => total + message.content.length, 0) > maxHistoryChars)
  ) {
    const retainedMessages = removeOldestConversationTurn(activeMessages, true);
    if (retainedMessages.length === activeMessages.length) break;
    const retained = new Set(retainedMessages);
    evictedMessages.push(...activeMessages.filter((message) => !retained.has(message)));
    activeMessages.splice(0, activeMessages.length, ...retainedMessages);
  }

  return { messages: activeMessages, evictedMessages };
}

export function normalizeConversationWithSourceIds(
  history: ChatHistoryMessage[],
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

export function collectRetainedMessageIds(
  fittedMessages: Array<Record<string, unknown>>,
  sourceIdsByTurn: Map<object, string[]>
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const message of fittedMessages) {
    const mapped = sourceIdsByTurn.get(message);
    if (!mapped) continue;
    for (const id of mapped) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

export function appendRoundAnswerText(previousAnswer: string, roundContent: string): string {
  if (!roundContent.trim()) return previousAnswer;
  return previousAnswer ? `${previousAnswer}\n\n${roundContent}` : roundContent;
}
