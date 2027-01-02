import type { LocalDatabaseSchema } from '../db/localDatabase';
import { APP_ENV } from '../config/env';
import { serverLogger } from '../config/logger';
import { MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { MEMORY_PROBE_TOOL_NAME } from '../../src/tools/memoryProbeSystemTool';
import { toAppErrorPayload } from '../../src/utils/appErrors';
import {
  describeMemoryProbeStatus,
  executeModelToolCallOnServer
} from '../routes/chatToolEnricher';

const IDENTITY_RECALL_PATTERN =
  /\b(?:my|the user's|your)\s+(?:name|identity)\b|\bwho am i\b|\bwhat (?:do|did) you call me\b/i;

export function buildAutomaticMemoryQuery(prompt: string): string {
  const clean = String(prompt || '').trim();
  if (!clean) return '';
  if (IDENTITY_RECALL_PATTERN.test(clean)) {
    return `${clean}\nSearch prior conversation statements where the user explicitly identifies their personal name or preferred name, including "my name is ..." and "call me ...". Prefer direct user statements over earlier questions.`;
  }
  return clean;
}

export function hasAutomaticMemoryCandidates(
  localDb: Pick<LocalDatabaseSchema, 'messagesBySession'>,
  currentSessionId: string,
  activeCurrentSessionMessageIds: ReadonlySet<string>
): boolean {
  for (const [sessionId, messages] of Object.entries(localDb.messagesBySession || {})) {
    if (!Array.isArray(messages) || messages.length === 0) continue;
    if (sessionId !== currentSessionId) return true;
    if (messages.some((message, index) =>
      !activeCurrentSessionMessageIds.has(message.id || String(index)))) {
      return true;
    }
  }
  return false;
}

export async function prepareAutomaticMemoryRecall(params: {
  localDb: LocalDatabaseSchema;
  currentSessionId: string;
  prompt: string;
  activeCurrentMessageIds: ReadonlySet<string>;
  runTool: typeof executeModelToolCallOnServer;
  sendEvent: (event: string, data: unknown) => void;
}): Promise<{ success: true; context: string } | { success: false; context: '' }> {
  if (!hasAutomaticMemoryCandidates(
    params.localDb,
    params.currentSessionId,
    params.activeCurrentMessageIds
  )) {
    return { success: true, context: '' };
  }
  const query = buildAutomaticMemoryQuery(params.prompt);
  params.sendEvent('status', {
    phase: 'automatic_memory_retrieval',
    message: 'Searching persistent chat history for context relevant to this prompt...'
  });
  try {
    const recall = await params.runTool(
      MEMORY_PROBE_TOOL_NAME,
      { query, scope: 'all', topK: MEMORY_PROBE_DEFAULTS.automaticTopK },
      params.localDb,
      undefined,
      {
        memoryProbeMaxTokens: Math.min(
          APP_ENV.memoryProbeMaxTokens,
          MEMORY_PROBE_DEFAULTS.automaticMaxTokens
        ),
        currentSessionId: params.currentSessionId,
        activeMessageIds: [...params.activeCurrentMessageIds],
        nextMemoryHandle: 1
      }
    );
    if (recall.memoryProbe?.hits) {
      params.sendEvent('tool', recall);
      serverLogger.info('context', 'memory.recall.automatic', {
        sessionId: params.currentSessionId,
        query: recall.memoryProbe.query,
        searchedRecords: recall.memoryProbe.searchedRecords,
        hits: recall.memoryProbe.hits
      });
    }
    params.sendEvent('status', {
      phase: 'memory_retrieval',
      memoryProbe: recall.memoryProbe,
      message: describeMemoryProbeStatus(recall.memoryProbe || {
        query,
        scope: 'all',
        searchedRecords: 0,
        totalIndexedRecords: 0,
        hits: 0,
        references: []
      })
    });
    return {
      success: true,
      context: recall.memoryProbe?.hits ? recall.outputSummary : ''
    };
  } catch (error) {
    serverLogger.error('context', 'Automatic persistent memory recall failed', error);
    const payload = toAppErrorPayload(error, {
      code: 'INFERENCE_FAILED',
      feature: 'Persistent memory recall',
      action: 'Restore the selected Nomic memory model or repair the vector database, then retry.'
    });
    params.sendEvent('error', {
      ...payload,
      error: `${payload.error} Next step: ${payload.action}`
    });
    return { success: false, context: '' };
  }
}
