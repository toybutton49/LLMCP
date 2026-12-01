import { removeOldestConversationTurn } from '../../src/utils/promptAndMutations';
export { normalizeConversationWithSourceIds } from '../../src/utils/promptAndMutations';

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
