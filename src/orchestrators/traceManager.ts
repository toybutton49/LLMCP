import { PipelineTrace, StageTelemetry, StageStatus } from './types';
import { estimateTokenCount } from '../utils/tokens';
import { TRACE_DEFAULTS } from '../data/traceDefaults';

let persistenceStatus = 'Trace persistence has not started.';
const persistenceListeners = new Set<() => void>();
export const getTracePersistenceStatus = () => persistenceStatus;
export const subscribeTracePersistence = (listener: () => void) => {
  persistenceListeners.add(listener);
  return () => { persistenceListeners.delete(listener); };
};
function reportPersistence(message: string): void {
  persistenceStatus = message;
  for (const listener of persistenceListeners) listener();
}

export class PipelineTraceManager {
  private latestTrace: PipelineTrace | null = null;
  private traceHistory: PipelineTrace[] = [];
  private listeners: Set<(trace: PipelineTrace) => void> = new Set();
  private queue: Promise<void> = Promise.resolve();
  private generation: string | null = null;
  private clearVersion = 0;
  private persistenceFailures = new Set<string>();

  constructor(private readonly request: typeof fetch | null = typeof window === 'undefined' ? null : fetch.bind(globalThis)) {
    const version = this.clearVersion;
    if (request) this.enqueue(async () => {
      const snapshot = await this.requestJson();
      this.generation = snapshot.generation;
      if (version !== this.clearVersion) return;
      // Local traces always win over the initial server snapshot, including updates to the same turn.
      const ids = new Set(this.traceHistory.map((trace) => trace.id));
      this.traceHistory = [...this.traceHistory, ...snapshot.traces.filter((trace: PipelineTrace) => !ids.has(trace.id))]
        .slice(0, TRACE_DEFAULTS.historyLimit);
      this.latestTrace = this.traceHistory[0] ?? null;
      if (this.latestTrace) this.notify(this.latestTrace);
    }, 'restore');
  }

  public whenPersisted(): Promise<void> {
    return this.queue;
  }

  private async requestJson(init?: RequestInit): Promise<{ generation: string; traces: PipelineTrace[] }> {
    const response = await this.request!('/api/traces', { ...init, cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (typeof body?.generation !== 'string' || (init?.method !== 'POST' && !Array.isArray(body?.traces))) {
      throw new Error('Invalid server trace history response.');
    }
    return body;
  }

  private enqueue(action: () => Promise<void>, operation: string): void {
    if (!this.request) return;
    this.queue = this.queue.then(async () => {
      reportPersistence(`Trace history: ${operation} pending.`);
      try {
        await action();
        if (operation === 'clear') this.persistenceFailures.clear();
        reportPersistence(`Server JSON trace ${operation} complete (retention: ${TRACE_DEFAULTS.historyLimit} turns).${
          this.persistenceFailures.size ? ` Earlier failures: ${[...this.persistenceFailures].join(' ')}` : ''
        }`);
      } catch (error) {
        const failure = `Trace history ${operation} failed: ${error instanceof Error ? error.message : String(error)}`;
        this.persistenceFailures.add(failure);
        reportPersistence(`${failure} Unsaved traces exist only in this tab and will be lost on refresh.`);
      }
    });
  }

  public getLatestTrace(): PipelineTrace | null {
    return this.latestTrace;
  }

  public getTraceHistory(): PipelineTrace[] {
    return [...this.traceHistory];
  }

  public clear(): void {
    this.clearVersion++;
    this.latestTrace = null;
    this.traceHistory = [];
    this.enqueue(async () => {
      const snapshot = await this.requestJson({ method: 'DELETE' });
      this.generation = snapshot.generation;
    }, 'clear');
  }

  public recordTrace(trace: PipelineTrace): void {
    if (!trace || !trace.id) return;

    // Defensive clone to break object mutation identity so React state updates trigger re-renders
    const cloned: PipelineTrace = {
      ...trace,
      ...(Array.isArray(trace.timeline)
        ? {
            timeline: trace.timeline.map((event) => ({
              ...event,
              ...(event.details ? { details: { ...event.details } } : {})
            }))
          }
        : {}),
      stages: Array.isArray(trace.stages)
        ? trace.stages.map((s) => ({ ...s, details: s.details ? { ...s.details } : undefined }))
        : [],
      tokenBreakdown: trace.tokenBreakdown
        ? { ...trace.tokenBreakdown }
        : {
            systemTokens: 0,
            userTokens: 0,
                                    completionTokens: 0,
            totalTokens: 0,
            headroomPct: 100
          }
    };

    this.latestTrace = cloned;
    const idx = this.traceHistory.findIndex((t) => t.id === cloned.id);
    if (idx !== -1) {
      this.traceHistory[idx] = cloned;
    } else {
      this.traceHistory.unshift(cloned);
      if (this.traceHistory.length > TRACE_DEFAULTS.historyLimit) {
        this.traceHistory.length = TRACE_DEFAULTS.historyLimit;
      }
    }
    this.notify(cloned);
    const version = this.clearVersion;
    // Capture now, rather than allowing later mutations to change the queued payload.
    const serialized = JSON.stringify(cloned);
    this.enqueue(async () => {
      if (version !== this.clearVersion) return;
      if (!this.generation) throw new Error('Server history could not be restored; trace was not saved.');
      await this.requestJson({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: `{"generation":${JSON.stringify(this.generation)},"trace":${serialized}}`
      });
    }, 'save');
  }

  public recordToolExecutionTrace(options: {
    toolName: string;
    toolId: string;
    inputSummary: string;
    outputSummary: string;
    durationMs: number;
    sessionId?: string;
    status?: StageStatus;
    details?: Record<string, unknown>;
  }): PipelineTrace {
    const traceId = `trace_tool_${Date.now()}`;
    const dur = Math.max(1, Math.round(options.durationMs));
    const startedAt = new Date(Date.now() - dur).toISOString();
    const finishedAt = new Date().toISOString();
    const safeInput = String(options.inputSummary || 'Inspect status');
    const safeOutput = String(options.outputSummary || 'Completed');

    const stages: StageTelemetry[] = [
      {
        stage: 'prompt_intake',
        label: 'Tool Dispatch Intake',
        status: 'success',
        durationMs: 0.5,
        summary: `Dispatched tool "${options.toolName || options.toolId}" with input: ${safeInput.slice(0, 120)}`
      },
      {
        stage: 'tool_dispatch',
        label: `Tool: ${options.toolName || options.toolId}`,
        status: options.status || 'success',
        durationMs: dur,
        summary: `${options.toolName || options.toolId} -> ${safeOutput.slice(0, 150)}`,
        details: {
          toolId: options.toolId,
          toolName: options.toolName,
          input: safeInput,
          output: safeOutput,
          ...options.details
        }
      }
    ];

    const trace: PipelineTrace = {
      id: traceId,
      sessionId: options.sessionId || 'tools_workspace',
      prompt: `[Tool Execution] ${options.toolName || options.toolId}: ${safeInput}`,
      providerId: 'llamacpp',
      modelId: 'tool-runner',
      startedAt,
      finishedAt,
      totalLatencyMs: dur,
      stages,
      tokenBreakdown: {
        systemTokens: 0,
        userTokens: estimateTokenCount(safeInput),
                        completionTokens: estimateTokenCount(safeOutput),
        totalTokens: estimateTokenCount(safeInput) + estimateTokenCount(safeOutput),
        headroomPct: 95
      },
      toolsExecuted: 1
    };

    this.recordTrace(trace);
    return trace;
  }

  public subscribe(listener: (trace: PipelineTrace) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(trace: PipelineTrace): void {
    for (const fn of this.listeners) {
      try {
        fn(trace);
      } catch {
        // Safe dispatch
      }
    }
  }
}
