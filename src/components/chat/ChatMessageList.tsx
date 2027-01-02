import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WorkspaceMessage, MemoryProbeRecord } from '../../data/seedData';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';
import { ToolInvocationResult, MemoryFactInput } from '../../utils/workspaceTypes';
import { buildReferenceMemoryFromReply } from '../../utils/promptAndMutations';
import { orchestrator } from '../../orchestrators';
import { StructuredJsonMessage } from './StructuredJsonMessage';
import type { TtsChunkProgress, TtsPlaybackStatus } from '../../hooks/useTtsPlayer';
import { isInterruptedAssistantMessage } from '../../utils/chatInterrupted';

interface ChatMessageListProps {
  messages: WorkspaceMessage[];
  isStreaming: boolean;
  thinkingEnabled?: boolean;
  streamingText: string;
  streamingStatus?: string;
  liveToolResults: ToolInvocationResult[];
  liveMemoryProbes?: MemoryProbeRecord[];
  onDeleteMessage: (msgId: string) => void;
  onEditMessage: (msgId: string, content: string) => void;
  onForkSession: (upToMsgId?: string) => void;
  onRegenerateLastResponse: () => void;
  onSaveMemoryCandidate: (candidate: Omit<MemoryFactInput, 'id'>) => void;
  onStartEditingMsg: (msg: WorkspaceMessage, editedContent?: string) => void;
  onVerifyWithWeb?: (claimOrPrompt: string) => void;
  onContinueGeneration?: () => void;
  ttsActiveMessageId?: string | null;
  ttsStatus?: TtsPlaybackStatus;
  ttsErrorMessage?: string | null;
  ttsChunkProgress?: TtsChunkProgress | null;
  onToggleSpeak?: (msgId: string, content: string) => void;
  onDismissTtsError?: () => void;
}

export const ChatMessageList: React.FC<ChatMessageListProps> = ({
  messages,
  isStreaming,
  thinkingEnabled = true,
  streamingText,
  streamingStatus,
  liveToolResults,
  liveMemoryProbes = [],
  onDeleteMessage,
  onEditMessage,
  onForkSession,
  onRegenerateLastResponse,
  onSaveMemoryCandidate,
  onStartEditingMsg,
  onVerifyWithWeb,
  onContinueGeneration,
  ttsActiveMessageId = null,
  ttsStatus = 'idle',
  ttsErrorMessage = null,
  ttsChunkProgress = null,
  onToggleSpeak,
  onDismissTtsError
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [streamingElapsedMs, setStreamingElapsedMs] = useState(0);
  const [messagePendingDeleteId, setMessagePendingDeleteId] = useState<string | null>(null);
  const [messagePendingResend, setMessagePendingResend] = useState<WorkspaceMessage | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const onEditMessageRef = useRef(onEditMessage);
  onEditMessageRef.current = onEditMessage;
  const onStartEditingMsgRef = useRef(onStartEditingMsg);
  onStartEditingMsgRef.current = onStartEditingMsg;
  const onSaveMemoryCandidateRef = useRef(onSaveMemoryCandidate);
  onSaveMemoryCandidateRef.current = onSaveMemoryCandidate;
  const onForkSessionRef = useRef(onForkSession);
  onForkSessionRef.current = onForkSession;

  useEffect(() => {
    if (!isStreaming) {
      setStreamingElapsedMs(0);
      return;
    }
    const startedAt = Date.now();
    setStreamingElapsedMs(0);
    const timer = window.setInterval(() => setStreamingElapsedMs(Date.now() - startedAt), 250);
    return () => window.clearInterval(timer);
  }, [isStreaming]);

  const handleCopy = useCallback((id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }, []);

  const handleItemEdit = useCallback(
    (id: string, content: string, role: 'user' | 'assistant', resubmit?: boolean) => {
      if (role === 'user' && resubmit) {
        const original = messagesRef.current.find((m) => m.id === id);
        if (original) {
          const originalIndex = messagesRef.current.findIndex((message) => message.id === id);
          if (originalIndex >= 0 && originalIndex < messagesRef.current.length - 1) {
            setMessagePendingResend({ ...original, content });
          } else {
            onStartEditingMsgRef.current(original, content);
          }
        }
      } else {
        onEditMessageRef.current(id, content);
      }
    },
    []
  );

  const handleItemSaveMemory = useCallback((candidate: WorkspaceMessage) => {
    onSaveMemoryCandidateRef.current(buildReferenceMemoryFromReply(candidate.content));
  }, []);

  const handleItemFork = useCallback((msgId: string) => {
    onForkSessionRef.current(msgId);
  }, []);

  const handleItemDelete = useCallback((target: WorkspaceMessage) => {
    setMessagePendingDeleteId(target.id);
  }, []);

  const resolvedMessages = useMemo(
    () =>
      messages.map((msg) => {
        if (msg.role === 'user') {
          return { ...msg, reasoningContent: undefined };
        }
        const extracted = orchestrator.chatOrchestrator.extractThinkingAndContent(
          msg.content,
          msg.reasoningContent
        );
        return {
          ...msg,
          content: extracted.cleanContent,
          reasoningContent: extracted.reasoningContent
        };
      }),
    [messages]
  );

  const liveExtracted = useMemo(
    () => orchestrator.chatOrchestrator.extractThinkingAndContent(streamingText),
    [streamingText]
  );
  const liveThinking = liveExtracted.reasoningContent || '';
  const liveCleanContent = liveExtracted.cleanContent;
  const liveStatus = streamingStatus?.trim()
    ? `${streamingStatus.trim()} · ${Math.max(0, streamingElapsedMs / 1000).toFixed(1)}s`
    : '';
  const streamingCreatedAt = useMemo(
    () => (isStreaming ? new Date().toISOString() : ''),
    [isStreaming]
  );
  const liveStreamingMessage = useMemo<WorkspaceMessage>(
    () => ({
      id: 'live-streaming-msg',
      role: 'assistant',
      content: liveCleanContent,
      reasoningContent: liveThinking,
      createdAt: streamingCreatedAt,
      modelId: 'Built-in server',
      memoryProbes: liveMemoryProbes,
      toolInvocations: liveToolResults
    }),
    [liveCleanContent, liveThinking, streamingCreatedAt, liveMemoryProbes, liveToolResults]
  );

  return (
    <div className="mx-auto w-full max-w-5xl space-y-3">
      {resolvedMessages.map((resolvedMsg, idx) => {
        const isUser = resolvedMsg.role === 'user';
        const isLastAssistant = !isUser && idx === resolvedMessages.length - 1;
        const canContinue =
          isLastAssistant &&
          !isStreaming &&
          Boolean(onContinueGeneration) &&
          isInterruptedAssistantMessage(resolvedMsg);

        return (
          <StructuredJsonMessage
            key={resolvedMsg.id}
            message={resolvedMsg}
            onEditMessage={handleItemEdit}
            onCopy={handleCopy}
            copiedId={copiedId === resolvedMsg.id ? copiedId : null}
            onRegenerate={isLastAssistant ? onRegenerateLastResponse : undefined}
            onSaveMemory={handleItemSaveMemory}
            onFork={handleItemFork}
            onDelete={handleItemDelete}
            onVerifyWithWeb={onVerifyWithWeb}
            onContinueGeneration={canContinue ? onContinueGeneration : undefined}
            ttsStatus={ttsActiveMessageId === resolvedMsg.id ? ttsStatus : 'idle'}
            ttsErrorMessage={ttsActiveMessageId === resolvedMsg.id ? ttsErrorMessage : null}
            ttsChunkProgress={ttsActiveMessageId === resolvedMsg.id ? ttsChunkProgress : null}
            onToggleSpeak={onToggleSpeak}
            onDismissTtsError={onDismissTtsError}
          />
        );
      })}

      {/* Streaming In-Progress Assistant Bubble in Structured JSON format */}
      {isStreaming && (
        <StructuredJsonMessage
          message={liveStreamingMessage}
          isStreaming={true}
          statusText={liveStatus}
          thinkingEnabled={thinkingEnabled}
          onCopy={handleCopy}
          copiedId={copiedId}
        />
      )}
      <ConfirmDeleteModal
        isOpen={!!messagePendingDeleteId}
        onClose={() => setMessagePendingDeleteId(null)}
        onConfirm={() => {
          if (messagePendingDeleteId) {
            onDeleteMessage(messagePendingDeleteId);
            setMessagePendingDeleteId(null);
          }
        }}
        title="Delete Message?"
        description="Are you sure you want to delete this message? This action cannot be undone."
        confirmLabel="Delete"
      />
      <ConfirmDeleteModal
        isOpen={!!messagePendingResend}
        onClose={() => setMessagePendingResend(null)}
        onConfirm={() => {
          if (!messagePendingResend) return;
          const original = messagesRef.current.find((message) => message.id === messagePendingResend.id);
          if (original) onStartEditingMsgRef.current(original, messagePendingResend.content);
          setMessagePendingResend(null);
        }}
        title="Resend edited prompt?"
        description="Resending this prompt replaces this branch of the conversation and removes every later message. Cancel and fork the chat first if you want to keep a copy."
        itemName={messagePendingResend?.content.slice(0, 80)}
        confirmLabel="Resend and discard later messages"
        testId="edit-resend-confirmation"
      />
    </div>
  );
};
