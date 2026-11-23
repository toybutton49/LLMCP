import { fetchRuntimeStatus } from '../utils/runtimeTelemetry';
import { AppError } from '../utils/appErrors';
import type { StatusNoticeKind } from './useStatusNotices';

export async function prepareRuntimeContextBudget(
  modelId: string,
  sessionId: string,
  signal: AbortSignal,
  requiresEmbedding: boolean
): Promise<{ effectiveContextTokens: number; notice?: string; noticeKind?: StatusNoticeKind }> {
  const status = await fetchRuntimeStatus(modelId, sessionId, signal, true);
  if (status.router.state !== 'ready') {
    throw new AppError(
      'LLAMA_ROUTER_UNAVAILABLE',
      'Chat',
      status.router.error || "LLMCP's built-in server is not ready.",
      status.router.state === 'starting'
        ? 'Wait for built-in server startup to finish or use Retry built-in server startup in the status banner.'
        : 'Use Retry built-in server startup in the status banner, then try the chat again.'
    );
  }
  if (!status.models?.chat.available) {
    throw new AppError(
      'CHAT_MODEL_UNAVAILABLE',
      'Chat',
      status.models?.chat.error || `Chat model "${modelId || '(none selected)'}" is unavailable.`,
      status.models?.chat.action || 'Scan ./models and select an available chat model in Settings > Model.'
    );
  }
  if (requiresEmbedding && !status.models?.embedding.available) {
    throw new AppError(
      status.models?.embedding.selected ? 'EMBEDDING_MODEL_UNAVAILABLE' : 'EMBEDDING_MODEL_REQUIRED',
      'Chat memory',
      status.models?.embedding.error || 'The required Nomic embedding model is unavailable.',
      status.models?.embedding.action || 'Select or install a Nomic embedding model in Settings > Memory.'
    );
  }
  if (status.offload.state === 'blocked' || status.offload.state === 'error') {
    return {
      effectiveContextTokens: status.model.effectiveContextTokens,
      notice: status.offload.lastError || 'Archived-message indexing is unavailable.',
      noticeKind: 'error'
    };
  }
  if (status.model.pressureAdjusted || status.contextPressure?.pressure === 'high') {
    const usedPct = status.contextPressure?.usedPercent ?? status.offload.thresholdPercent;
    const maxTok = status.model.configuredContextTokens;
    return {
      effectiveContextTokens: status.model.effectiveContextTokens,
      notice: `Context length reached ${usedPct}% of ${maxTok.toLocaleString()} max tokens (>= ${status.offload.thresholdPercent}%). Active prompt budget compacted to ${status.model.effectiveContextTokens.toLocaleString()} tokens; archived-message indexing is ${status.offload.state}.`,
      noticeKind: 'warning'
    };
  }
  return { effectiveContextTokens: status.model.effectiveContextTokens };
}
