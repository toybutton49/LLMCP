import React, { useState } from 'react';
import { Radar, BookmarkPlus, Check } from 'lucide-react';
import type { MemoryFactInput } from '../../utils/workspaceTypes';
import { MEMORY_PROBE_DEFAULTS } from '../../data/runtimeDefaults';
import { MEMORY_PROBE_TEXT } from '../../data/memoryUiText';
import { buildDirectiveMemory } from '../../utils/memory/directiveCommand';

type ProbeScope = 'all' | 'memories' | 'conversations';

interface ProbeHit {
  cuid: string;
  recordType: string;
  role?: string;
  title: string;
  text: string;
  sessionId?: string;
  sessionTitle?: string;
  cosineScore: number;
  hybridScore: number;
  createdAt: string;
}

interface ProbeResponse {
  query: string;
  scope: ProbeScope;
  minScore: number;
  model: string;
  dimensions: number;
  totalIndexedRecords: number;
  searchedRecords: number;
  durationMs: number;
  hits: ProbeHit[];
}

interface MemoryProbePanelProps {
  onSaveDirective: (directive: Omit<MemoryFactInput, 'id'>) => void;
}

export const MemoryProbePanel: React.FC<MemoryProbePanelProps> = ({ onSaveDirective }) => {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ProbeScope>('all');
  const [topK, setTopK] = useState<number>(MEMORY_PROBE_DEFAULTS.userTopK);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProbeResponse | null>(null);
  const [savedCuids, setSavedCuids] = useState<Set<string>>(new Set());

  const runProbe = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!query.trim() || running) return;
    setRunning(true);
    setError('');
    try {
      const response = await fetch('/api/memory/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ query: query.trim(), scope, topK })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`);
      setResult(body as ProbeResponse);
      setSavedCuids(new Set());
    } catch (probeError) {
      setResult(null);
      setError(`${MEMORY_PROBE_TEXT.failed}: ${probeError instanceof Error ? probeError.message : String(probeError)}`);
    } finally {
      setRunning(false);
    }
  };

  const saveHit = (hit: ProbeHit) => {
    try {
      onSaveDirective(buildDirectiveMemory(hit.text, hit.sessionId));
      setSavedCuids((prev) => new Set(prev).add(hit.cuid));
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  };

  return (
    <section
      aria-label={MEMORY_PROBE_TEXT.heading}
      className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-4 space-y-3"
    >
      <div>
        <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
          <Radar className="w-4 h-4 text-accent" />
          <span>{MEMORY_PROBE_TEXT.heading}</span>
        </h2>
        <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">{MEMORY_PROBE_TEXT.description}</p>
      </div>

      <form onSubmit={runProbe} className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={MEMORY_PROBE_TEXT.queryPlaceholder}
          aria-label={MEMORY_PROBE_TEXT.queryLabel}
          maxLength={MEMORY_PROBE_DEFAULTS.maxQueryChars}
          className="flex-1 min-w-0 px-3 py-2 text-base sm:text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-transparent text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-accent"
        />
        <div className="flex gap-2">
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value as ProbeScope)}
            aria-label={MEMORY_PROBE_TEXT.scopeLabel}
            className="px-2 py-2 text-base sm:text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
          >
            {MEMORY_PROBE_TEXT.scopes.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <select
            value={topK}
            onChange={(e) => setTopK(Number(e.target.value))}
            aria-label={MEMORY_PROBE_TEXT.topKLabel}
            title={MEMORY_PROBE_TEXT.topKLabel}
            className="px-2 py-2 text-base sm:text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
          >
            {MEMORY_PROBE_DEFAULTS.userTopKOptions.map((count) => (
              <option key={count} value={count}>{MEMORY_PROBE_TEXT.topKOption(count)}</option>
            ))}
          </select>
          <button
            type="submit"
            disabled={!query.trim() || running}
            className="px-3 py-2 rounded-lg bg-accent text-zinc-950 text-sm font-semibold disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {running ? MEMORY_PROBE_TEXT.running : MEMORY_PROBE_TEXT.submit}
          </button>
        </div>
      </form>

      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}

      {result && (
        <div className="space-y-2" aria-live="polite">
          <p className="text-[0.75rem] font-mono text-zinc-500 dark:text-zinc-400">
            {MEMORY_PROBE_TEXT.summary(result.searchedRecords, result.totalIndexedRecords, result.hits.length,
              result.durationMs, result.model, result.dimensions)}
          </p>
          {result.hits.length === 0 && (
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              {MEMORY_PROBE_TEXT.noHits(result.searchedRecords, result.minScore)}
            </p>
          )}
          <ul
            data-testid="memory-probe-results"
            aria-label={MEMORY_PROBE_TEXT.resultsListLabel}
            tabIndex={0}
            className="space-y-2 max-h-[50vh] overflow-y-auto overscroll-contain pr-1 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent rounded-lg"
          >
            {result.hits.map((hit) => (
              <li key={hit.cuid} className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] font-mono text-zinc-500 dark:text-zinc-400">
                  <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                    {MEMORY_PROBE_TEXT.recordTypeLabels[hit.recordType] || hit.recordType}
                  </span>
                  <span>{hit.cuid}</span>
                  <span>{MEMORY_PROBE_TEXT.cosineLabel} {hit.cosineScore.toFixed(3)}</span>
                  <span>{MEMORY_PROBE_TEXT.hybridLabel} {hit.hybridScore.toFixed(3)}</span>
                  {hit.sessionTitle && <span className="truncate max-w-[16rem]">{hit.sessionTitle}</span>}
                </div>
                <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">{hit.title}</p>
                <p className="text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words">{hit.text}</p>
                {hit.recordType !== 'memory_directive' && (
                  <button
                    type="button"
                    onClick={() => saveHit(hit)}
                    disabled={savedCuids.has(hit.cuid)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 text-[0.75rem] text-zinc-700 dark:text-zinc-200 hover:border-accent disabled:opacity-60 cursor-pointer disabled:cursor-default"
                  >
                    {savedCuids.has(hit.cuid)
                      ? <><Check className="w-3 h-3" />{MEMORY_PROBE_TEXT.saved}</>
                      : <><BookmarkPlus className="w-3 h-3" />{MEMORY_PROBE_TEXT.saveAsDirective}</>}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};
