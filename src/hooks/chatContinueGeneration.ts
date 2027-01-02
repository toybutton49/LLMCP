import type { WorkspaceMessage } from '../data/seedData';
import {
  isInterruptedAssistantMessage,
  stripInterruptionNote
} from '../utils/chatInterrupted';

export const CONTINUE_GENERATION_PROMPT =
  'Continue the previous reply from where it stopped. Do not repeat text already written.';

export type ContinueInterruptedTurn = {
  history: WorkspaceMessage[];
  prompt: string;
  assistantId: string;
  partialText: string;
};

/**
 * Rebuild history for a continue turn: keep the last user message, replace the
 * interrupted assistant reply with the partial text (note stripped), and ask
 * the model to continue without repeating what was already written.
 */
export function continueInterruptedTurn(
  messages: WorkspaceMessage[]
): ContinueInterruptedTurn | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const last = messages[messages.length - 1];
  if (!isInterruptedAssistantMessage(last)) return null;

  const partialText = stripInterruptionNote(last.content || '');
  const history = messages.slice(0, -1);
  history.push({
    ...last,
    content: partialText
  });

  return {
    history,
    prompt: CONTINUE_GENERATION_PROMPT,
    assistantId: last.id,
    partialText
  };
}

export function mergeContinueReply(prefix: string, continuation: string): string {
  const head = (prefix || '').trim();
  const tail = (continuation || '').trim();
  if (!head) return tail;
  if (!tail) return head;
  if (tail.startsWith(head)) return tail;
  return `${head}\n${tail}`;
}

export function historyWithoutMessage(
  history: WorkspaceMessage[],
  messageId: string
): WorkspaceMessage[] {
  return history.filter((message) => message.id !== messageId);
}
