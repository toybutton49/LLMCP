import React, { useEffect, useRef } from 'react';
import {
  Send,
  Square,
  Gauge
} from 'lucide-react';
import { HARDWARE_DEFAULTS, TELEMETRY_DEFAULTS } from '../../data/runtimeDefaults';
import { DIRECTIVE_TEXT } from '../../data/memoryUiText';
import { estimateTokenCount } from '../../utils/tokens';
import type { ChatImageAttachment } from '../../utils/chatImages';
import {
  ChatImageAttach,
  dataTransferMayContainFiles,
  firstChatImageFile,
  type ChatImageAttachHandle
} from './ChatImageAttach';

interface ChatComposerProps {
  inputPrompt: string;
  onChangePrompt: (val: string) => void;
  onSubmitPrompt: (e: React.FormEvent) => void;
  isStreaming: boolean;
  busyInOtherChat?: boolean;
  isPreparing?: boolean;
  onStopStreaming?: () => void;
  sessionUsedTokens?: number;
  contextTrimmed?: boolean;
  maxContextTokens?: number;
  attachedImages?: ChatImageAttachment[];
  onChangeImages?: (images: ChatImageAttachment[]) => void;
  onImageError?: (message: string) => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({
  inputPrompt,
  onChangePrompt,
  onSubmitPrompt,
  isStreaming,
  busyInOtherChat = false,
  isPreparing = false,
  onStopStreaming,
  sessionUsedTokens = 0,
  contextTrimmed = false,
  maxContextTokens = HARDWARE_DEFAULTS.contextSize,
  attachedImages = [],
  onChangeImages,
  onImageError
}) => {
  const canSend = Boolean(inputPrompt.trim() || attachedImages.length > 0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageAttachRef = useRef<ChatImageAttachHandle | null>(null);
  const imageAttachDisabled = isStreaming || isPreparing || busyInOtherChat;

  const attachDroppedOrPastedImage = (data: DataTransfer | null) => {
    if (!onChangeImages || imageAttachDisabled) return false;
    const file = firstChatImageFile(data);
    if (!file) return false;
    void imageAttachRef.current?.attachFile(file);
    return true;
  };

  const draftTokens = inputPrompt.trim() ? estimateTokenCount(inputPrompt) : 0;
  const combinedContextTokens = sessionUsedTokens + draftTokens;
  const safeMaxContext = Math.max(HARDWARE_DEFAULTS.minContextSize, maxContextTokens);
  const displayedContextTokens = Math.min(combinedContextTokens, safeMaxContext);
  const contextOverflowTokens = Math.max(0, combinedContextTokens - safeMaxContext);
  const contextUsedPct = Math.min(100, Math.round((combinedContextTokens / safeMaxContext) * 1000) / 10);
  const isHighContextPressure =
    (combinedContextTokens / safeMaxContext) * 100 >= TELEMETRY_DEFAULTS.contextPressureThresholdPercent;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(64, el.scrollHeight))}px`;
  }, [inputPrompt]);

  return (
    <div className="chat-composer-safe-area px-3 sm:px-6 py-2 sm:py-3 border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shrink-0">
      <form onSubmit={onSubmitPrompt} className="max-w-4xl mx-auto">
        <div
          data-testid="structured-json-composer"
          data-schema-version="2.0"
          className="chat-composer-card rounded-lg border border-zinc-300 dark:border-zinc-800 bg-white dark:bg-zinc-900 focus-within:border-accent transition-colors"
          onPaste={(event) => {
            if (attachDroppedOrPastedImage(event.clipboardData)) event.preventDefault();
          }}
          onDragOver={(event) => {
            if (!onChangeImages || imageAttachDisabled) return;
            if (!dataTransferMayContainFiles(event.dataTransfer) && !firstChatImageFile(event.dataTransfer)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(event) => {
            if (attachDroppedOrPastedImage(event.dataTransfer)) event.preventDefault();
          }}
        >
          {/* Prompt Textarea */}
          <div className="chat-composer-input px-4 pt-3.5 pb-2">
            <textarea
              ref={textareaRef}
              rows={3}
              value={inputPrompt}
              onChange={(e) => onChangePrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (canSend && !isPreparing && !busyInOtherChat && !isStreaming) {
                    onSubmitPrompt(e);
                  }
                }
              }}
              placeholder="Message Octopus... (Shift+Enter for a new line)"
              aria-label="Prompt input"
              title={DIRECTIVE_TEXT.composerHint}
              className="chat-composer-textarea w-full px-1 py-1 text-base sm:text-sm bg-transparent text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none resize-none leading-relaxed overflow-y-auto"
            />
            {onChangeImages && (
              <div className="px-1 pt-2">
                <ChatImageAttach
                  ref={imageAttachRef}
                  images={attachedImages}
                  disabled={imageAttachDisabled}
                  onChange={onChangeImages}
                  onError={onImageError || (() => {})}
                />
              </div>
            )}
            {inputPrompt.trimStart().startsWith('/') && (
              <p className="px-1 text-[0.75rem] text-zinc-500 dark:text-zinc-400" role="note">
                {DIRECTIVE_TEXT.composerHint}
              </p>
            )}
          </div>

          {/* Bottom Controls Bar */}
          <div className="chat-composer-controls flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-t border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-50 dark:bg-zinc-950/60 rounded-b-lg">
            <div
              role="status"
              aria-label="Active context usage"
              data-testid="composer-context-meter"
              title={
                isHighContextPressure
                  ? `The chat is using ${contextUsedPct}% of its available context. Older turns will be saved for later recall.`
                  : contextTrimmed
                  ? `Older turns were saved for later recall to keep this chat responsive. Active context: ${combinedContextTokens.toLocaleString()} / ${safeMaxContext.toLocaleString()} tokens.`
                  : `Estimated context used: ${combinedContextTokens.toLocaleString()} / ${safeMaxContext.toLocaleString()} tokens (${contextUsedPct}%).${contextOverflowTokens > 0 ? ` This draft is ${contextOverflowTokens.toLocaleString()} tokens too long and should be split up.` : ''}`
              }
              className={`chat-composer-context-meter inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs tabular-nums border select-none ${
                isHighContextPressure
                  ? 'bg-rose-500/15 text-rose-400 border-rose-500/40 font-semibold'
                  : contextTrimmed
                  ? 'bg-accent-subtle text-accent border-accent font-medium'
                  : 'bg-zinc-100 dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800'
              }`}
            >
              <Gauge className="w-3 h-3 shrink-0" />
              <span>
                {displayedContextTokens.toLocaleString()} / {safeMaxContext.toLocaleString()} ({contextUsedPct}%)
              </span>
            </div>
            {(isStreaming || isPreparing) && onStopStreaming ? (
              <button
                key="stop"
                type="button"
                onClick={(event) => {
                  event.preventDefault();
                  onStopStreaming();
                }}
                className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white transition-colors shadow-xs cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                key="send"
                type="submit"
                disabled={!canSend || isPreparing || busyInOtherChat}
                aria-label="Send prompt"
                title={busyInOtherChat ? 'Another chat is still replying. Wait for it to finish or stop that response.' : undefined}
                className="ml-auto inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-accent text-zinc-950 disabled:opacity-40 disabled:pointer-events-none transition-all shadow-xs cursor-pointer"
              >
                <span>{busyInOtherChat ? 'Busy elsewhere' : 'Send'}</span>
                <Send className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {contextOverflowTokens > 0 && (
            <p role="alert" className="w-full text-[0.75rem] text-rose-600 dark:text-rose-300">
              This draft is {contextOverflowTokens.toLocaleString()} tokens too long. Split it into smaller messages before sending.
            </p>
          )}
          {busyInOtherChat && (
            <p role="status" className="w-full text-[0.75rem] text-zinc-600 dark:text-zinc-300">
              Another chat is still replying. Your draft is safe here; wait for that response to finish or stop it.
            </p>
          )}
        </div>
      </form>
    </div>
  );
};
