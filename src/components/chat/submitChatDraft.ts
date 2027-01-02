import type { MemoryFactInput } from '../../utils/workspaceTypes';
import type { WorkspaceMessage } from '../../data/seedData';
import type { ChatImageAttachment } from '../../utils/chatImages';
import { resolveDirectiveCommand } from '../../utils/memory/directiveCommand';

export type DraftSender = (
  prompt: string,
  truncateBeforeMsgId?: string,
  options?: { onPrepared?: () => void; images?: ChatImageAttachment[] }
) => Promise<void>;

export interface DirectiveSink {
  sessionId: string;
  messages: WorkspaceMessage[];
  save: (directive: Omit<MemoryFactInput, 'id'>) => void;
}

/**
 * Sends a chat draft to the model, except "/directive" commands, which are saved to memory
 * without starting a model turn.
 */
export async function submitChatDraft(
  prompt: string,
  send: DraftSender,
  onPrepared: () => void,
  directives?: DirectiveSink,
  images?: ChatImageAttachment[]
): Promise<'sent' | 'directive'> {
  if (directives) {
    const directive = resolveDirectiveCommand(prompt, directives.messages, directives.sessionId);
    if (directive) {
      directives.save(directive);
      onPrepared();
      return 'directive';
    }
  }
  await send(prompt, undefined, { onPrepared, images });
  return 'sent';
}
