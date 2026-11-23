import React from 'react';
import type { WorkspaceMessage } from '../../data/seedData';
import { CHAT_ACTIVITY_TEXT } from '../../data/chatUiText';
import { OctopusIcon } from '../layout/OctopusIcon';

type MemoryProbeRecord = NonNullable<WorkspaceMessage['memoryProbes']>[number];

/** One memory_probe call: what was asked, how much was searched, and which records were handed to the model. */
export const MemoryProbeChip: React.FC<{ probe: MemoryProbeRecord }> = ({ probe }) => {
  const widened = probe.requestedScope && probe.requestedScope !== probe.scope
    ? CHAT_ACTIVITY_TEXT.widenedFrom(probe.requestedScope)
    : '';
  return (
    <span
      data-testid="memory-probe-record"
      title={CHAT_ACTIVITY_TEXT.memoryProbeTitle(
        probe.query, probe.scope, widened, probe.hits, probe.searchedRecords, probe.totalIndexedRecords
      )}
      className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 max-w-full px-2.5 py-1 text-[0.75rem] rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/30"
    >
      <OctopusIcon className="w-3 h-3 shrink-0" />
      <span className="font-medium">{CHAT_ACTIVITY_TEXT.memoryProbe}</span>
      <span className="truncate max-w-[16rem]">"{probe.query}"</span>
      <span className="opacity-75 whitespace-nowrap font-mono text-[0.6875rem]">
        {CHAT_ACTIVITY_TEXT.memoryProbeStats(probe.hits, probe.searchedRecords, probe.totalIndexedRecords, probe.scope)}{widened}
      </span>
      {probe.references && probe.references.length > 0 && (
        <details className="basis-full" data-testid="memory-probe-references">
          <summary className="cursor-pointer opacity-80 font-mono text-[0.6875rem]">
            {probe.references.map((ref) => ref.handle).join(', ')}
          </summary>
          <ul className="mt-1 space-y-0.5 font-mono text-[0.6875rem]">
            {probe.references.map((ref) => (
              <li key={ref.handle} className="break-all">
                <span className="font-semibold">{ref.handle}</span> → {ref.cuid} · {ref.title}
              </li>
            ))}
          </ul>
        </details>
      )}
    </span>
  );
};
