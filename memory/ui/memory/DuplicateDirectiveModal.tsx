import React from 'react';
import { Copy } from 'lucide-react';
import { DUPLICATE_DIRECTIVE_TEXT } from '../../data/memoryUiText';
import type { PendingDuplicateDirective } from '../../hooks/useAppHandlers';

export type DuplicateDirectiveChoice =
  | { kind: 'save' }
  | { kind: 'update'; memoryId: string }
  | { kind: 'cancel' };

interface DuplicateDirectiveModalProps {
  pending: PendingDuplicateDirective;
  onResolve: (choice: DuplicateDirectiveChoice) => void;
}

export const DuplicateDirectiveModal: React.FC<DuplicateDirectiveModalProps> = ({ pending, onResolve }) => (
  <div
    className="app-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
    role="dialog"
    aria-modal="true"
    aria-labelledby="duplicate-directive-title"
    data-testid="duplicate-directive-modal"
    onKeyDown={(event) => { if (event.key === 'Escape') onResolve({ kind: 'cancel' }); }}
  >
    <div className="app-modal-panel w-full max-w-lg max-h-[85dvh] flex flex-col rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden">
      <div className="px-5 pt-5 pb-3 flex items-start gap-3">
        <div className="p-2 rounded-lg bg-accent/10 text-accent shrink-0">
          <Copy className="w-4 h-4" />
        </div>
        <div className="min-w-0">
          <h2 id="duplicate-directive-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {DUPLICATE_DIRECTIVE_TEXT.title}
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{DUPLICATE_DIRECTIVE_TEXT.description}</p>
        </div>
      </div>

      <div className="px-5 pb-3 space-y-3 overflow-y-auto">
        <div className="rounded-xl border border-accent/30 bg-accent/5 p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">{DUPLICATE_DIRECTIVE_TEXT.newLabel}</div>
          <div className="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">{pending.directive.key}</div>
          <p className="mt-0.5 text-sm text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words">{pending.directive.fact}</p>
        </div>

        {pending.matches.map((match) => (
          <div key={match.memoryId} className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{match.key}</span>
              <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-accent/10 text-accent tabular-nums">
                {DUPLICATE_DIRECTIVE_TEXT.similarity(match.similarity)}
              </span>
              {!match.isActive && (
                <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">
                  {DUPLICATE_DIRECTIVE_TEXT.offBadge}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words">{match.fact}</p>
            <button
              type="button"
              onClick={() => onResolve({ kind: 'update', memoryId: match.memoryId })}
              className="mt-2 px-3 py-1.5 rounded-lg bg-accent text-white text-xs font-medium hover:opacity-90 cursor-pointer"
            >
              {DUPLICATE_DIRECTIVE_TEXT.updateExisting}
            </button>
          </div>
        ))}
      </div>

      <div className="app-dialog-actions px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
        <button
          type="button"
          autoFocus
          onClick={() => onResolve({ kind: 'cancel' })}
          className="px-3 py-1.5 rounded-lg text-sm text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          {DUPLICATE_DIRECTIVE_TEXT.cancel}
        </button>
        <button
          type="button"
          onClick={() => onResolve({ kind: 'save' })}
          className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-sm font-medium text-zinc-800 dark:text-zinc-200 hover:border-accent/50 cursor-pointer"
        >
          {DUPLICATE_DIRECTIVE_TEXT.saveAnyway}
        </button>
      </div>
    </div>
  </div>
);
