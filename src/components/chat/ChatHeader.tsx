import React, { useState, useEffect } from 'react';
import {
  Pencil,
  Check,
  X,
  RotateCcw,
  BarChart2,
  Download,
  Database,
  Globe
} from 'lucide-react';
import { WorkspaceSession } from '../../data/seedData';
import { WorkspaceBranding } from '../../utils/workspaceTypes';
import { ProviderOption } from '../ChatView';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';
import { GENERATION_DEFAULTS } from '../../data/runtimeDefaults';

interface ChatHeaderProps {
  thinkingEnabled?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  session: WorkspaceSession;
  providers?: ProviderOption[];
  providersLoaded?: boolean;
  totalSessionTokens?: number;
  messageCount?: number;
  onUpdateSession: (updates: Partial<WorkspaceSession>) => void;
  onOpenContextInspector?: () => void;
  onOpenTokenAnalytics: () => void;
  onForkSession?: () => void;
  onExportMarkdown?: () => void;
  onDownloadChatDebug?: () => void;
  isDownloadingChatDebug?: boolean;
  onClearSessionMessages: () => void;
  activeProviderId?: string;
  activeModelId?: string;
  branding?: WorkspaceBranding;
  onOpenAnalyticsTab?: () => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  thinkingEnabled = GENERATION_DEFAULTS.thinkingEnabled,
  reasoningEffort = GENERATION_DEFAULTS.reasoningEffort,
  session,
  messageCount = 0,
  onUpdateSession,
  onClearSessionMessages,
  onOpenTokenAnalytics,
  onDownloadChatDebug,
  isDownloadingChatDebug = false
}) => {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(session.title);
  const [isConfirmingClear, setIsConfirmingClear] = useState(false);

  useEffect(() => {
    setTitleDraft(session.title);
    setIsEditingTitle(false);
    setIsConfirmingClear(false);
  }, [session.id, session.title]);

  useEffect(() => {
    if (messageCount === 0) {
      setIsConfirmingClear(false);
    }
  }, [messageCount]);

  const handleTitleSave = () => {
    if (titleDraft.trim() && titleDraft !== session.title) {
      onUpdateSession({ title: titleDraft.trim() });
    }
    setIsEditingTitle(false);
  };

  return (
    <header className="chat-header min-h-14 px-3 sm:px-5 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-zinc-950/95 backdrop-blur-xs flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0 relative z-30 select-none">
      <div className="chat-header-title flex items-center gap-2 min-w-0 sm:min-w-[180px] flex-1">
        {isEditingTitle ? (
          <div className="flex items-center gap-1.5 min-w-0 w-full">
            <input
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleTitleSave();
                if (e.key === 'Escape') {
                  setTitleDraft(session.title);
                  setIsEditingTitle(false);
                }
              }}
              autoFocus
              className="min-w-0 flex-1 text-sm font-semibold px-2 py-0.5 rounded border border-accent bg-stone-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleTitleSave}
              className="shrink-0 p-1 rounded text-accent hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              title="Save chat title"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setTitleDraft(session.title);
                setIsEditingTitle(false);
              }}
              className="shrink-0 p-1 rounded text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
              title="Cancel title editing"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 group min-w-0">
            <h1 className="font-heading text-[0.9375rem] font-semibold tracking-tight text-zinc-900 dark:text-stone-100 truncate">
              {session.title}
            </h1>
            <button
              type="button"
              onClick={() => setIsEditingTitle(true)}
              title="Rename conversation"
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 shrink-0 p-1 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-opacity cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      <div className="chat-header-actions flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 max-w-full">
        <span
          role="status"
          aria-label="Memory is always on"
          data-testid="chat-memory-status"
          title="Octopus can use saved instructions and remembered information"
          className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
        >
          <Database className="memory-indicator-pulse h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
          <span>Memory</span>
        </span>

        <button
          type="button"
          data-testid="chat-web-search-toggle"
          aria-pressed={session.webSearchEnabled === true}
          onClick={() => onUpdateSession({ webSearchEnabled: session.webSearchEnabled !== true })}
          title={session.webSearchEnabled === true
            ? 'Turn off web search for this chat'
            : 'Allow Octopus to search the web in this chat'}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
            session.webSearchEnabled === true
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-zinc-200 bg-stone-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
          }`}
        >
          <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Web Search</span>
          <span className="font-mono opacity-80">{session.webSearchEnabled === true ? 'On' : 'Off'}</span>
        </button>

        <label
          data-testid="chat-thinking-control"
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 px-2 py-1 text-xs text-zinc-600 dark:text-zinc-300 shadow-xs"
        >
          <span className="font-medium">Thinking:</span>
          <select
            aria-label="Chat reasoning effort"
            value={(session.thinkingEnabled ?? thinkingEnabled) ? (session.reasoningEffort ?? reasoningEffort) : 'off'}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'off') onUpdateSession({ thinkingEnabled: false });
              else if (value === 'low' || value === 'medium' || value === 'high') {
                onUpdateSession({ thinkingEnabled: true, reasoningEffort: value });
              }
            }}
            className="bg-transparent text-xs font-medium text-zinc-800 dark:text-zinc-200 focus:outline-none cursor-pointer"
          >
            <option value="off">Off</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </label>
        {onOpenTokenAnalytics && (
          <button
            type="button"
            onClick={onOpenTokenAnalytics}
            title="See token use and available context"
            aria-label="See token use"
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
          >
            <BarChart2 className="w-3.5 h-3.5 text-accent shrink-0" />
            <span className="hidden sm:inline font-sans">Tokens</span>
          </button>
        )}

        {onDownloadChatDebug && (
          <button
            type="button"
            data-testid="download-chat-btn"
            onClick={onDownloadChatDebug}
            disabled={isDownloadingChatDebug}
            title={isDownloadingChatDebug ? 'Preparing the diagnostic file...' : 'Download this chat and its diagnostics as JSON'}
            aria-label="Download Chat for Debugging"
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 disabled:opacity-50 disabled:pointer-events-none transition-colors cursor-pointer whitespace-nowrap shadow-xs"
          >
            <Download className="w-3.5 h-3.5 text-accent shrink-0" />
            <span className="hidden sm:inline font-sans">{isDownloadingChatDebug ? 'Preparing' : 'Download'}</span>
          </button>
        )}

        <button
          type="button"
          data-testid="clear-chat-trigger-btn"
          disabled={messageCount === 0}
          onClick={() => {
            if (messageCount > 0) setIsConfirmingClear(true);
          }}
          title={messageCount > 0 ? 'Remove all messages from this chat' : 'This chat is already empty'}
          aria-label="Reset chat"
          className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer whitespace-nowrap shadow-xs"
        >
          <RotateCcw className="w-3.5 h-3.5 text-accent shrink-0" />
          <span className="hidden sm:inline font-sans">Reset</span>
        </button>

        <ConfirmDeleteModal
          isOpen={isConfirmingClear}
          onClose={() => setIsConfirmingClear(false)}
          onConfirm={() => {
            setIsConfirmingClear(false);
            onClearSessionMessages();
          }}
          title="Clear chat?"
          description="Are you sure you want to clear all messages in this conversation? The other chats are not affected."
          confirmLabel="Confirm"
          testId="clear-chat-confirmation"
          confirmTestId="confirm-clear-chat-btn"
          data-testid="clear-chat-confirmation"
          data-confirm-testid="confirm-clear-chat-btn"
        />
        {/* data-testid="confirm-clear-chat-btn" */}
      </div>
    </header>
  );
};
