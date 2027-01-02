import { GENERATION_DEFAULTS } from '../data/runtimeDefaults';
import type { WorkspaceSession, WorkspaceMessage } from '../data/seedData';
import type { MemoryFactInput } from '../utils/workspaceTypes';
import type { OrchestrateTurnOptions, OrchestrateTurnResult } from '../orchestrators';
import type { StatusNoticeKind } from './useStatusNotices';
import type { ProgrammaticPromptEnvelope } from '../utils/structuredChatEnvelope';

/** Turn options for a chat send; the user's directives travel with every turn so switched-on ones reach the system prompt. */
export function buildOrchestrateTurnOptions(params: {
  rawPrompt: string;
  session: WorkspaceSession;
  enabledPluginIds: string[];
  messages: WorkspaceMessage[];
  memories: MemoryFactInput[];
  maxContextTokens: number;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  repeatPenalty?: number;
  activeModelId: string;
}): OrchestrateTurnOptions {
  return {
    rawPrompt: params.rawPrompt,
    session: { ...params.session, enabledPluginIds: params.enabledPluginIds },
    messages: params.messages,
    memories: params.memories,
    maxContextTokens: params.maxContextTokens,
    temperature: params.temperature,
    topP: params.topP,
    maxTokens: params.maxTokens,
    repeatPenalty: params.repeatPenalty,
    activeProviderId: 'llamacpp',
    activeModelId: params.activeModelId
  };
}

export function buildChatContextPayload(
  turn: OrchestrateTurnResult,
  fullHistory?: Array<{ id?: string; role: 'user' | 'assistant' | 'system'; content: string; images?: Array<{ id: string }> }>,
  userMessageId?: string,
  userImages?: Array<{ id: string }>
) {
  const history = turn.assembledContext.normalizedHistory;
  const sourceHistory: Array<{
    id?: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    imageIds?: string[];
  }> = Array.isArray(fullHistory)
    ? fullHistory
        .filter((msg) =>
          (msg.role === 'user' || msg.role === 'assistant' || msg.role === 'system') &&
          typeof msg.content === 'string' &&
          msg.content.trim().length > 0
        )
        .map((msg) => ({
          ...(typeof msg.id === 'string' && msg.id.trim() ? { id: msg.id.trim() } : {}),
          role: msg.role,
          content: msg.content,
          ...(Array.isArray(msg.images) && msg.images.length > 0
            ? { imageIds: msg.images.map((image) => image.id) }
            : {})
        }))
    : history;
  const trailingImageIds = Array.isArray(userImages) ? userImages.map((image) => image.id) : [];
  return {
    history,
    messages: [
      ...sourceHistory,
      {
        ...(userMessageId ? { id: userMessageId } : {}),
        role: 'user' as const,
        content: turn.resolvedPrompt,
        ...(trailingImageIds.length > 0 ? { imageIds: trailingImageIds } : {})
      }
    ],
    preparedSystemPrompt: turn.assembledContext.composedSystemPrompt
  };
}

export function buildChatStreamRequestBody(params: {
  sessionId: string;
  structuredEnvelope: ProgrammaticPromptEnvelope;
  contextPayload: ReturnType<typeof buildChatContextPayload>;
  prompt: string;
  session: WorkspaceSession;
  modelId: string;
  temperature?: number;
  topP?: number;
  repeatPenalty?: number;
  thinkingBudget?: number;
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  maxTokens: number;
  ttlSeconds: number;
  enabledPluginIds: string[];
  forceWebGrounding: boolean;
  /** Set on a chat's first send so the server names the chat from the first exchange. */
  generateTitle?: boolean;
}) {
  const { session, contextPayload } = params;
  const enabledPluginIds = [...new Set(params.enabledPluginIds)];
  if (JSON.stringify(enabledPluginIds) !== JSON.stringify(params.structuredEnvelope.enabledTools || [])) {
    throw new Error('Enabled tools do not match the structured chat prompt envelope.');
  }
  return {
    sessionId: params.sessionId,
    structuredEnvelope: params.structuredEnvelope,
    ...contextPayload,
    prompt: params.prompt,
    providerId: 'llamacpp',
    model: params.modelId,
    modelId: params.modelId,
    ttlSeconds: params.ttlSeconds,
    temperature: params.temperature ?? session.temperature,
    topP: params.topP,
    repeatPenalty: params.repeatPenalty,
    thinkingBudget: params.thinkingBudget,
    maxTokens: params.maxTokens,
    enableThinking: session.thinkingEnabled ?? params.thinkingEnabled ?? GENERATION_DEFAULTS.thinkingEnabled,
    thinkingEnabled: session.thinkingEnabled ?? params.thinkingEnabled ?? GENERATION_DEFAULTS.thinkingEnabled,
    reasoningEffort: session.reasoningEffort ?? params.reasoningEffort ?? GENERATION_DEFAULTS.reasoningEffort,
    webSearchEnabled: session.webSearchEnabled === true,
    ...(params.forceWebGrounding ? { forceWebGrounding: true } : {}),
    ...(params.generateTitle ? { generateTitle: true } : {})
  };
}

export function normalizeModelTtlSeconds(ttlSeconds: number): number {
  return Math.max(0, Math.min(GENERATION_DEFAULTS.maxModelTtlSeconds, Math.round(ttlSeconds)));
}

export function buildModelLifecyclePreview(
  modelId: string,
  ttlSeconds: number = GENERATION_DEFAULTS.modelTtlSeconds
): string {
  const parsedTtl = Number(ttlSeconds);
  const boundedTtl = normalizeModelTtlSeconds(
    Number.isFinite(parsedTtl) ? parsedTtl : GENERATION_DEFAULTS.modelTtlSeconds
  );
  const raw = String(modelId || '').trim();
  if (!raw) return 'No chat model selected';
  const forbiddenChars = '"\'`;|$><\r\n&';
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    if (!forbiddenChars.includes(raw[i])) cleaned += raw[i];
  }
  const safeModel = cleaned.toLowerCase().endsWith('.gguf') ? cleaned.slice(0, -5) : cleaned;
  return boundedTtl === 0
    ? `${safeModel}: load on demand; unload after response`
    : `${safeModel}: unload after ${boundedTtl}s idle`;
}

export function updateChatMessageContent(
  messages: Record<string, WorkspaceMessage[]>,
  sessionId: string,
  msgId: string,
  content: string
): Record<string, WorkspaceMessage[]> {
  return {
    ...messages,
    [sessionId]: (messages[sessionId] || []).map((msg) =>
      msg.id === msgId ? { ...msg, content } : msg
    )
  };
}

export function buildVerificationPrompt(claim: string): string {
  const query = claim.trim().slice(0, 300);
  return `Verify the factual claims in this statement using live web search and cite authoritative sources with URLs: "${query}"`;
}

export interface UseChatControllerParams {
  activeSession: WorkspaceSession;
  activeMessages: WorkspaceMessage[];
  setMessagesBySession: React.Dispatch<React.SetStateAction<Record<string, WorkspaceMessage[]>>>;
  setSessions: React.Dispatch<React.SetStateAction<WorkspaceSession[]>>;
  setActiveSessionId: (id: string) => void;
  setStatusNotice: (notice: string | null, kind?: StatusNoticeKind) => void;
  activeModelId: string;
  defaultTemperature?: number;
  topP?: number;
  maxTokens?: number;
  repeatPenalty?: number;
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  thinkingBudget?: number;
  modelTtlSeconds?: number;
  memories: MemoryFactInput[];
}

