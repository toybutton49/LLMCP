import { WorkspaceMessage } from '../data/seedData';
import { estimateTokenCount } from './tokens';
import { ReasoningEffortLevel } from './workspaceTypes';

export interface ProgrammaticPromptEnvelope {
  schemaVersion: '2.0';
  role: 'user';
  sessionId: string;
  modelId: string;
  prompt: string;
  temperature: number;
  thinkingEnabled: boolean;
  reasoningEffort: ReasoningEffortLevel;
  enabledTools?: string[];
  timestamp: string;
}

export interface ProgrammaticResponseEnvelope {
  schemaVersion: '1.0';
  role: 'assistant';
  sessionId: string;
  modelId: string;
  status: 'streaming' | 'completed' | 'aborted' | 'error';
  response: string;
  reasoning: string | null;
  tools: Array<{
    tool: string;
    input: string;
    output: string;
    durationMs: number;
  }>;
  metrics: {
    tokens: number;
    latencyMs: number;
    tokPerSec: number;
  };
  timestamp: string;
}

const promptEnvelopeKeys = [
  'schemaVersion',
  'role',
  'sessionId',
  'modelId',
  'prompt',
  'temperature',
  'thinkingEnabled',
  'reasoningEffort',
  'timestamp'
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

export function parseProgrammaticPromptEnvelope(value: unknown): ProgrammaticPromptEnvelope {
  if (!isRecord(value)) {
    throw new Error('Chat prompt must use the exact structured JSON envelope.');
  }
  const expectedKeys = Object.hasOwn(value, 'enabledTools')
    ? [...promptEnvelopeKeys, 'enabledTools']
    : promptEnvelopeKeys;
  if (!hasExactKeys(value, expectedKeys)) {
    throw new Error('Chat prompt must use the exact structured JSON envelope.');
  }
  if (
    value.schemaVersion !== '2.0' ||
    value.role !== 'user' ||
    typeof value.sessionId !== 'string' || !value.sessionId.trim() ||
    typeof value.modelId !== 'string' || !value.modelId.trim() ||
    typeof value.prompt !== 'string' || !value.prompt.trim() ||
    typeof value.temperature !== 'number' || !Number.isFinite(value.temperature) ||
    value.temperature < 0 || value.temperature > 2 ||
    typeof value.thinkingEnabled !== 'boolean' ||
    (value.reasoningEffort !== 'low' && value.reasoningEffort !== 'medium' && value.reasoningEffort !== 'high') ||
    (value.enabledTools !== undefined &&
      (!Array.isArray(value.enabledTools) || value.enabledTools.length === 0 ||
        !value.enabledTools.every((tool) => typeof tool === 'string' && tool.trim().length > 0))) ||
    typeof value.timestamp !== 'string' ||
    Number.isNaN(Date.parse(value.timestamp)) ||
    new Date(value.timestamp).toISOString() !== value.timestamp
  ) {
    throw new Error('Chat prompt contains invalid values for its structured JSON envelope.');
  }
  return value as unknown as ProgrammaticPromptEnvelope;
}

export function buildProgrammaticPromptEnvelope(params: {
  sessionId: string;
  modelId: string;
  prompt: string;
  temperature?: number;
  thinkingEnabled?: boolean;
  reasoningEffort?: ReasoningEffortLevel;
  enabledTools?: string[];
  timestamp?: string;
}): ProgrammaticPromptEnvelope {
  const sessionId = params.sessionId.trim();
  const modelId = params.modelId.trim();
  const prompt = params.prompt;
  const temperature = params.temperature ?? 0.7;
  const reasoningEffort = params.reasoningEffort ?? 'medium';
  const timestamp = params.timestamp ?? new Date().toISOString();
  if (!sessionId || !modelId || !prompt.trim()) {
    throw new Error('A chat prompt requires a session ID, model ID, and nonempty prompt.');
  }
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new Error('Chat prompt temperature must be between 0 and 2.');
  }
  if (reasoningEffort !== 'low' && reasoningEffort !== 'medium' && reasoningEffort !== 'high') {
    throw new Error('Chat prompt reasoning effort must be low, medium, or high.');
  }
  const enabledTools = Array.isArray(params.enabledTools)
    ? [...new Set(params.enabledTools.map((tool) => tool.trim()).filter(Boolean))]
    : [];
  const envelope: ProgrammaticPromptEnvelope = {
    schemaVersion: '2.0',
    role: 'user',
    sessionId,
    modelId,
    prompt,
    temperature,
    thinkingEnabled: params.thinkingEnabled !== false,
    reasoningEffort,
    timestamp
  };
  if (enabledTools.length > 0) envelope.enabledTools = enabledTools;
  return parseProgrammaticPromptEnvelope(envelope);
}

export function buildProgrammaticResponseEnvelope(params: {
  sessionId: string;
  modelId: string;
  cleanContent: string;
  reasoningContent?: string;
  isStreaming?: boolean;
  toolInvocations?: WorkspaceMessage['toolInvocations'];
  tokenCount?: number;
  latencyMs?: number;
  generationMs?: number;
  timestamp?: string;
}): ProgrammaticResponseEnvelope {
  const cleanResponse = String(params.cleanContent || '');
  const isAborted = cleanResponse.includes('*[Generation stopped by operator]*');
  const isError =
    cleanResponse.startsWith('### Built-in llama.cpp Server Diagnostic') ||
    cleanResponse.startsWith('Local Server Notice:');
  const status: ProgrammaticResponseEnvelope['status'] = params.isStreaming
    ? 'streaming'
    : isAborted
    ? 'aborted'
    : isError
    ? 'error'
    : 'completed';

  const tokens =
    typeof params.tokenCount === 'number' && params.tokenCount > 0
      ? params.tokenCount
      : estimateTokenCount(cleanResponse);
  const latencyMs = typeof params.latencyMs === 'number' ? Math.max(0, params.latencyMs) : 0;
  const generationMs = typeof params.generationMs === 'number' && params.generationMs > 0
    ? params.generationMs
    : latencyMs;
  const tokPerSec =
    generationMs > 0 && tokens > 0 ? Number((tokens / (generationMs / 1000)).toFixed(1)) : 0;

  return {
    schemaVersion: '1.0',
    role: 'assistant',
    sessionId: String(params.sessionId || ''),
    modelId: String(params.modelId || ''),
    status,
    response: cleanResponse,
    reasoning: params.reasoningContent || null,
    tools: (params.toolInvocations || []).map((t) => ({
      tool: t.pluginName || t.pluginId,
      input: t.inputSummary,
      output: t.outputSummary,
      durationMs: t.durationMs
    })),
    metrics: {
      tokens,
      latencyMs,
      tokPerSec
    },
    timestamp: params.timestamp || new Date().toISOString()
  };
}
