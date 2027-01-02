import { createHash } from 'node:crypto';
import type { VectorDbRecord, VectorRecordOriginRole, VectorRecordType } from './octoVectorTypes';
import { collapseWhitespace } from '../structuredParsers';

// Origin weights break ties between similar records; they must not override a clearly better
// semantic match, or archived answers lose to the questions that asked for them. Memory recall
// answers restate earlier records (and any mistakes in them), so they rank below the originals.
export const ORIGIN_SCORE_MULTIPLIERS: Record<VectorRecordOriginRole, number> = {
  persistent_rule: 1.25,
  user: 1.10,
  tool_verified: 1.05,
  assistant_synthesis: 0.95,
  memory_recall: 0.85
};

export function isPrunedOrAbortedTurnText(rawText: string): boolean {
  if (!rawText || typeof rawText !== 'string') return true;
  const trimmed = rawText.trim();
  if (!trimmed) return true;
  if (trimmed.includes('*[Generation stopped by operator]*')) return true;
  if (trimmed.startsWith('### Built-in llama.cpp Server Diagnostic')) return true;
  if (trimmed.startsWith('Local Server Notice:')) return true;
  return false;
}

export function isLowValueAssistantTurn(rawText: string): boolean {
  const normalized = collapseWhitespace(rawText).toLowerCase();
  if (!normalized || normalized.length < 24) return true;
  const genericOpeners = [
    'please tell me more',
    'tell me more',
    'could you provide more',
    'can you provide more',
    'what would you like',
    'would you like me',
    'let me know if',
    'happy to help',
    'i can help with that'
  ];
  return genericOpeners.some((phrase) => normalized === phrase || normalized.startsWith(`${phrase}.`));
}

export function isConversationSourceActive(sourceKey: string, activeKeys: ReadonlySet<string>): boolean {
  const chunkMarker = sourceKey.lastIndexOf(':chunk:');
  return activeKeys.has(chunkMarker < 0 ? sourceKey : sourceKey.slice(0, chunkMarker));
}

export function conversationSessionIdFromRecord(
  record: Pick<VectorDbRecord, 'sessionId' | 'sourceKey'>
): string | undefined {
  if (typeof record.sessionId === 'string' && record.sessionId) return record.sessionId;
  const sourceKey = record.sourceKey;
  const prefix = sourceKey.startsWith('turn:') ? 'turn:' : sourceKey.startsWith('tool:') ? 'tool:' : '';
  if (!prefix) return undefined;
  const rest = sourceKey.slice(prefix.length);
  const colon = rest.indexOf(':');
  return colon < 0 ? rest : rest.slice(0, colon);
}

export function conversationChatStillPresent(
  record: Pick<VectorDbRecord, 'sessionId' | 'sourceKey'>,
  params: {
    sessions?: Array<{ id: string }>;
    messagesBySession?: Record<string, unknown>;
  }
): boolean {
  const sessionId = conversationSessionIdFromRecord(record);
  if (!sessionId) return false;
  if (params.messagesBySession && Object.prototype.hasOwnProperty.call(params.messagesBySession, sessionId)) {
    return true;
  }
  return Boolean(params.sessions?.some((session) => session.id === sessionId));
}

export function filterSupersededConversationChunks(records: VectorDbRecord[]): VectorDbRecord[] {
  return records.filter((record) => record.recordType !== 'conversation_turn' || record.sourceActive);
}

export function resolveOriginRole(
  recordType: VectorRecordType,
  role?: 'user' | 'assistant' | 'tool',
  explicitOrigin?: VectorRecordOriginRole
): VectorRecordOriginRole {
  if (explicitOrigin && ORIGIN_SCORE_MULTIPLIERS[explicitOrigin]) {
    return explicitOrigin;
  }
  if (recordType === 'memory_directive') return 'persistent_rule';
  if (role === 'tool') return 'tool_verified';
  if (role === 'assistant') return 'assistant_synthesis';
  return 'user';
}

export function getNeuralEmbeddingHash(
  record: Pick<VectorDbRecord, 'title' | 'originRole' | 'text'>
): string {
  return createHash('sha256')
    .update(`${record.title} (${record.originRole}): ${record.text}`)
    .digest('hex');
}
