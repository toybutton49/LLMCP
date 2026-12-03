import { useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { fetchRuntimeStatus, type RuntimeStatusResponse } from '../../utils/runtimeTelemetry';
import { TRACE_DEFAULTS } from '../../data/traceDefaults';

interface DiagnosticLog {
  id: string;
  isoTimestamp: string;
  level: string;
  subsystem: string;
  message: string;
  metadata?: Record<string, unknown>;
}

export function RuntimeDiagnosticsPanel() {
  const [runtime, setRuntime] = useState<RuntimeStatusResponse | null>(null);
  const [logs, setLogs] = useState<DiagnosticLog[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setRuntime(null);
    setLogs([]);
    setErrors([]);
    const readLogs = async () => {
      const response = await fetch('/api/logs?limit=30', { signal: controller.signal, cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error || `Logs request failed (${response.status}).`);
      if (!Array.isArray(body?.logs)) throw new Error('Logs response is invalid.');
      return body.logs as DiagnosticLog[];
    };
    void Promise.allSettled([
      fetchRuntimeStatus('', '', controller.signal, true),
      readLogs()
    ]).then(([status, recentLogs]) => {
      if (controller.signal.aborted) return;
      const failures: string[] = [];
      if (status.status === 'fulfilled') setRuntime(status.value);
      else failures.push(`Runtime: ${String(status.reason instanceof Error ? status.reason.message : status.reason)}`);
      if (recentLogs.status === 'fulfilled') setLogs(recentLogs.value);
      else failures.push(`Logs: ${String(recentLogs.reason instanceof Error ? recentLogs.reason.message : recentLogs.reason)}`);
      setErrors(failures);
      setLoading(false);
    });
    return () => controller.abort();
  }, [revision]);

  return (
    <section
      aria-label="Runtime diagnostics"
      className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60 text-xs text-zinc-400"
    >
      <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-accent" />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Runtime Diagnostics</h2>
            <p className="mt-0.5 text-[0.75rem] text-zinc-500">Check the local server, model files, memory index, and GPU.</p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => setRevision((value) => value + 1)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950/60 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Reading...' : 'Refresh'}
        </button>
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        {errors.length > 0 && (
          <div className="space-y-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-300">
            {errors.map((error) => (
              <p role="alert" key={error}>{error}</p>
            ))}
          </div>
        )}

        {runtime ? (
          <>
            <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <dt className="text-[0.6875rem] font-medium uppercase tracking-wide text-zinc-500">Local Server</dt>
                <dd className="mt-1 truncate text-zinc-200" title={runtime.router.baseUrl}>
                  {runtime.router.state} · {runtime.router.baseUrl}
                </dd>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <dt className="text-[0.6875rem] font-medium uppercase tracking-wide text-zinc-500">Selected / Ready</dt>
                <dd className="mt-1 break-all text-zinc-200">
                  {runtime.model.id || 'None'} / {runtime.model.loadedId || 'Not loaded'}
                </dd>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <dt className="text-[0.6875rem] font-medium uppercase tracking-wide text-zinc-500">Conversation Space</dt>
                <dd className="mt-1 tabular-nums text-zinc-200">
                  {runtime.model.usedContextTokens ?? 'Unknown'} / {runtime.model.effectiveContextTokens} / {runtime.model.configuredContextTokens}
                </dd>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <dt className="text-[0.6875rem] font-medium uppercase tracking-wide text-zinc-500">Memory Index</dt>
                <dd className="mt-1 tabular-nums text-zinc-200">
                  {runtime.offload.state} · {runtime.offload.indexedRecords} indexed · {runtime.offload.staleRecords} pending
                </dd>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <dt className="text-[0.6875rem] font-medium uppercase tracking-wide text-zinc-500">Save Older Turns At</dt>
                <dd className="mt-1 tabular-nums text-zinc-200">{runtime.offload.thresholdPercent}%</dd>
              </div>
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-3 py-2.5">
                <dt className="text-[0.6875rem] font-medium uppercase tracking-wide text-zinc-500">GPU Load</dt>
                <dd className="mt-1 text-zinc-200">{runtime.gpu.available ? runtime.gpu.pressure : 'Unavailable'}</dd>
              </div>
            </dl>

            <p className="text-[0.75rem] text-zinc-500">
              Last checked {runtime.sampledAt}. Context use is a server estimate and may differ from the open chat.
            </p>

            {[runtime.router.error, runtime.offload.lastError, runtime.gpu.error].filter(Boolean).map((error, index) => (
              <p key={index} role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-300">
                {error}
              </p>
            ))}

            {runtime.models && (
              <div className="grid gap-2 sm:grid-cols-3">
                {Object.entries(runtime.models).map(([name, model]) => (
                  <div key={name} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
                    <div className="flex items-center gap-1.5">
                      {model.available ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                      )}
                      <span className="font-medium capitalize text-zinc-200">{name}</span>
                    </div>
                    <p className="mt-1 text-[0.75rem] text-zinc-500">
                      {model.available ? 'Ready to use' : 'Unavailable'}
                    </p>
                    {model.error && (
                      <p role="alert" className="mt-2 text-rose-300">
                        {model.error} {model.action}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            <details className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
              <summary className="cursor-pointer font-medium text-zinc-200">Detailed status (JSON)</summary>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[0.75rem] text-zinc-400">
                {JSON.stringify(runtime, null, 2)}
              </pre>
            </details>
          </>
        ) : (
          <div className="rounded-lg border border-dashed border-zinc-800 px-4 py-6 text-center text-zinc-500">
            {loading ? 'Reading runtime status...' : 'Runtime status is unavailable.'}
          </div>
        )}

        <p className="rounded-lg border border-zinc-800/80 bg-zinc-950/30 px-3 py-2 text-[0.75rem] leading-relaxed text-zinc-500">
          Diagnostics keep the last {TRACE_DEFAULTS.historyLimit} turns for troubleshooting. These saved traces can contain prompts and tool results.
        </p>

        <details className="rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
          <summary className="cursor-pointer font-medium text-zinc-200">
            Recent activity ({logs.length}, up to 30; clears on restart)
          </summary>
          <div className="mt-3 max-h-80 space-y-2 overflow-auto pr-1">
            {!loading && logs.length === 0 && <p>No server events returned.</p>}
            {logs.map((entry) => (
              <div key={entry.id} className="rounded-md border border-zinc-800 bg-zinc-900/70 p-2.5">
                <p className={`font-mono text-[0.6875rem] ${entry.level === 'ERROR' || entry.level === 'WARN' ? 'text-rose-400' : 'text-zinc-300'}`}>
                  {entry.isoTimestamp} · {entry.level} · {entry.subsystem}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-zinc-400">{entry.message}</p>
                {entry.metadata && (
                  <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[0.6875rem] text-zinc-500">
                    {JSON.stringify(entry.metadata, null, 2)}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </details>
      </div>
    </section>
  );
}
