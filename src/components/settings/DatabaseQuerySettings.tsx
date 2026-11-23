import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Database,
  Search,
  RefreshCw,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  Layers,
  Code,
  X
} from 'lucide-react';
import { getRecordSummary } from '../database/databaseFormatters';

export interface QueryResponse {
  collection: string;
  databasePath?: string;
  totalCount: number;
  matchedCount: number;
  executionMs: number;
  records: Array<Record<string, unknown>>;
}

const COLLECTIONS = [
  { id: 'all', label: 'All Collections' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'messages', label: 'Messages' },
  { id: 'memories', label: 'Memories' },
  { id: 'engineSettings', label: 'Engine Config' }
];

export const DatabaseQuerySettings: React.FC = () => {
  const [collection, setCollection] = useState('sessions');
  const [filterText, setFilterText] = useState('');
  const [queryError, setQueryError] = useState('');
  const [limit, setLimit] = useState(25);
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [viewMode, setViewMode] = useState<'cards' | 'json'>('cards');
  const [result, setResult] = useState<QueryResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const requestSeqRef = useRef(0);

  const runQueryAction = useCallback(async () => {
    const sequence = ++requestSeqRef.current;
    setIsLoading(true);
    setQueryError('');
    try {
      const response = await fetch('/api/local-db/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collection, filter: filterText.trim(), limit, sortOrder })
      });
      if (!response.ok) throw new Error(`Database query returned HTTP ${response.status}.`);
      const payload = await response.json() as QueryResponse;
      if (sequence === requestSeqRef.current) setResult(payload);
    } catch (error) {
      if (sequence !== requestSeqRef.current) return;
      setResult(null);
      setQueryError(error instanceof Error ? error.message : String(error));
    } finally {
      if (sequence === requestSeqRef.current) setIsLoading(false);
    }
  }, [collection, filterText, limit, sortOrder]);

  useEffect(() => {
    void runQueryAction();
  }, [runQueryAction]);

  const handleCopyRecord = (id: string, record: unknown) => {
    navigator.clipboard.writeText(JSON.stringify(record, null, 2));
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="p-5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <Database className="w-4 h-4 text-accent" />
            <span>Local Database Query Explorer</span>
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Inspect persisted chat, memory, and settings records.
            {result?.databasePath ? ` Database file: ${result.databasePath}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isLoading && (
            <span role="status" className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-accent" />
              <span>Searching...</span>
            </span>
          )}
          <div className="inline-flex rounded-lg p-0.5 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
            <button type="button" onClick={() => setViewMode('cards')} aria-pressed={viewMode === 'cards'}
              className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer flex items-center gap-1 ${viewMode === 'cards' ? 'bg-accent text-zinc-950 font-semibold shadow-xs' : 'text-zinc-500 dark:text-zinc-400'}`}>
              <Layers className="w-3 h-3" /><span>Cards</span>
            </button>
            <button type="button" onClick={() => setViewMode('json')} aria-pressed={viewMode === 'json'}
              className={`px-2.5 py-1 rounded text-xs transition-colors cursor-pointer flex items-center gap-1 ${viewMode === 'json' ? 'bg-accent text-zinc-950 font-semibold shadow-xs' : 'text-zinc-500 dark:text-zinc-400'}`}>
              <Code className="w-3 h-3" /><span>Raw JSON</span>
            </button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5" aria-label="Database collections">
        {COLLECTIONS.map((item) => (
          <button key={item.id} type="button" onClick={() => setCollection(item.id)}
            className={`px-2.5 py-1 rounded-md text-xs font-mono cursor-pointer transition-colors ${collection === item.id ? 'bg-accent text-zinc-950 font-semibold shadow-xs' : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400'}`}>
            {item.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="sm:col-span-2 relative">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input type="text" value={filterText} onChange={(event) => setFilterText(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void runQueryAction(); }}
            placeholder="Filter records by keyword, ID, or field value..." aria-label="Filter database records"
            className="w-full pl-8 pr-8 py-1.5 text-xs font-mono rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100" />
          {filterText && (
            <button type="button" onClick={() => setFilterText('')} aria-label="Clear filter"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <select aria-label="Sort order" value={sortOrder} onChange={(event) => setSortOrder(event.target.value as 'asc' | 'desc')}
          className="w-full px-3 py-1.5 text-xs font-mono rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100">
          <option value="desc">Sort: Newest / Desc</option>
          <option value="asc">Sort: Oldest / Asc</option>
        </select>
        <select aria-label="Record limit" value={limit} onChange={(event) => setLimit(Number(event.target.value))}
          className="w-full px-3 py-1.5 text-xs font-mono rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100">
          <option value={10}>Limit: 10 rows</option>
          <option value={25}>Limit: 25 rows</option>
          <option value={50}>Limit: 50 rows</option>
        </select>
      </div>

      {queryError && (
        <div role="alert" className="p-3 rounded-lg border border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100 text-xs">
          {queryError}
        </div>
      )}

      {result && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-[0.75rem] font-mono text-zinc-500 dark:text-zinc-400 px-1">
            <span>Collection: <strong className="text-accent">{result.collection}</strong> · Matched {result.matchedCount} of {result.totalCount} record(s)</span>
            <span>Query execution: {result.executionMs}ms</span>
          </div>
          {viewMode === 'json' ? (
            <pre className="p-4 rounded-xl bg-zinc-950 text-zinc-200 border border-zinc-800 text-[0.75rem] font-mono overflow-x-auto max-h-96 leading-relaxed">
              {JSON.stringify(result.records, null, 2)}
            </pre>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 max-h-[500px] overflow-y-auto pr-1">
              {result.records.length === 0 ? (
                <div className="p-8 text-center text-xs text-zinc-500 font-mono border border-dashed border-zinc-200 dark:border-zinc-800 rounded-xl">
                  Zero records matched your filter criteria.
                </div>
              ) : result.records.map((record, index) => {
                const id = String(record.id || `row_${index}`);
                const summary = getRecordSummary(record, collection);
                const expanded = Boolean(expandedCards[id]);
                return (
                  <div key={id} className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/80 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">{summary.title}</span>
                          <span className="px-1.5 py-0.5 rounded text-[0.6875rem] font-mono bg-accent/10 text-accent shrink-0">{summary.badge}</span>
                        </div>
                        <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1 line-clamp-2">{summary.snippet}</p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button type="button" onClick={() => handleCopyRecord(id, record)} title="Copy record JSON"
                          className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-500 cursor-pointer">
                          {copiedId === id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                        <button type="button" onClick={() => setExpandedCards((previous) => ({ ...previous, [id]: !previous[id] }))}
                          title={expanded ? 'Collapse JSON' : 'Expand full JSON payload'}
                          className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-500 cursor-pointer">
                          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                    {expanded && (
                      <pre className="p-3 rounded-lg bg-zinc-900 border border-zinc-800 text-[0.75rem] font-mono text-zinc-300 overflow-x-auto max-h-60 leading-relaxed">
                        {JSON.stringify(record, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
