import React, { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import { orchestrator, type LLMCPOrchestrator, type PipelineTrace } from '../../orchestrators';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';
import { RuntimeDiagnosticsPanel } from './RuntimeDiagnosticsPanel';
import { getTracePersistenceStatus, subscribeTracePersistence } from '../../orchestrators/traceManager';

interface OrchestratorSettingsSectionProps {
  orchestratorInstance?: LLMCPOrchestrator;
}

export const OrchestratorSettingsSection: React.FC<OrchestratorSettingsSectionProps> = ({
  orchestratorInstance = orchestrator
}) => {
  const [traces, setTraces] = useState<PipelineTrace[]>(() => orchestratorInstance.getTraceHistory());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const persistenceStatus = React.useSyncExternalStore(subscribeTracePersistence, getTracePersistenceStatus, getTracePersistenceStatus);
  useEffect(() => orchestratorInstance.subscribeTraces((trace) => {
    setTraces(orchestratorInstance.getTraceHistory());
    setSelectedId(trace.id);
  }), [orchestratorInstance]);
  const trace = traces.find((item) => item.id === selectedId) ?? traces[0];

  return (
    <section className="space-y-4">
      <RuntimeDiagnosticsPanel />
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <Activity className="w-4 h-4 text-accent" /> Live Turn Trace
          </h2>
          <p className="text-xs text-zinc-400 mt-1">Recorded chat and tool execution telemetry.</p>
        </div>
        <p role="status" className="text-xs text-zinc-400">{persistenceStatus}</p>
        {traces.length > 0 && (
          <button type="button" onClick={() => setConfirmClear(true)} className="text-xs text-zinc-400 hover:text-rose-400">
            Clear History
          </button>
        )}
      </div>
      {traces.length > 1 && (
        <select
          aria-label="Recorded turn"
          value={trace?.id ?? ''}
          onChange={(event) => setSelectedId(event.target.value)}
          className="w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-xs text-zinc-100"
        >
          {traces.map((item, index) => (
            <option key={item.id} value={item.id}>Turn #{traces.length - index}: {item.prompt}</option>
          ))}
        </select>
      )}
      {trace ? (
        <div className="space-y-2">
          <p className="text-xs text-zinc-400">{trace.totalLatencyMs ?? 0}ms | Tools: {trace.toolsExecuted ?? 0} | Tokens: {trace.tokenBreakdown?.totalTokens ?? 0}</p>
          <p className="text-xs text-zinc-400 break-words">{trace.startedAt} | {trace.modelId} | Session: {trace.sessionId}</p>
          {trace.error && <p role="alert" className="text-xs text-rose-400">{trace.error}</p>}
          {trace.stages.map((stage, index) => (
            <div key={`${stage.stage}-${index}`} className="rounded-lg border border-zinc-800 bg-zinc-900 p-3 text-xs">
              <div className="flex justify-between gap-3 text-zinc-200">
                <span>{stage.label || stage.stage}</span>
                <span>{stage.status} | {stage.durationMs ?? 0}ms</span>
              </div>
              <p className="mt-1 text-zinc-400">{stage.summary}</p>
              {stage.details && <details className="mt-2 text-zinc-400">
                <summary className="cursor-pointer">Stage details</summary>
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(stage.details, null, 2)}</pre>
              </details>}
            </div>
          ))}
        </div>
      ) : <p className="p-6 text-center text-xs text-zinc-400 border border-dashed border-zinc-800 rounded-lg">No trace recorded yet. Send a chat message to capture telemetry.</p>}
      <ConfirmDeleteModal
        isOpen={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={() => {
          orchestratorInstance.clearTraces();
          setTraces([]);
          setSelectedId(null);
          setConfirmClear(false);
        }}
        title="Clear Execution Traces?"
        description="Are you sure you want to clear execution trace history? Recorded execution timelines will be cleared. Chats and memories are not affected."
        confirmLabel="Clear History"
      />
    </section>
  );
};
