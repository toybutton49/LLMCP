import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import { getRecordSummary } from '../database/databaseFormatters';

export interface DatabaseQueryResponse {
  collection: string;
  databasePath?: string;
  totalCount: number;
  matchedCount: number;
  executionMs: number;
  records: Array<Record<string, unknown>>;
}

interface DatabaseRecordListProps {
  result: DatabaseQueryResponse;
  collection: string;
  viewMode: 'cards' | 'json';
}

export const DatabaseRecordList: React.FC<DatabaseRecordListProps> = ({ result, collection, viewMode }) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState('');
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (copiedId === null) return;
    const timer = setTimeout(() => setCopiedId(null), 2000);
    return () => clearTimeout(timer);
  }, [copiedId]);

  const copyRecord = async (id: string, record: Record<string, unknown>) => {
    setCopyError('');
    setCopiedId(null);
    try {
      if (!navigator.clipboard) {
        throw new Error('Clipboard access is unavailable. Use localhost or a secure connection.');
      }
      await navigator.clipboard.writeText(JSON.stringify(record, null, 2));
      setCopiedId(id);
    } catch (error) {
      setCopyError(`Could not copy record: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <div className="space-y-2" aria-live="polite">
      <p className="text-[0.75rem] font-mono text-zinc-500 dark:text-zinc-400">
        Matched {result.matchedCount} of {result.totalCount} record(s) in <strong className="text-accent">{result.collection}</strong> in {result.executionMs} ms.
        {result.databasePath ? ` Database file: ${result.databasePath}` : ''}
      </p>
      {copyError && <p role="alert" className="text-xs text-rose-600">{copyError}</p>}
      {viewMode === 'json' ? (
        <pre className="p-3 rounded-lg bg-zinc-950 text-zinc-200 border border-zinc-800 text-[0.75rem] font-mono overflow-x-auto max-h-[50vh] leading-relaxed">
          {JSON.stringify(result.records, null, 2)}
        </pre>
      ) : result.records.length === 0 ? (
        <p className="text-xs text-zinc-600 dark:text-zinc-400">No records matched this text.</p>
      ) : (
        <ul data-testid="database-records" aria-label="Database records" className="space-y-2 max-h-[50vh] overflow-y-auto overscroll-contain pr-1">
          {result.records.map((record, index) => {
            const id = String(record.id || `row_${index}`);
            const summary = getRecordSummary(record, collection);
            const expanded = Boolean(expandedCards[id]);
            const copyLabel = copiedId === id ? 'Copied record JSON' : 'Copy record JSON';
            return (
              <li key={id} className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[0.75rem] font-mono text-zinc-500 dark:text-zinc-400">
                      <span className="font-semibold text-zinc-800 dark:text-zinc-200">{summary.badge}</span>
                      <span className="truncate">{id}</span>
                    </div>
                    <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200 mt-1 truncate">{summary.title}</p>
                    <p className="text-xs text-zinc-700 dark:text-zinc-300 mt-0.5 line-clamp-2">{summary.snippet}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button type="button" onClick={() => { void copyRecord(id, record); }} title={copyLabel} aria-label={copyLabel}
                      className="p-1.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-500 hover:border-accent cursor-pointer">
                      {copiedId === id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    </button>
                    <button type="button" onClick={() => setExpandedCards((previous) => ({ ...previous, [id]: !previous[id] }))}
                      title={expanded ? 'Hide JSON' : 'Show JSON'} aria-label={expanded ? 'Hide JSON' : 'Show JSON'}
                      className="p-1.5 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-500 hover:border-accent cursor-pointer">
                      {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
                {expanded && (
                  <pre className="p-2 rounded bg-zinc-950 border border-zinc-800 text-[0.75rem] font-mono text-zinc-300 overflow-x-auto max-h-60 leading-relaxed">
                    {JSON.stringify(record, null, 2)}
                  </pre>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
