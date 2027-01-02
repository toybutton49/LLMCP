import React, { useState } from 'react';
import {
  Check,
  Copy,
  RefreshCw,
  BookmarkPlus,
  GitBranch,
  Trash2,
  Pencil,
  Send,
  X,
  Volume2,
  Square,
  Loader2,
  AlertTriangle,
  Play
} from 'lucide-react';
import type { TtsChunkProgress, TtsPlaybackStatus } from '../../hooks/useTtsPlayer';
import { WorkspaceMessage } from '../../data/seedData';
import { chatImageUrl } from '../../utils/chatImages';
import { MarkdownContent } from './MarkdownContent';
import { SourceVerificationDrawer } from './SourceVerificationDrawer';
import { orchestrator } from '../../orchestrators';
import { CHAT_NOTICES } from '../../data/runtimeDefaults';
import { CHAT_ACTIVITY_TEXT } from '../../data/chatUiText';
import {
  isInterruptedAssistantMessage,
  stripInterruptionNote
} from '../../utils/chatInterrupted';

interface StructuredJsonMessageProps {
  message: WorkspaceMessage;
  isStreaming?: boolean;
  thinkingEnabled?: boolean;
  onCopy: (id: string, text: string) => void;
  copiedId: string | null;
  onRegenerate?: () => void;
  onEditMessage?: (
    msgId: string,
    newContent: string,
    role: 'user' | 'assistant',
    resubmit?: boolean
  ) => void;
  onSaveMemory?: (msg: WorkspaceMessage) => void;
  onFork?: (msgId: string) => void;
  onDelete?: (msg: WorkspaceMessage) => void;
  onVerifyWithWeb?: (claimOrPrompt: string) => void;
  onContinueGeneration?: () => void;
  ttsStatus?: TtsPlaybackStatus;
  ttsErrorMessage?: string | null;
  ttsChunkProgress?: TtsChunkProgress | null;
  onToggleSpeak?: (msgId: string, content: string) => void;
  onDismissTtsError?: () => void;
  /** Live progress line shown inside the bubble header while the response streams. */
  statusText?: string;
}

function countLines(value: string): number {
  let lines = 1;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\n') lines += 1;
  }
  return lines;
}

function isAsciiDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

/** Keep multiplication like 180*6 literal while still allowing **bold** and *italic*. */
function escapeArithmeticAsterisks(value: string): string {
  let result = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    const prev = i > 0 ? value[i - 1] : '';
    const next = i + 1 < value.length ? value[i + 1] : '';
    if (ch === '*' && isAsciiDigit(prev) && isAsciiDigit(next)) {
      result += '\\*';
      continue;
    }
    result += ch;
  }
  return result;
}

function formatCompactMessageTime(value?: string): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return '';
  return new Date(parsed).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  });
}

const StructuredJsonMessageInner: React.FC<StructuredJsonMessageProps> = ({
  message,
  isStreaming = false,
  thinkingEnabled = true,
  onCopy,
  copiedId,
  onRegenerate,
  onEditMessage,
  onSaveMemory,
  onFork,
  onDelete,
  onVerifyWithWeb,
  onContinueGeneration,
  ttsStatus = 'idle',
  ttsErrorMessage = null,
  ttsChunkProgress = null,
  onToggleSpeak,
  onDismissTtsError,
  statusText = ''
}) => {
  const isUser = message.role === 'user';
  const [isEditing, setIsEditing] = useState(false);

  const responseEnvelope = !isUser
    ? orchestrator.chatOrchestrator.buildProgrammaticResponseEnvelope({
        sessionId: message.sessionId || '',
        modelId: message.modelId || '',
        rawContent: message.content || '',
        existingReasoning: message.reasoningContent,
        isStreaming,
        toolInvocations: message.toolInvocations,
        tokenCount: message.tokenCount,
        latencyMs: message.latencyMs,
        generationMs: message.generationMs,
        timestamp: message.createdAt || message.timestamp
      })
    : null;

  const cleanContent = isUser ? message.content || '' : responseEnvelope?.response || '';
  const reasoningContent = responseEnvelope?.reasoning || undefined;
  const [editDraft, setEditDraft] = useState(cleanContent);
  const interrupted = !isUser && isInterruptedAssistantMessage({
    role: message.role,
    content: message.content || cleanContent
  });
  const displayContent = interrupted ? stripInterruptionNote(cleanContent) : cleanContent;
  const showContinue =
    interrupted &&
    !isStreaming &&
    Boolean(onContinueGeneration);
  const messageTime = formatCompactMessageTime(message.createdAt || message.timestamp);

  const handleStartEdit = () => {
    setEditDraft(cleanContent);
    setIsEditing(true);
  };

  const handleCommitEdit = (resubmit: boolean) => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    setIsEditing(false);
    onEditMessage?.(
      message.id,
      trimmed,
      isUser ? 'user' : 'assistant',
      resubmit
    );
  };

  const tokPerSec =
    responseEnvelope && responseEnvelope.metrics.tokPerSec > 0
      ? responseEnvelope.metrics.tokPerSec.toFixed(1)
      : null;

  const liveStatus = !isUser && isStreaming ? statusText.trim() : '';

  return (
    <div
      data-testid={isUser ? 'structured-user-message' : 'structured-assistant-message'}
      data-schema-version="1.0"
      className={`group rounded-lg border transition-colors overflow-hidden ${
        isUser
          ? 'bg-zinc-900 border-zinc-800 text-stone-100 ml-auto max-w-3xl'
          : 'bg-white dark:bg-zinc-900/90 border-stone-200 dark:border-zinc-800 text-zinc-900 dark:text-stone-100 max-w-4xl'
      }`}
    >
      {/* Message Header Bar */}
      <div
        className={`flex items-center justify-between gap-2 px-3 py-1.5 border-b text-xs tabular-nums ${
          isUser
            ? 'bg-zinc-950/70 border-zinc-800/80 text-zinc-400'
            : 'bg-stone-50 dark:bg-zinc-950/70 border-stone-200 dark:border-zinc-800/90 text-zinc-500 dark:text-zinc-400'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`px-2 py-0.5 rounded text-[0.75rem] font-semibold tracking-wide ${
              isUser
                ? 'bg-accent text-zinc-950'
                : 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200'
            }`}
          >
            {isUser ? 'You' : 'Octopus'}
          </span>
          <span className="truncate text-zinc-500 dark:text-zinc-400">
            {isUser ? 'Prompt' : message.modelId || 'Built-in server'}
          </span>
          {messageTime && (
            <time
              dateTime={message.createdAt || message.timestamp}
              data-testid="message-timestamp"
              className="shrink-0 text-[0.6875rem] text-zinc-500 dark:text-zinc-500 tabular-nums"
              title={message.createdAt || message.timestamp}
            >
              {messageTime}
            </time>
          )}
          {!isUser && (
            <span
              className="text-xs text-zinc-500 hidden sm:inline tabular-nums"
              title="Total tokens used to produce this reply, including thinking that may not appear in the answer."
            >
              · {(responseEnvelope?.metrics.tokens || 0).toLocaleString()} gen tok
              {message.latencyMs ? ` · ${message.latencyMs.toLocaleString()} ms` : ''}
              {tokPerSec ? ` · ${tokPerSec} tok/s` : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onEditMessage && !isStreaming && !isEditing && (
            <button
              type="button"
              onClick={handleStartEdit}
              className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
              title={isUser ? 'Edit prompt & resend' : 'Edit assistant response'}
              data-testid="edit-message-btn"
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}

          {!isUser && !isStreaming && cleanContent.trim().length > 0 && onToggleSpeak && (
            <div className="flex items-center gap-1 shrink-0">
              {(ttsStatus === 'loading' || ttsStatus === 'playing') && ttsChunkProgress && (
                <span
                  data-testid="tts-progress-label"
                  className="text-[0.75rem] font-mono text-accent px-1.5 whitespace-nowrap tabular-nums"
                >
                  {ttsStatus === 'loading'
                    ? 'Synthesizing...'
                    : ttsChunkProgress.total > 1
                    ? `Speaking ${ttsChunkProgress.current}/${ttsChunkProgress.total}`
                    : 'Speaking'}
                </span>
              )}
              <button
                type="button"
                onClick={() => onToggleSpeak(message.id, cleanContent)}
                data-testid="tts-speak-btn"
                aria-label={
                  ttsStatus === 'loading' || ttsStatus === 'playing'
                    ? 'Stop reading response'
                    : 'Read response aloud'
                }
                title={
                  ttsStatus === 'loading'
                    ? 'Generating speech...'
                    : ttsStatus === 'playing'
                    ? 'Stop reading aloud'
                    : 'Read response aloud'
                }
                className={`p-1 rounded hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer ${
                  ttsStatus === 'loading' || ttsStatus === 'playing'
                    ? 'text-accent'
                    : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {ttsStatus === 'loading' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : ttsStatus === 'playing' ? (
                  <Square className="w-3 h-3" />
                ) : (
                  <Volume2 className="w-3 h-3" />
                )}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => onCopy(message.id, cleanContent)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
            title="Copy message content"
          >
            {copiedId === message.id ? (
              <Check className="w-3 h-3 text-emerald-400" />
            ) : (
              <Copy className="w-3 h-3" />
            )}
          </button>

          {!isUser && onRegenerate && !isStreaming && (
            <button
              type="button"
              onClick={onRegenerate}
              className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
              title="Regenerate response"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
          )}

          {!isUser && onSaveMemory && !isStreaming && (
            <button
              type="button"
              onClick={() => onSaveMemory(message)}
              className="p-1 rounded text-zinc-400 hover:text-accent hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
              title="Save this response as remembered information"
            >
              <BookmarkPlus className="w-3 h-3" />
            </button>
          )}

          {onFork && !isStreaming && (
            <button
              type="button"
              onClick={() => onFork(message.id)}
              className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
              title="Start a new chat from this point"
            >
              <GitBranch className="w-3 h-3" />
            </button>
          )}

          {onDelete && !isStreaming && (
            <button
              type="button"
              onClick={() => onDelete(message)}
              className="p-1 rounded text-zinc-400 hover:text-rose-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
              title="Delete message"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {liveStatus && (
        <div
          role="status"
          aria-live="polite"
          data-testid="assistant-live-status"
          className="flex items-center gap-1.5 px-3 py-1.5 border-b border-stone-200 dark:border-zinc-800/90 bg-accent/5 text-[0.75rem] font-mono text-zinc-600 dark:text-zinc-300"
        >
          <Loader2 className="w-3 h-3 animate-spin text-accent shrink-0" />
          <span className="truncate">{liveStatus}</span>
        </div>
      )}

      {!isUser && ttsStatus === 'error' && ttsErrorMessage && (
        <div
          role="alert"
          data-testid="tts-error-banner"
          className="px-4 py-2 border-b border-rose-500/30 bg-rose-500/10 text-xs text-rose-300 flex items-center justify-between gap-2"
        >
          <span>{ttsErrorMessage}</span>
          {onDismissTtsError && (
            <button
              type="button"
              onClick={onDismissTtsError}
              aria-label="Dismiss speech error"
              className="p-0.5 rounded text-rose-300 hover:text-rose-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Main Message Body: Inline Editor or Human-Readable Markdown */}
      <div className="p-3">
        {!isUser && !isEditing && (
          <SourceVerificationDrawer
            message={message}
            isStreaming={isStreaming}
            reasoningContent={reasoningContent}
            showReasoning={Boolean(reasoningContent) || (thinkingEnabled !== false && isStreaming && !cleanContent)}
            reasoningStreaming={isStreaming && !cleanContent}
            onVerifyWithWeb={isStreaming ? undefined : onVerifyWithWeb}
            verifyClaim={displayContent}
          />
        )}
        {isEditing ? (
          <div className="space-y-2.5" data-testid="inline-message-editor">
            <textarea
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              rows={Math.min(10, Math.max(3, countLines(editDraft) + 1))}
              className="w-full p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-accent text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none leading-relaxed"
              aria-label="Edit message content"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-mono text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 border border-zinc-300 dark:border-zinc-800 cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>Cancel</span>
              </button>
              {isUser ? (
                <>
                  <button
                    type="button"
                    onClick={() => handleCommitEdit(false)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-mono text-zinc-700 dark:text-zinc-300 bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    <span>Save Only</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCommitEdit(true)}
                    data-testid="save-and-resend-btn"
                    className="inline-flex items-center gap-1 px-3 py-1 rounded text-xs font-mono font-semibold bg-accent text-zinc-950 cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    <span>Save &amp; Resend</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => handleCommitEdit(false)}
                  data-testid="save-assistant-edit-btn"
                  className="inline-flex items-center gap-1 px-3 py-1 rounded text-xs font-mono font-semibold bg-accent text-zinc-950 cursor-pointer"
                >
                  <Check className="w-3 h-3" />
                  <span>Save Response</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="text-[0.8125rem] leading-relaxed">
            {isUser ? (
              <div>
                {Array.isArray(message.images) && message.images.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2">
                    {message.images.map((image) => (
                      <img
                        key={image.id}
                        src={chatImageUrl(image.id)}
                        alt={image.fileName}
                        className="max-h-40 rounded-md border border-zinc-700"
                      />
                    ))}
                  </div>
                )}
                <div
                  data-testid="literal-user-prompt"
                  className="break-words text-stone-100 [&_p]:text-stone-100 [&_div]:text-stone-100"
                >
                  <MarkdownContent content={escapeArithmeticAsterisks(cleanContent)} />
                </div>
              </div>
            ) : (
              <MarkdownContent
                content={displayContent || (isStreaming ? 'Generating response...' : '')}
              />
            )}
            {showContinue && onContinueGeneration && (
              <button
                type="button"
                data-testid="continue-generation-btn"
                title={CHAT_ACTIVITY_TEXT.continueGenerationTitle}
                onClick={onContinueGeneration}
                className="mt-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[0.75rem] font-medium cursor-pointer bg-accent/15 text-accent border border-accent/40 hover:bg-accent/25"
              >
                <Play className="w-3 h-3 shrink-0" />
                <span>{CHAT_ACTIVITY_TEXT.continueGeneration}</span>
              </button>
            )}
            {!isUser && !isStreaming && message.truncated && (
              <p
                role="note"
                data-testid="response-truncated-notice"
                className="mt-3 flex items-start gap-1.5 text-xs text-orange-700 dark:text-orange-300"
              >
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                <span>{CHAT_NOTICES.responseTokenLimitReached}</span>
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const StructuredJsonMessage = React.memo(StructuredJsonMessageInner);
