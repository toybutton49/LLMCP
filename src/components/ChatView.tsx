import React, { useState, useRef, useEffect, useMemo } from 'react';
import { BookmarkPlus, Cpu, Globe, Layers, Pin, Search, X, type LucideIcon } from 'lucide-react';
import { CHAT_EMPTY_STATE_TEXT } from '../data/chatUiText';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS } from '../data/runtimeDefaults';
import {
  WorkspaceSession,
  WorkspaceMessage,
  MemoryProbeRecord
} from '../data/seedData';
import { buildRuntimeToolSchemas } from '../tools';
import { estimateActiveWindowUsage } from '../utils/contextWindow';
import { WorkspaceBranding, ToolInvocationResult, LocalProviderId, MemoryFactInput } from '../utils/workspaceTypes';
import { estimateTokenCount } from '../utils/tokens';
import { selectPromptDirectives } from '../utils/memory/directiveSelection';
import { MEMORY_PROBE_TOOL_SCHEMA } from '../tools/memoryProbeSystemTool';
import { ChatHeader } from './chat/ChatHeader';
import { ChatMessageList } from './chat/ChatMessageList';
import { ChatComposer } from './chat/ChatComposer';
import { TokenAnalyticsModal } from './analytics/TokenAnalyticsModal';
import { orchestrator } from '../orchestrators';
import { submitChatDraft, type DraftSender } from './chat/submitChatDraft';
import { LLMCP_MARK_ASSET_PATH } from './layout/LlmcpLogo';
import { useTtsPlayer } from '../hooks/useTtsPlayer';
import { fetchRuntimeStatus } from '../utils/runtimeTelemetry';
import type { PipelineTrace } from '../orchestrators';
import { shouldFlowComposerBelowMessages, useChatResponseScroll } from '../hooks/useChatResponseScroll';
import { OctopusIcon } from './layout/OctopusIcon';

export interface ProviderOption {
  id: LocalProviderId;
  name: string;
  protocol: string;
  baseUrl: string;
  configuredOnServer: boolean;
  statusLabel: string;
  models: Array<{
    id: string;
    name: string;
    contextWindow: string;
    recommendedFor: string;
  }>;
}

interface ChatViewProps {
  inputPrompt: string;
  onDraftChange: (sessionId: string, value: string, expected?: string) => void;
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  branding: WorkspaceBranding;
  session: WorkspaceSession;
  messages: WorkspaceMessage[];
  providers?: ProviderOption[];
  providersLoaded?: boolean;
  activeProviderId: LocalProviderId;
  activeModelId: string;
  memories: MemoryFactInput[];
  isStreaming: boolean;
  busyInOtherChat?: boolean;
  streamingText: string;
  streamingStatus?: string;
  liveToolResults: ToolInvocationResult[];
  liveMemoryProbes?: MemoryProbeRecord[];
  liveMemoryCandidate?: Omit<MemoryFactInput, 'id'> | null;
  onDismissMemoryCandidate?: () => void;
  onSendMessage: DraftSender;
  onStopStreaming: () => void;
  onDeleteMessage: (msgId: string) => void;
  onEditMessage: (msgId: string, content: string) => void;
  onForkSession: (upToMsgId?: string) => void;
  onRegenerateLastResponse: () => void;
  onSaveMemoryCandidate: (candidate: Omit<MemoryFactInput, 'id'>) => void;
  onUpdateSession: (updates: Partial<WorkspaceSession>) => void;
  onClearSessionMessages: () => void;
  maxContextTokens?: number;
  onOpenAnalyticsTab?: () => void;
  onOpenSettingsTab?: () => void;
  onVerifyWithWeb?: (claimOrPrompt: string) => void;
  ttsModelId?: string;
  ttsVoice?: string;
  ttsSpeed?: number;
}

const STARTER_ICONS: Record<(typeof CHAT_EMPTY_STATE_TEXT.starters)[number]['id'], LucideIcon> = {
  weather: Globe,
  research: Search,
  architecture: Layers,
  directive: Pin
};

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

export const ChatView: React.FC<ChatViewProps> = ({
  inputPrompt,
  onDraftChange,
  thinkingEnabled = GENERATION_DEFAULTS.thinkingEnabled,
  reasoningEffort = GENERATION_DEFAULTS.reasoningEffort,
  branding,
  session,
  messages,
  providers = [],
  providersLoaded = true,
  activeModelId,
  memories,
  isStreaming,
  busyInOtherChat = false,
  streamingText,
  streamingStatus,
  liveToolResults,
  liveMemoryProbes = [],
  liveMemoryCandidate,
  onDismissMemoryCandidate,
  onSendMessage,
  onStopStreaming,
  onDeleteMessage,
  onEditMessage,
  onForkSession,
  onRegenerateLastResponse,
  onSaveMemoryCandidate,
  onUpdateSession,
  onClearSessionMessages,
  maxContextTokens = HARDWARE_DEFAULTS.contextSize,
  onOpenAnalyticsTab,
  onOpenSettingsTab,
  onVerifyWithWeb,
  ttsModelId,
  ttsVoice,
  ttsSpeed
}) => {
  const [tokenAnalyticsOpen, setTokenAnalyticsOpen] = useState(false);
  const setInputPrompt = (value: string) => onDraftChange(session.id, value);
  const [submitError, setSubmitError] = useState('');
  const [debugExportError, setDebugExportError] = useState('');
  const [debugExportBusy, setDebugExportBusy] = useState(false);
  const [preparingSessionId, setPreparingSessionId] = useState<string | null>(null);
  const submittingRef = useRef<object | null>(null);
  const preparingSessionRef = useRef<string | null>(null);
  const draftRevision = useRef(0);
  const activeSessionRef = useRef(session.id);
  activeSessionRef.current = session.id;
  const tts = useTtsPlayer({
    modelId: ttsModelId,
    voice: ttsVoice,
    speed: ttsSpeed
  });
  const stopTts = tts.stop;

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const nonSystemMessageCount = messages.filter((m) => m.role !== 'system').length;
  const composerFlowsBelowMessages = shouldFlowComposerBelowMessages(messages, isStreaming);
  const effectiveModelId = session.modelId || activeModelId;
  const {
    followLatestResponse,
    handleResponseScroll,
    jumpToLatestResponse,
    responseScrollRunwayHeight
  } =
    useChatResponseScroll({
      containerRef: scrollContainerRef,
      sessionId: session.id,
      messages,
      isStreaming,
      streamingText,
      allowRunway: !composerFlowsBelowMessages
    });

  const contextWindowUsage = useMemo(() => {
    const directiveTokens = selectPromptDirectives(memories).tokens;
    const schemas = buildRuntimeToolSchemas(session.webSearchEnabled === true);
    const schemaTokens = estimateTokenCount(JSON.stringify([...schemas, MEMORY_PROBE_TOOL_SCHEMA]));
    // Mirrors inference-side compaction: oldest turns are trimmed first and archived,
    // so the meter reflects the active window instead of staying pegged after offload.
    const usage = estimateActiveWindowUsage(
      messages,
      directiveTokens + schemaTokens,
      maxContextTokens
    );
    const streamTokens = isStreaming && streamingText ? estimateTokenCount(streamingText) : 0;
    return { usedTokens: usage.trimmedTokens + streamTokens, trimmed: usage.trimmed };
  }, [
    session.webSearchEnabled,
    session.enabledPluginIds,
    memories,
    messages,
    maxContextTokens,
    isStreaming,
    streamingText
  ]);

  useEffect(() => {
    stopTts();
  }, [session.id, stopTts]);

  const handleStartEditingMsg = (msg: WorkspaceMessage, editedContent?: string) => {
    const nextText = (editedContent ?? msg.content).trim();
    if (!nextText) return;
    onSendMessage(nextText, msg.id);
  };

  const handleDownloadChatDebug = async () => {
    if (debugExportBusy) return;
    setDebugExportBusy(true);
    setDebugExportError('');
    try {
      await orchestrator.whenTracesPersisted();
      const [runtimeSnapshot, traceSnapshot, logSnapshot] = await Promise.all([
        fetchRuntimeStatus(effectiveModelId, session.id, undefined, true),
        fetchDebugJson('/api/traces', 'Trace history'),
        fetchDebugJson('/api/logs?limit=300', 'Server runtime logs')
      ]);
      const rawTitle = (session.title || 'chat').toLowerCase();
      let slug = '';
      for (let i = 0; i < rawTitle.length && slug.length < 36; i++) {
        const code = rawTitle.charCodeAt(i);
        const isAlphaNum =
          (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
        if (isAlphaNum) {
          slug += rawTitle[i];
        } else if (slug.length > 0 && slug[slug.length - 1] !== '-') {
          slug += '-';
        }
      }
      while (slug.endsWith('-')) slug = slug.slice(0, -1);
      if (!slug) slug = 'session';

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
    } catch (error) {
      setDebugExportError(error instanceof Error ? error.message : 'Failed to create the debug export.');
    } finally {
      setDebugExportBusy(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 h-full min-h-0 min-w-0 bg-zinc-950 overflow-hidden">
      <ChatHeader
        thinkingEnabled={thinkingEnabled}
        reasoningEffort={reasoningEffort}
        session={session}
        providers={providers}
        providersLoaded={providersLoaded}
        activeProviderId="llamacpp"
        activeModelId={activeModelId}
        messageCount={nonSystemMessageCount || (isStreaming ? 1 : 0)}
        onUpdateSession={onUpdateSession}
        onClearSessionMessages={onClearSessionMessages}
        onOpenTokenAnalytics={() => setTokenAnalyticsOpen(true)}
        onDownloadChatDebug={handleDownloadChatDebug}
        isDownloadingChatDebug={debugExportBusy}
        onOpenAnalyticsTab={onOpenAnalyticsTab}
        branding={branding}
      />

      {liveMemoryCandidate && (
        <div className="mobile-chat-banner px-4 sm:px-6 py-2 bg-zinc-900/90 border-b border-zinc-800 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <BookmarkPlus className="w-3.5 h-3.5 text-accent shrink-0" />
            <span className="text-zinc-300 truncate">
              Candidate memory rule detected ({liveMemoryCandidate.key}):{' '}
              <span className="font-mono text-zinc-100">&quot;{liveMemoryCandidate.fact}&quot;</span>
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                onSaveMemoryCandidate(liveMemoryCandidate);
                onDismissMemoryCandidate?.();
              }}
              className="px-2.5 py-1 rounded bg-accent text-zinc-950 font-semibold cursor-pointer"
            >
              Save to Memory
            </button>
            <button
              type="button"
              onClick={() => onDismissMemoryCandidate?.()}
              className="p-1 rounded text-zinc-400 hover:text-zinc-200 cursor-pointer"
              title="Dismiss candidate"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onScroll={handleResponseScroll}
        className={`chat-message-scroll overflow-y-auto overscroll-y-contain p-3 sm:p-4 space-y-3 relative ${
          composerFlowsBelowMessages ? 'flex-none' : 'flex-1 min-h-0'
        }`}
      >
        {messages.length === 0 && !isStreaming ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-6 max-w-xl mx-auto space-y-4">
            <img
              src={LLMCP_MARK_ASSET_PATH}
              alt={CHAT_EMPTY_STATE_TEXT.logoAlt}
              className="h-24 w-24 rounded-xl border border-zinc-800/90 object-contain"
            />
            <div className="space-y-2">
              <h2 className="text-lg font-heading font-semibold tracking-tight text-zinc-100">{session.title}</h2>
              <p className="kicker-label text-accent">{CHAT_EMPTY_STATE_TEXT.kicker}</p>
              <p className="text-[0.90625rem] text-zinc-400 leading-relaxed">{CHAT_EMPTY_STATE_TEXT.intro}</p>
            </div>

            {!effectiveModelId && onOpenSettingsTab && (
              <div className="w-full rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 text-left">
                <div className="text-xs text-zinc-300">
                  <span className="font-semibold text-zinc-100 block">No chat model selected yet</span>
                  <span className="text-zinc-400">Choose a local model in Settings &gt; Model to start chatting.</span>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettingsTab}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent text-zinc-950 text-xs font-semibold shrink-0 cursor-pointer"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  <span>Select Model</span>
                </button>
              </div>
            )}

            <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1" data-testid="chat-starters">
              {CHAT_EMPTY_STATE_TEXT.starters.map((starter) => {
                const Icon = STARTER_ICONS[starter.id];
                return (
                  <button
                    key={starter.id}
                    type="button"
                    onClick={() => {
                      draftRevision.current++;
                      setInputPrompt(starter.prompt);
                    }}
                    className="group flex items-start gap-3 p-3 rounded-xl border border-zinc-800 bg-zinc-900/60 hover:bg-zinc-800/80 hover:border-accent/40 text-left transition-colors cursor-pointer"
                  >
                    <span className="p-1.5 rounded-lg bg-accent/10 text-accent shrink-0">
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-zinc-200 group-hover:text-zinc-50">{starter.label}</span>
                      <span className="block text-xs text-zinc-500">{starter.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <ChatMessageList
            messages={messages}
            isStreaming={isStreaming}
            thinkingEnabled={session.thinkingEnabled ?? thinkingEnabled}
            streamingText={streamingText}
            streamingStatus={streamingStatus}
            liveToolResults={liveToolResults}
            liveMemoryProbes={liveMemoryProbes}
            onDeleteMessage={onDeleteMessage}
            onEditMessage={onEditMessage}
            onForkSession={onForkSession}
            onRegenerateLastResponse={onRegenerateLastResponse}
            onSaveMemoryCandidate={onSaveMemoryCandidate}
            onStartEditingMsg={handleStartEditingMsg}
            onVerifyWithWeb={session.webSearchEnabled === true ? onVerifyWithWeb : undefined}
            ttsActiveMessageId={tts.activeMessageId}
            ttsStatus={tts.status}
            ttsErrorMessage={tts.errorMessage}
            ttsChunkProgress={tts.chunkProgress}
            onToggleSpeak={tts.speakMessage}
            onDismissTtsError={tts.dismissError}
          />
        )}
        {!composerFlowsBelowMessages &&
          (isStreaming || messages.some((message) => message.role === 'assistant')) && (
          <div
            data-testid="response-scroll-runway"
            aria-hidden="true"
            style={{ height: responseScrollRunwayHeight }}
          />
        )}
        {!followLatestResponse && (messages.length > 0 || isStreaming) && (
          <div className="sticky bottom-2 flex justify-end pointer-events-none">
            <button
              type="button"
              onClick={jumpToLatestResponse}
              className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-900/95 border border-zinc-700 text-xs font-medium text-zinc-100 shadow-lg hover:border-accent cursor-pointer"
            >
              <OctopusIcon className="w-3.5 h-3.5 text-accent" />
              <span>Latest</span>
            </button>
          </div>
        )}
      </div>

      <ChatComposer
        inputPrompt={inputPrompt}
        onChangePrompt={(value) => { draftRevision.current++; setInputPrompt(value); }}
        onSubmitPrompt={(event) => {
          event.preventDefault();
          if (!inputPrompt.trim() || isStreaming || busyInOtherChat || preparingSessionRef.current === session.id) return;
          const revision = draftRevision.current;
          const sessionId = session.id;
          const submission = {};
          submittingRef.current = submission;
          preparingSessionRef.current = sessionId;
          setPreparingSessionId(sessionId);
          setSubmitError('');
          const release = () => {
            if (submittingRef.current === submission) {
              submittingRef.current = null;
              preparingSessionRef.current = null;
              setPreparingSessionId(null);
            }
          };
          void submitChatDraft(inputPrompt, onSendMessage, () => {
            if (draftRevision.current === revision && activeSessionRef.current === sessionId) {
              onDraftChange(sessionId, '', inputPrompt);
            }
            release();
          }, { sessionId, messages, save: onSaveMemoryCandidate }).catch((error: unknown) => {
            setSubmitError(error instanceof Error ? error.message : 'Failed to send message.');
          }).finally(release);
        }}
        onStopStreaming={onStopStreaming}
        isStreaming={isStreaming}
        busyInOtherChat={busyInOtherChat}
        isPreparing={preparingSessionId === session.id && !isStreaming}
        sessionUsedTokens={contextWindowUsage.usedTokens}
        contextTrimmed={contextWindowUsage.trimmed}
        maxContextTokens={maxContextTokens}
      />
      {submitError && <p role="alert" className="px-4 text-xs text-rose-600">{submitError}</p>}
      {debugExportError && <p role="alert" className="px-4 pb-2 text-xs text-rose-600">{debugExportError}</p>}

      <TokenAnalyticsModal
        isOpen={tokenAnalyticsOpen}
        onClose={() => setTokenAnalyticsOpen(false)}
        session={session}
        messages={messages}
        memories={memories}
        activeModelId={effectiveModelId}
        isStreaming={isStreaming}
        streamingText={streamingText}
        maxContextTokens={maxContextTokens}
      />
    </div>
  );
};
