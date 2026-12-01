import React, { useEffect, useRef } from 'react';
import {
  Send,
  Square,
  Globe,
  Gauge
} from 'lucide-react';
import { WorkspaceSession } from '../../data/seedData';
import { HARDWARE_DEFAULTS, TELEMETRY_DEFAULTS } from '../../data/runtimeDefaults';
import { DIRECTIVE_TEXT } from '../../data/memoryUiText';
import { estimateTokenCount } from '../../utils/tokens';
import { OctopusIcon } from '../layout/OctopusIcon';

interface ChatComposerProps {
  session: WorkspaceSession;
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  inputPrompt: string;
  onChangePrompt: (val: string) => void;
  onSubmitPrompt: (e: React.FormEvent) => void;
  isStreaming: boolean;
  busyInOtherChat?: boolean;
  isPreparing?: boolean;
  onStopStreaming?: () => void;
  onUpdateSession: (updates: Partial<WorkspaceSession>) => void;
  sessionUsedTokens?: number;
  contextTrimmed?: boolean;
  maxContextTokens?: number;
}

const chipClass = (active: boolean) => `inline-flex items-center gap-1 px-2 py-1 rounded-md text-[0.75rem] font-medium border transition-colors cursor-pointer ${
  active
    ? 'bg-accent text-zinc-950 border-accent font-semibold'
    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800'
}`;

export const ChatComposer: React.FC<ChatComposerProps> = ({
  session,
  thinkingEnabled = true,
  reasoningEffort = 'medium',
  inputPrompt,
  onChangePrompt,
  onSubmitPrompt,
  isStreaming,
  busyInOtherChat = false,
  isPreparing = false,
  onStopStreaming,
  onUpdateSession,
  sessionUsedTokens = 0,
  contextTrimmed = false,
  maxContextTokens = HARDWARE_DEFAULTS.contextSize
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const webSearchOn = session.webSearchEnabled === true;
  const effort = session.reasoningEffort ?? reasoningEffort;
  const reasoningLabel = (session.thinkingEnabled ?? thinkingEnabled)
    ? effort.charAt(0).toUpperCase() + effort.slice(1)
    : 'Off';

  const draftTokens = inputPrompt.trim() ? estimateTokenCount(inputPrompt) : 0;
  const combinedContextTokens = sessionUsedTokens + draftTokens;
  const safeMaxContext = Math.max(HARDWARE_DEFAULTS.minContextSize, maxContextTokens);
  const contextUsedPct = Math.min(100, Math.round((combinedContextTokens / safeMaxContext) * 1000) / 10);
  const isHighContextPressure =
    (combinedContextTokens / safeMaxContext) * 100 >= TELEMETRY_DEFAULTS.contextPressureThresholdPercent;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(220, Math.max(72, el.scrollHeight))}px`;
  }, [inputPrompt]);

  return (
    <div className="chat-composer-safe-area px-4 sm:px-6 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shrink-0">
      <form onSubmit={onSubmitPrompt} className="max-w-4xl mx-auto">
        <div
          data-testid="structured-json-composer"
          data-schema-version="2.0"
          className="rounded-lg border border-zinc-300 dark:border-zinc-800 bg-white dark:bg-zinc-900 focus-within:border-accent transition-colors"
        >
          {/* Prompt Textarea */}
          <div className="px-4 pt-3.5 pb-2">
            <textarea
              ref={textareaRef}
              rows={3}
              value={inputPrompt}
              onChange={(e) => onChangePrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (inputPrompt.trim() && !isPreparing && !busyInOtherChat && !isStreaming) {
                    onSubmitPrompt(e);
                  }
                }
              }}
              placeholder="Message Octopus... (Shift+Enter for newline)"
              aria-label="Prompt input"
              title={DIRECTIVE_TEXT.composerHint}
              className="w-full px-1 py-1 text-base sm:text-sm bg-transparent text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:outline-none resize-none leading-relaxed max-h-56 overflow-y-auto"
            />
            {inputPrompt.trimStart().startsWith('/') && (
              <p className="px-1 text-[0.75rem] text-zinc-500 dark:text-zinc-400" role="note">
                {DIRECTIVE_TEXT.composerHint}
              </p>
            )}
          </div>

          {/* Bottom Controls Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-t border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-50 dark:bg-zinc-950/60 rounded-b-lg">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                role="status"
                aria-label="Memory is always on"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[0.75rem] font-medium border border-accent bg-accent-subtle text-accent"
              >
                <OctopusIcon className="w-3 h-3" />
                <span>Memory always on</span>
              </span>

              <span className="px-2 py-1 text-[0.75rem] text-zinc-500 dark:text-zinc-400" title="Change thinking in the chat header">
                Reasoning: {reasoningLabel}
              </span>

              <button
                type="button"
                aria-pressed={webSearchOn}
                onClick={() => onUpdateSession({ webSearchEnabled: !webSearchOn })}
                title={webSearchOn ? 'Live web search is enabled for this chat (click to disable)' : 'Live web search is disabled for this chat (click to enable)'}
                className={chipClass(webSearchOn)}
              >
                <Globe className="w-3 h-3" />
                <span>Web Search</span>
                <span className="font-mono opacity-80">{webSearchOn ? 'On' : 'Off'}</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <div
                role="status"
                aria-label="Active context usage"
                data-testid="composer-context-meter"
                title={
                  isHighContextPressure
                    ? `Context pressure >= ${TELEMETRY_DEFAULTS.contextPressureThresholdPercent}% (${combinedContextTokens.toLocaleString()} / ${safeMaxContext.toLocaleString()} tokens). Older turns will compact and index via Nomic.`
                    : contextTrimmed
                    ? `Context compacted: oldest turns were trimmed from the active window and indexed to the vector DB via Nomic. Active context: ${combinedContextTokens.toLocaleString()} / ${safeMaxContext.toLocaleString()} tokens (${contextUsedPct}%).`
                    : `Estimated active context: ${combinedContextTokens.toLocaleString()} / ${safeMaxContext.toLocaleString()} tokens (${contextUsedPct}%).`
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs tabular-nums border select-none ${
                  isHighContextPressure
                    ? 'bg-rose-500/15 text-rose-400 border-rose-500/40 font-semibold'
                    : contextTrimmed
                    ? 'bg-accent-subtle text-accent border-accent font-medium'
                    : 'bg-zinc-100 dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400 border-zinc-200 dark:border-zinc-800'
                }`}
              >
                <Gauge className="w-3 h-3 shrink-0" />
                <span>
                  {combinedContextTokens.toLocaleString()} / {safeMaxContext.toLocaleString()} ({contextUsedPct}%)
                </span>
              </div>
              {isStreaming && onStopStreaming ? (
                <button
                  type="button"
                  onClick={onStopStreaming}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white transition-colors shadow-xs cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!inputPrompt.trim() || isPreparing || busyInOtherChat}
                  aria-label="Send prompt"
                  title={busyInOtherChat ? 'Another chat is responding. Wait for it to finish or press Stop there.' : undefined}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-accent text-zinc-950 disabled:opacity-40 disabled:pointer-events-none transition-all shadow-xs cursor-pointer"
                >
                  <span>{busyInOtherChat ? 'Busy elsewhere' : 'Send'}</span>
                  <Send className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
};
