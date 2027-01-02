import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Radar, BookmarkPlus, Check, Code, Layers } from 'lucide-react';
import type { MemoryFactInput } from '../../utils/workspaceTypes';
import { MEMORY_PROBE_DEFAULTS } from '../../data/runtimeDefaults';
import { MEMORY_PROBE_TEXT } from '../../data/memoryUiText';
import { buildDirectiveMemory } from '../../utils/memory/directiveCommand';
import { DatabaseRecordList, type DatabaseQueryResponse } from './DatabaseRecordList';

type ProbeScope = 'all' | 'memories' | 'conversations';
type SearchMode = 'meaning' | 'exact';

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
  memories: MemoryFactInput[];
  onSaveDirective: (directive: Omit<MemoryFactInput, 'id'>) => void;
}

const selectClass = 'px-2 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100';

export const MemoryProbePanel: React.FC<MemoryProbePanelProps> = ({ memories, onSaveDirective }) => {
  const [mode, setMode] = useState<SearchMode>('meaning');
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ProbeScope>('all');
  const [topK, setTopK] = useState<number>(MEMORY_PROBE_DEFAULTS.userTopK);
  const [collection, setCollection] = useState('all');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [limit, setLimit] = useState<number>(MEMORY_PROBE_TEXT.limitOptions[1]);
  const [viewMode, setViewMode] = useState<'cards' | 'json'>('cards');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProbeResponse | null>(null);
  const [dbResult, setDbResult] = useState<DatabaseQueryResponse | null>(null);
  const requestSeqRef = useRef(0);
  const savedFacts = new Set(memories.map((memory) => memory.fact));

  const runDatabaseQuery = useCallback(async (text: string) => {
    const sequence = ++requestSeqRef.current;
    setRunning(true);
    setError('');
    try {
      const response = await fetch('/api/local-db/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ collection, filter: text.trim(), limit, sortOrder })
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json() as DatabaseQueryResponse;
      if (sequence === requestSeqRef.current) setDbResult(payload);
    } catch (queryError) {
      if (sequence !== requestSeqRef.current) return;
      setDbResult(null);
      setError(`${MEMORY_PROBE_TEXT.queryFailed}: ${queryError instanceof Error ? queryError.message : String(queryError)}`);
    } finally {
      if (sequence === requestSeqRef.current) setRunning(false);
    }
  }, [collection, limit, sortOrder]);

  const queryRef = useRef(query);
  queryRef.current = query;
  useEffect(() => {
    if (mode === 'exact') void runDatabaseQuery(queryRef.current);
  }, [mode, runDatabaseQuery]);

  const runProbe = async () => {
    const sequence = ++requestSeqRef.current;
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
      if (sequence === requestSeqRef.current) setResult(body as ProbeResponse);
    } catch (probeError) {
      if (sequence !== requestSeqRef.current) return;
      setResult(null);
      setError(`${MEMORY_PROBE_TEXT.failed}: ${probeError instanceof Error ? probeError.message : String(probeError)}`);
    } finally {
      if (sequence === requestSeqRef.current) setRunning(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (running) return;
    if (mode === 'exact') {
      void runDatabaseQuery(query);
    } else if (query.trim()) {
      void runProbe();
    }
  };

  const switchMode = (next: SearchMode) => {
    if (next === mode) return;
    requestSeqRef.current++;
    setRunning(false);
    setError('');
    setMode(next);
  };

  const saveHit = (hit: ProbeHit) => {
    try {
      onSaveDirective(buildDirectiveMemory(hit.text, hit.sessionId));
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

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="radiogroup" aria-label={MEMORY_PROBE_TEXT.modeLabel}
          className="inline-flex rounded-lg p-0.5 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
          {MEMORY_PROBE_TEXT.modes.map((option) => (
            <button key={option.value} type="button" role="radio" aria-checked={mode === option.value}
              title={option.hint} onClick={() => switchMode(option.value as SearchMode)}
              className={`px-3 py-1 rounded text-xs cursor-pointer ${mode === option.value ? 'bg-accent text-zinc-950 font-semibold' : 'text-zinc-600 dark:text-zinc-400'}`}>
              {option.label}
            </button>
          ))}
        </div>
        {mode === 'exact' && (
          <div role="group" aria-label={MEMORY_PROBE_TEXT.viewLabel}
            className="inline-flex rounded-lg p-0.5 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
            <button type="button" onClick={() => setViewMode('cards')} aria-pressed={viewMode === 'cards'}
              className={`px-2.5 py-1 rounded text-xs cursor-pointer inline-flex items-center gap-1 ${viewMode === 'cards' ? 'bg-accent text-zinc-950 font-semibold' : 'text-zinc-600 dark:text-zinc-400'}`}>
              <Layers className="w-3 h-3" />Cards
            </button>
            <button type="button" onClick={() => setViewMode('json')} aria-pressed={viewMode === 'json'}
              className={`px-2.5 py-1 rounded text-xs cursor-pointer inline-flex items-center gap-1 ${viewMode === 'json' ? 'bg-accent text-zinc-950 font-semibold' : 'text-zinc-600 dark:text-zinc-400'}`}>
              <Code className="w-3 h-3" />Raw JSON
            </button>
          </div>
        )}
      </div>

      <form onSubmit={submit} className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={mode === 'exact' ? MEMORY_PROBE_TEXT.exactPlaceholder : MEMORY_PROBE_TEXT.queryPlaceholder}
          aria-label={MEMORY_PROBE_TEXT.queryLabel}
          maxLength={MEMORY_PROBE_DEFAULTS.maxQueryChars}
          className="flex-1 min-w-0 px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-transparent text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-accent"
        />
        <div className="flex flex-wrap gap-2">
          {mode === 'meaning' ? (
            <>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as ProbeScope)}
                aria-label={MEMORY_PROBE_TEXT.scopeLabel}
                className={selectClass}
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
                className={selectClass}
              >
                {MEMORY_PROBE_DEFAULTS.userTopKOptions.map((count) => (
                  <option key={count} value={count}>{MEMORY_PROBE_TEXT.topKOption(count)}</option>
                ))}
              </select>
            </>
          ) : (
            <>
              <select value={collection} onChange={(e) => setCollection(e.target.value)}
                aria-label={MEMORY_PROBE_TEXT.collectionLabel} className={selectClass}>
                {MEMORY_PROBE_TEXT.collections.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <select value={sortOrder} onChange={(e) => setSortOrder(e.target.value as 'asc' | 'desc')}
                aria-label={MEMORY_PROBE_TEXT.sortLabel} className={selectClass}>
                <option value="desc">Newest first</option>
                <option value="asc">Oldest first</option>
              </select>
              <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}
                aria-label={MEMORY_PROBE_TEXT.limitLabel} className={selectClass}>
                {MEMORY_PROBE_TEXT.limitOptions.map((count) => (
                  <option key={count} value={count}>{count} rows</option>
                ))}
              </select>
            </>
          )}
          <button
            type="submit"
            disabled={(mode === 'meaning' && !query.trim()) || running}
            className="px-3 py-2 rounded-lg bg-accent text-zinc-950 text-sm font-semibold disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {mode === 'exact'
              ? (running ? MEMORY_PROBE_TEXT.queryRunning : MEMORY_PROBE_TEXT.querySubmit)
              : (running ? MEMORY_PROBE_TEXT.running : MEMORY_PROBE_TEXT.submit)}
          </button>
        </div>
      </form>

      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}

      {mode === 'exact' && dbResult && (
        <DatabaseRecordList result={dbResult} collection={collection} viewMode={viewMode} />
      )}

      {mode === 'meaning' && result && (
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
                    disabled={savedFacts.has(hit.text.trim())}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 text-[0.75rem] text-zinc-700 dark:text-zinc-200 hover:border-accent disabled:opacity-60 cursor-pointer disabled:cursor-default"
                  >
                    {savedFacts.has(hit.text.trim())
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
