import type { LocalDatabaseSchema } from '../db/localDatabase';
import { stripThinkingTags } from '../../src/utils/promptAndMutations';
import { isChatImageId, type ChatImageAttachment } from '../../src/utils/chatImages';
import { GENERATION_CONNECTION_CLOSED_NOTE } from '../../src/utils/chatInterrupted';
import { serverLogger } from '../config/logger';

type ChatMessage = {
  id?: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  imageIds?: string[];
};

function attachmentsFromImageIds(imageIds: string[] | undefined): ChatImageAttachment[] {
  if (!imageIds || imageIds.length === 0) return [];
  const images: ChatImageAttachment[] = [];
  for (const id of imageIds) {
    if (!isChatImageId(id)) continue;
    images.push({
      id,
      mimeType: 'image/jpeg',
      fileName: 'image.jpg',
      width: 1,
      height: 1
    });
  }
  return images;
}

export function persistInterruptedChatReply(options: {
  getLocalDb: () => LocalDatabaseSchema;
  persistDb: (database: LocalDatabaseSchema) => void;
  sessionId: string;
  modelId: string;
  startMs: number;
  recoveryMessageId: string;
  recoveryText: string;
  messages: ChatMessage[];
}): void {
  const cleanRecovery = options.recoveryText.trim();
  if (!cleanRecovery) return;
  const currentDb = options.getLocalDb();
  const existing = currentDb.messagesBySession[options.sessionId] || [];
  const existingById = new Map(existing.filter((message) => message.id).map((message) => [message.id, message]));
  const sourceMessages = options.messages.map((message, index) => {
    const id = message.id || `recovered_${options.sessionId}_${index}`;
    const prior = existingById.get(id);
    const images = prior?.images && prior.images.length > 0
      ? prior.images
      : attachmentsFromImageIds(message.imageIds);
    return {
      ...(prior || {}),
      id,
      sessionId: options.sessionId,
      role: message.role,
      content: message.content,
      ...(images.length > 0 ? { images } : {}),
      createdAt: prior?.createdAt || new Date(options.startMs).toISOString()
    };
  });
  const visibleRecovery = stripThinkingTags(cleanRecovery).trim();
  const reasoningStart = cleanRecovery.indexOf('<think>');
  const reasoningEnd = cleanRecovery.indexOf('</think>', reasoningStart + 7);
  const reasoningContent = reasoningStart >= 0
    ? cleanRecovery.slice(
        reasoningStart + 7,
        reasoningEnd >= 0 ? reasoningEnd : cleanRecovery.length
      ).trim()
    : '';
  currentDb.messagesBySession[options.sessionId] = [
    ...sourceMessages,
    {
      id: options.recoveryMessageId,
      sessionId: options.sessionId,
      role: 'assistant' as const,
      content: `${visibleRecovery ? `${visibleRecovery}\n\n` : ''}${GENERATION_CONNECTION_CLOSED_NOTE}`,
      ...(reasoningContent ? { reasoningContent } : {}),
      modelId: options.modelId,
      createdAt: new Date().toISOString(),
      tokenCount: Math.max(1, Math.round(cleanRecovery.length / 4))
    }
  ].filter((message, index, all) =>
    all.findIndex((candidate) => candidate.id === message.id) === index
  );
  currentDb.sessions = currentDb.sessions.map((session) =>
    session.id === options.sessionId
      ? {
          ...session,
          messageCount: currentDb.messagesBySession[options.sessionId].length,
          updatedAt: new Date().toISOString()
        }
      : session
  );
  options.persistDb(currentDb);
  serverLogger.warn('inference', 'chat.stream.interrupted_reply_preserved', {
    sessionId: options.sessionId,
    modelId: options.modelId,
    messageId: options.recoveryMessageId,
    characterCount: cleanRecovery.length,
    priorMessageCount: existing.length
  });
}
