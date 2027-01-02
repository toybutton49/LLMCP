// Builds the verbose chat debug bundle downloaded from the chat header.

import type { WorkspaceMessage, WorkspaceSession } from '../data/seedData';
import { buildRuntimeToolSchemas } from '../tools';
import { MEMORY_PROBE_TOOL_SCHEMA } from '../tools/memoryProbeSystemTool';
import { orchestrator, type PipelineTrace } from '../orchestrators';
import { fetchRuntimeStatus } from './runtimeTelemetry';
import type { MemoryFactInput, ToolInvocationResult } from './workspaceTypes';

async function fetchDebugJson(url: string, label: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, { cache: 'no-store' });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${label} returned an invalid JSON response (${response.status}).`);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`${label} returned an invalid JSON payload (${response.status}).`);
  }
  const record = payload as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(`${label} failed (${response.status}): ${typeof record.error === 'string' ? record.error : 'Unknown server error'}`);
  }
  return record;
}

export function chatExportSlug(title: string): string {
  const rawTitle = (title || 'chat').toLowerCase();
  let slug = '';
  for (let i = 0; i < rawTitle.length && slug.length < 36; i++) {
    const code = rawTitle.charCodeAt(i);
    const isAlphaNum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (isAlphaNum) slug += rawTitle[i];
    else if (slug.length > 0 && slug[slug.length - 1] !== '-') slug += '-';
  }
  while (slug.endsWith('-')) slug = slug.slice(0, -1);
  return slug || 'session';
}

export async function downloadChatDebugBundle(params: {
  session: WorkspaceSession;
  messages: WorkspaceMessage[];
  memories: MemoryFactInput[];
  activeModelId: string;
  thinkingEnabled: boolean;
  reasoningEffort: 'low' | 'medium' | 'high';
  contextWindowUsage: { usedTokens: number; trimmed: boolean };
  maxContextTokens: number;
  isStreaming: boolean;
  streamingStatus?: string;
  streamingText: string;
  liveToolResults: ToolInvocationResult[];
  liveMemoryProbes: unknown[];
}): Promise<void> {
  const {
    session, messages, memories, activeModelId, thinkingEnabled, reasoningEffort,
    contextWindowUsage, maxContextTokens, isStreaming, streamingStatus, streamingText,
    liveToolResults, liveMemoryProbes
  } = params;
  await orchestrator.whenTracesPersisted();
  const [runtimeSnapshot, traceSnapshot, logSnapshot] = await Promise.all([
    fetchRuntimeStatus(session.modelId || activeModelId, session.id, undefined, true),
    fetchDebugJson('/api/traces', 'Trace history'),
    fetchDebugJson('/api/logs?limit=300', 'Server runtime logs')
  ]);
  const slug = chatExportSlug(session.title);
  const transcriptLines: string[] = [
    `# LLMCP Chat Debug Transcript: ${session.title}`,
    `- Session ID: ${session.id}`,
    `- Active Model: ${session.modelId || activeModelId || 'auto'}`,
    `- Temperature: ${session.temperature}`,
    `- Thinking Enabled: ${session.thinkingEnabled ?? thinkingEnabled} (${session.reasoningEffort ?? reasoningEffort})`,
    `- Built-in Tools: memory_probe, system_context, precision_calculator${session.webSearchEnabled === true ? ', web_search' : ''}`,
    `- Optional Tool Overrides: ${(session.enabledPluginIds || []).join(', ') || 'none'}`,
    ''
  ];

  for (const msg of messages) {
    transcriptLines.push(`## [${msg.role.toUpperCase()}] (${msg.createdAt})`);
    if (msg.reasoningContent) {
      transcriptLines.push(`### Thinking Trace\n\`\`\`text\n${msg.reasoningContent}\n\`\`\``);
    }
    if (msg.toolInvocations && msg.toolInvocations.length > 0) {
      for (const tool of msg.toolInvocations) {
        transcriptLines.push(
          `### Tool Call: ${tool.pluginName} (${tool.pluginId}) - ${tool.durationMs}ms\n- Input: ${tool.inputSummary}\n- Output:\n\`\`\`text\n${tool.outputSummary}\n\`\`\``
        );
      }
    }
    if (msg.memoryProbes && msg.memoryProbes.length > 0) {
      for (const probe of msg.memoryProbes) {
        transcriptLines.push(
          `### Memory Probe: "${probe.query}"\n- Scope: ${probe.scope}${probe.requestedScope ? ` (requested ${probe.requestedScope})` : ''}\n- Search: ${probe.hits} hit(s) across ${probe.searchedRecords} of ${probe.totalIndexedRecords} records${probe.references?.length ? `\n- References: ${probe.references.map((reference) => `${reference.handle} -> ${reference.cuid} (${reference.title})`).join('; ')}` : ''}`
        );
      }
    }
    transcriptLines.push(msg.content || '');
    transcriptLines.push('');
  }

  const serverTraces = (
    Array.isArray(traceSnapshot.traces) ? traceSnapshot.traces : []
  ) as PipelineTrace[];
  const clientTraces = orchestrator.getTraceHistory();
  const traceById = new Map(clientTraces.map((trace) => [trace.id, trace]));
  for (const trace of serverTraces) {
    if (trace && typeof trace.id === 'string') traceById.set(trace.id, trace);
  }
  const sessionTraces = [...traceById.values()].filter((trace) => trace.sessionId === session.id);
  const clientLogs = orchestrator.loggingOrchestrator.getEntries();

  const debugBundle = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    purpose: 'LLMCP verbose chat, application, AI, and runtime debug export',
    application: {
      location: window.location.href,
      userAgent: navigator.userAgent,
      language: navigator.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      visibilityState: document.visibilityState
    },
    session: {
      id: session.id,
      title: session.title,
      modelId: session.modelId || activeModelId,
      providerId: 'llamacpp',
      temperature: session.temperature,
      thinkingEnabled: session.thinkingEnabled ?? thinkingEnabled,
      reasoningEffort: session.reasoningEffort ?? reasoningEffort,
      enabledPluginIds: session.enabledPluginIds,
      webSearchEnabled: session.webSearchEnabled === true,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt
    },
    summary: {
      messageCount: messages.length,
      userMessages: messages.filter((m) => m.role === 'user').length,
      assistantMessages: messages.filter((m) => m.role === 'assistant').length,
      totalTokens: messages.reduce((sum, m) => sum + (m.tokenCount || 0), 0),
      totalToolCalls: messages.reduce(
        (sum, m) => sum + (m.toolInvocations?.length || 0) + (m.memoryProbeCount || 0),
        0
      ),
      memoryProbeCalls: messages.reduce(
        (sum, message) => sum + (message.memoryProbeCount || 0),
        0
      ),
      pipelineTraceCount: sessionTraces.length,
      activeMemoryFacts: memories.filter((memory) => memory.isActive).length
    },
    transcriptMarkdown: transcriptLines.join('\n'),
    messages,
    memoryContext: {
      activeFacts: memories.filter((memory) => memory.isActive),
      runtimeTools: buildRuntimeToolSchemas(session.webSearchEnabled === true),
      memoryProbeSchema: MEMORY_PROBE_TOOL_SCHEMA
    },
    currentContext: {
      ...contextWindowUsage,
      maxContextTokens,
      runtimeStatus: runtimeSnapshot
    },
    currentGeneration: {
      isStreaming,
      streamingStatus,
      streamingText,
      liveToolResults,
      liveMemoryProbes
    },
    pipelineTraces: sessionTraces,
    runtime: runtimeSnapshot,
    logs: {
      client: clientLogs,
      server: Array.isArray(logSnapshot?.logs) ? logSnapshot.logs : []
    }
  };

  const jsonString = JSON.stringify(debugBundle, null, 2);
  const blob = new Blob([jsonString], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `llmcp-chat-debug-${slug}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, 1000);
}
