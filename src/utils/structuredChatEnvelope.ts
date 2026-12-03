import { WorkspaceMessage } from '../data/seedData';
import { estimateTokenCount } from './tokens';
import { ReasoningEffortLevel } from './workspaceTypes';

export interface ProgrammaticPromptEnvelope {
  readonly schemaVersion: '2.0';
  readonly role: 'user';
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
  readonly schemaVersion: '1.0';
  readonly role: 'assistant';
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

function sealEnvelope<T extends ProgrammaticPromptEnvelope | ProgrammaticResponseEnvelope>(value: T): T {
  Object.defineProperty(value, 'schemaVersion', { writable: false });
  Object.defineProperty(value, 'role', { writable: false });
  return Object.seal(value);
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
  return sealEnvelope<ProgrammaticPromptEnvelope>({
    schemaVersion: value.schemaVersion,
    role: value.role,
    sessionId: value.sessionId,
    modelId: value.modelId,
    prompt: value.prompt,
    temperature: value.temperature,
    thinkingEnabled: value.thinkingEnabled,
    reasoningEffort: value.reasoningEffort,
    timestamp: value.timestamp,
    ...(Array.isArray(value.enabledTools) ? { enabledTools: [...value.enabledTools] } : {})
  });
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
  const parsedTimestamp = params.timestamp ? Date.parse(params.timestamp) : Number.NaN;
  const timestamp = Number.isNaN(parsedTimestamp)
    ? new Date().toISOString()
    : new Date(parsedTimestamp).toISOString();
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

  return parseProgrammaticResponseEnvelope({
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
    timestamp
  });
}

export function parseProgrammaticResponseEnvelope(value: unknown): ProgrammaticResponseEnvelope {
  if (!isRecord(value) || !hasExactKeys(value, [
    'schemaVersion', 'role', 'sessionId', 'modelId', 'status', 'response', 'reasoning', 'tools', 'metrics', 'timestamp'
  ]) || value.schemaVersion !== '1.0' || value.role !== 'assistant' ||
    typeof value.sessionId !== 'string' || typeof value.modelId !== 'string' ||
    (value.status !== 'streaming' && value.status !== 'completed' && value.status !== 'aborted' && value.status !== 'error') ||
    typeof value.response !== 'string' || (value.reasoning !== null && typeof value.reasoning !== 'string') ||
    !Array.isArray(value.tools) || !isRecord(value.metrics) ||
    typeof value.timestamp !== 'string' || Number.isNaN(Date.parse(value.timestamp)) ||
    new Date(value.timestamp).toISOString() !== value.timestamp) {
    throw new Error('Chat response must use the exact structured JSON envelope.');
  }
  const validMetric = (metric: unknown): metric is number => typeof metric === 'number' && Number.isFinite(metric) && metric >= 0;
  if (!hasExactKeys(value.metrics, ['tokens', 'latencyMs', 'tokPerSec']) ||
    !validMetric(value.metrics.tokens) || !validMetric(value.metrics.latencyMs) || !validMetric(value.metrics.tokPerSec)) {
    throw new Error('Chat response contains invalid metrics.');
  }
  const tools: ProgrammaticResponseEnvelope['tools'] = [];
  for (const tool of value.tools) {
    if (!isRecord(tool) || !hasExactKeys(tool, ['tool', 'input', 'output', 'durationMs']) ||
      typeof tool.tool !== 'string' || typeof tool.input !== 'string' || typeof tool.output !== 'string' ||
      typeof tool.durationMs !== 'number' || !Number.isFinite(tool.durationMs) || tool.durationMs < 0) {
      throw new Error('Chat response contains an invalid tool result.');
    }
    tools.push(Object.seal({ tool: tool.tool, input: tool.input, output: tool.output, durationMs: tool.durationMs }));
  }
  return sealEnvelope<ProgrammaticResponseEnvelope>({
    schemaVersion: value.schemaVersion, role: value.role, sessionId: value.sessionId, modelId: value.modelId,
    status: value.status, response: value.response, reasoning: value.reasoning, tools,
    metrics: Object.seal({ tokens: value.metrics.tokens, latencyMs: value.metrics.latencyMs, tokPerSec: value.metrics.tokPerSec }),
    timestamp: value.timestamp
  });
}
