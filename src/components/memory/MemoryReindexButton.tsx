import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { MEMORY_DIRECTIVE_DEFAULTS } from '../../data/runtimeDefaults';
import { REINDEX_TEXT } from '../../data/memoryUiText';

interface ReindexProgress {
  state: 'idle' | 'running' | 'done' | 'error';
  done: number;
  total: number;
  error?: string;
}

/** One click sends every directive and conversation turn back through Nomic, with live progress. */
export const MemoryReindexButton: React.FC<{ onNotice?: (text: string) => void }> = ({ onNotice }) => {
  const [progress, setProgress] = useState<ReindexProgress | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;

  const clearPollTimer = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };

  const poll = async (): Promise<void> => {
    if (!mountedRef.current) return;
    clearPollTimer();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch('/api/memory/reindex', { cache: 'no-store', signal: controller.signal });
      const status = await response.json() as ReindexProgress;
      if (!mountedRef.current || controller.signal.aborted) return;
      setProgress(status);
      if (status.state === 'running') {
        timer.current = setTimeout(() => { void poll(); }, MEMORY_DIRECTIVE_DEFAULTS.reindexPollMs);
      } else if (status.state === 'done') {
        noticeRef.current?.(REINDEX_TEXT.done(status.total));
      } else if (status.state === 'error') {
        noticeRef.current?.(REINDEX_TEXT.failed(status.error || ''));
      }
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setProgress(null);
      noticeRef.current?.(REINDEX_TEXT.failed(error instanceof Error ? error.message : String(error)));
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    // Picks up a re-index already running (for example after switching tabs).
    void fetch('/api/memory/reindex', { cache: 'no-store', signal: controller.signal })
      .then((response) => response.json() as Promise<ReindexProgress>)
      .then((status) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        if (status.state === 'running') {
          setProgress(status);
          timer.current = setTimeout(() => { void poll(); }, MEMORY_DIRECTIVE_DEFAULTS.reindexPollMs);
        }
      })
      .catch(() => undefined);
    return () => {
      mountedRef.current = false;
      clearPollTimer();
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const start = async () => {
    if (!mountedRef.current) return;
    clearPollTimer();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch('/api/memory/reindex', { method: 'POST', signal: controller.signal });
      const status = await response.json() as ReindexProgress & { error?: string };
      if (!mountedRef.current || controller.signal.aborted) return;
      if (response.status === 409) noticeRef.current?.(REINDEX_TEXT.busy);
      else if (!response.ok) throw new Error(status.error || `HTTP ${response.status}`);
      setProgress(status);
      timer.current = setTimeout(() => { void poll(); }, MEMORY_DIRECTIVE_DEFAULTS.reindexPollMs);
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted) return;
      noticeRef.current?.(REINDEX_TEXT.failed(error instanceof Error ? error.message : String(error)));
    }
  };

  const running = progress?.state === 'running';
  return (
    <button
      type="button"
      data-testid="memory-reindex-button"
      onClick={() => { void start(); }}
      disabled={running}
      title={REINDEX_TEXT.title}
      aria-live="polite"
      className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 hover:border-accent/50 flex items-center gap-1.5 cursor-pointer disabled:cursor-progress disabled:opacity-80 tabular-nums"
    >
      <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin text-accent' : ''}`} />
      <span>{running ? REINDEX_TEXT.running(progress.done, progress.total) : REINDEX_TEXT.button}</span>
    </button>
  );
};
