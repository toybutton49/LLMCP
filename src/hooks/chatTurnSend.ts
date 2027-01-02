import type { WorkspaceMessage } from '../data/seedData';
import type { ChatImageAttachment } from '../utils/chatImages';

export type ChatSendTurnOptions = {
  forceEnabledPluginIds?: string[];
  forceWebGrounding?: boolean;
  onPrepared?: () => void;
  images?: ChatImageAttachment[];
  historyOverride?: WorkspaceMessage[];
  continueAssistantId?: string;
  continuePrefix?: string;
};

export function selectSendHistory(
  activeMessages: WorkspaceMessage[],
  truncateBeforeMsgId?: string,
  historyOverride?: WorkspaceMessage[]
): WorkspaceMessage[] {
  if (historyOverride) return historyOverride;
  if (!truncateBeforeMsgId) return activeMessages;
  const idx = activeMessages.findIndex((message) => message.id === truncateBeforeMsgId);
  if (idx === -1) return activeMessages;
  return activeMessages.slice(0, idx);
}
