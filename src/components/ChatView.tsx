import React, { useState, useRef, useEffect, useMemo } from 'react';
import { ArrowDown, BookmarkPlus, Cpu, Globe, Layers, Pin, Search, X, type LucideIcon } from 'lucide-react';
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
  const [preparingSessionId, setPreparingSessionId] = useState<string | null>(null);
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(true);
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
  const effectiveModelId = session.modelId || activeModelId;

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
    setAutoScrollEnabled(true);
    stopTts();
  }, [session.id, stopTts]);

  useEffect(() => {
    if (!autoScrollEnabled) return;
    const container = scrollContainerRef.current;
    if (container) {
      container.scrollTo({
        top: container.scrollHeight,
        behavior: isStreaming ? 'auto' : 'smooth'
      });
    }
  }, [messages.length, isStreaming, streamingText, autoScrollEnabled]);

  const handleStartEditingMsg = (msg: WorkspaceMessage, editedContent?: string) => {
    const nextText = (editedContent ?? msg.content).trim();
    if (!nextText) return;
    onSendMessage(nextText, msg.id);
  };

  const handleDownloadChatDebug = () => {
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
      `- Enabled Tools: ${(session.enabledPluginIds || []).join(', ') || 'none'}`,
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
      transcriptLines.push(msg.content || '');
      transcriptLines.push('');
    }

    const sessionTraces = orchestrator
      .getTraceHistory()
      .filter((t) => t.sessionId === session.id);

    const debugBundle = {
      exportedAt: new Date().toISOString(),
      purpose: 'LLMCP Chat Session Debug Export',
      session: {
        id: session.id,
        title: session.title,
        modelId: session.modelId || activeModelId,
        providerId: 'llamacpp',
        temperature: session.temperature,
        thinkingEnabled: session.thinkingEnabled ?? thinkingEnabled,
        reasoningEffort: session.reasoningEffort ?? reasoningEffort,
        enabledPluginIds: session.enabledPluginIds,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt
      },
      summary: {
        messageCount: messages.length,
        userMessages: messages.filter((m) => m.role === 'user').length,
        assistantMessages: messages.filter((m) => m.role === 'assistant').length,
        totalTokens: messages.reduce((sum, m) => sum + (m.tokenCount || 0), 0),
        totalToolCalls: messages.reduce(
          (sum, m) => sum + (m.toolInvocations?.length || 0),
          0
        )
      },
      transcriptMarkdown: transcriptLines.join('\n'),
      messages,
      pipelineTraces: sessionTraces,
      recentRuntimeLogs: orchestrator.loggingOrchestrator.getEntries({ limit: 50 })
    };

    const jsonString = JSON.stringify(debugBundle, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `llmcp-chat-debug-${slug}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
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
        onOpenAnalyticsTab={onOpenAnalyticsTab}
        branding={branding}
      />

      {liveMemoryCandidate && (
        <div className="px-4 sm:px-6 py-2 bg-zinc-900/90 border-b border-zinc-800 flex items-center justify-between gap-3 text-xs">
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
        onScroll={(e) => {
          const el = e.currentTarget;
          const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          setAutoScrollEnabled(distFromBottom <= 96);
        }}
        className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-6 space-y-4 relative"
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
                  <span className="text-zinc-400">Choose an auto-discovered GGUF model in Settings &gt; Model to start chatting.</span>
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
        {!autoScrollEnabled && (messages.length > 0 || isStreaming) && (
          <div className="sticky bottom-2 flex justify-end pointer-events-none">
            <button
              type="button"
              onClick={() => {
                setAutoScrollEnabled(true);
                const container = scrollContainerRef.current;
                container?.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
              }}
              className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-900/95 border border-zinc-700 text-xs font-medium text-zinc-100 shadow-lg hover:border-accent cursor-pointer"
            >
              <ArrowDown className="w-3.5 h-3.5 text-accent" />
              <span>Jump to latest</span>
            </button>
          </div>
        )}
      </div>

      <ChatComposer
        thinkingEnabled={thinkingEnabled}
        reasoningEffort={reasoningEffort}
        session={session}
        inputPrompt={inputPrompt}
        onChangePrompt={(value) => { draftRevision.current++; setInputPrompt(value); }}
        onSubmitPrompt={(event) => {
          event.preventDefault();
          if (!inputPrompt.trim() || isStreaming || busyInOtherChat || preparingSessionRef.current === session.id) return;
          setAutoScrollEnabled(true);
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
        onUpdateSession={onUpdateSession}
        sessionUsedTokens={contextWindowUsage.usedTokens}
        contextTrimmed={contextWindowUsage.trimmed}
        maxContextTokens={maxContextTokens}
      />
      {submitError && <p role="alert" className="px-4 text-xs text-rose-600">{submitError}</p>}

      <TokenAnalyticsModal
        isOpen={tokenAnalyticsOpen}
        onClose={() => setTokenAnalyticsOpen(false)}
        session={session}
        messages={messages}
        maxContextTokens={maxContextTokens}
      />
    </div>
  );
};
