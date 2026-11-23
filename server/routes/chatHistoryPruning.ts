import { removeOldestConversationTurn } from '../../src/utils/promptAndMutations';

export interface ChatHistoryMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export function pruneChatHistory(
  messages: Array<{ role?: string; content?: string }>,
  maxHistoryMessages: number,
  maxHistoryChars: number
): { messages: ChatHistoryMessage[]; evictedMessages: ChatHistoryMessage[] } {
  const activeMessages: ChatHistoryMessage[] = messages
    .filter((message) => typeof message.content === 'string' && message.content.trim().length > 0)
    .map((message) => ({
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
