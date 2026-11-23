import { createHash } from 'node:crypto';
import type { VectorDbRecord, VectorRecordOriginRole, VectorRecordType } from './octoVectorTypes';

export const ORIGIN_SCORE_MULTIPLIERS: Record<VectorRecordOriginRole, number> = {
  persistent_rule: 1.25,
  user: 1.15,
  tool_verified: 1.10,
  assistant_synthesis: 0.70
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

export function isConversationSourceActive(sourceKey: string, activeKeys: ReadonlySet<string>): boolean {
  const chunkMarker = sourceKey.lastIndexOf(':chunk:');
  return activeKeys.has(chunkMarker < 0 ? sourceKey : sourceKey.slice(0, chunkMarker));
}

export function filterSupersededConversationChunks(records: VectorDbRecord[]): VectorDbRecord[] {
  const currentSources = new Set(records
    .filter((record) => record.recordType === 'conversation_turn' && record.sourceActive)
    .map((record) => record.sourceKey));
  return records.filter((record) => record.recordType !== 'conversation_turn' ||
    record.sourceActive !== false || !isConversationSourceActive(record.sourceKey, currentSources));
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
