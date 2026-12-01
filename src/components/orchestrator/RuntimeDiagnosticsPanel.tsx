import React, { useEffect, useState } from 'react';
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
    <section aria-label="Runtime diagnostics" className="space-y-3 rounded-xl border border-zinc-800 p-4 text-xs text-zinc-400">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-zinc-100">Runtime Diagnostics</h2>
        <button type="button" disabled={loading} onClick={() => setRevision((value) => value + 1)}
          className="rounded-lg border border-zinc-700 px-3 py-2 text-zinc-200 disabled:opacity-50">
          {loading ? 'Reading status...' : 'Refresh status'}
        </button>
      </div>
      <p>Read-only checks of the running server and model files. No inference requests or model loads are sent.</p>
      {errors.map((error) => <p role="alert" key={error} className="text-rose-400">{error}</p>)}
      {runtime && (
        <>
          <dl className="grid gap-2 sm:grid-cols-2">
            <div><dt>Router</dt><dd className="text-zinc-200">{runtime.router.state} | {runtime.router.baseUrl}</dd></div>
            <div><dt>Selected / loaded model</dt><dd className="break-all text-zinc-200">{runtime.model.id || 'None'} / {runtime.model.loadedId || 'Not loaded'}</dd></div>
            <div><dt>Context tokens: used / effective / configured</dt><dd className="text-zinc-200">{runtime.model.usedContextTokens ?? 'Unknown'} / {runtime.model.effectiveContextTokens} / {runtime.model.configuredContextTokens}</dd></div>
            <div><dt>Memory indexing</dt><dd className="text-zinc-200">{runtime.offload.state} | Indexed: {runtime.offload.indexedRecords} | Pending: {runtime.offload.staleRecords}</dd></div>
            <div><dt>Context offload threshold</dt><dd className="text-zinc-200">{runtime.offload.thresholdPercent}%</dd></div>
            <div><dt>GPU telemetry</dt><dd className="text-zinc-200">{runtime.gpu.available ? runtime.gpu.pressure : 'Unavailable'}</dd></div>
          </dl>
          <p>Sampled: {runtime.sampledAt}. Context usage is the server default session estimate, not necessarily the currently open chat.</p>
          {[runtime.router.error, runtime.offload.lastError, runtime.gpu.error].filter(Boolean).map((error, index) => (
            <p key={index} role="alert" className="text-rose-400">{error}</p>
          ))}
          {runtime.models && Object.entries(runtime.models).map(([name, model]) => (
            <div key={name}>
              <span className="text-zinc-200">{name}: {model.available ? 'Files available' : 'Unavailable'}</span>
              {model.error && <p role="alert" className="text-rose-400">{model.error} {model.action}</p>}
            </div>
          ))}
          <details><summary className="cursor-pointer text-zinc-200">Full runtime status</summary>
            <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(runtime, null, 2)}</pre>
          </details>
        </>
      )}
      <p>Trace limits: {TRACE_DEFAULTS.historyLimit} turns, {TRACE_DEFAULTS.maxStages} stages per trace, {TRACE_DEFAULTS.maxTraceBytes / 1024} KiB per trace. Stored as {TRACE_DEFAULTS.fileName} beside the selected workspace database. Traces may contain prompt and tool text.</p>
      <details>
        <summary className="cursor-pointer text-zinc-200">Recent server events ({logs.length}, up to 30; resets on server restart)</summary>
        <div className="mt-2 max-h-80 space-y-2 overflow-auto">
          {!loading && logs.length === 0 && <p>No server events returned.</p>}
          {logs.map((entry) => (
            <div key={entry.id} className="rounded border border-zinc-800 p-2">
              <p className={entry.level === 'ERROR' || entry.level === 'WARN' ? 'text-rose-400' : 'text-zinc-200'}>
                {entry.isoTimestamp} | {entry.level} | {entry.subsystem}
              </p>
              <p className="whitespace-pre-wrap break-words">{entry.message}</p>
              {entry.metadata && <pre className="whitespace-pre-wrap break-words">{JSON.stringify(entry.metadata, null, 2)}</pre>}
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
