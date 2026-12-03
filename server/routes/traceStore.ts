import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PipelineTrace } from '../../src/orchestrators/types';
import { TRACE_DEFAULTS } from '../../src/data/traceDefaults';

export interface TraceSnapshot {
  generation: string;
  traces: PipelineTrace[];
}

export function isPipelineTrace(value: unknown): value is PipelineTrace {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const trace = value as PipelineTrace;
  const statuses = ['pending', 'running', 'success', 'warn', 'error'];
  const optionalTokenFields = [
    'directivesTokens',
    'chatHistoryTokens',
    'toolSchemasTokens',
    'promptTokens',
    'maxContextTokens',
    'maxGenerationTokens',
    'headroomTokens',
    'runtimePromptTokens'
  ] as const;
  return typeof trace.id === 'string' && trace.id.length > 0 && trace.id.length <= 200 &&
    typeof trace.sessionId === 'string' && typeof trace.prompt === 'string' &&
    trace.providerId === 'llamacpp' && typeof trace.modelId === 'string' &&
    typeof trace.startedAt === 'string' && Number.isFinite(Date.parse(trace.startedAt)) &&
    (trace.finishedAt === undefined || (typeof trace.finishedAt === 'string' && Number.isFinite(Date.parse(trace.finishedAt)))) &&
    Number.isFinite(trace.totalLatencyMs) && trace.totalLatencyMs >= 0 &&
    Number.isInteger(trace.toolsExecuted) && trace.toolsExecuted >= 0 &&
    (trace.timeline === undefined || (Array.isArray(trace.timeline) && trace.timeline.length <= 256 &&
      trace.timeline.every((event) => event && typeof event.at === 'string' &&
        Number.isFinite(Date.parse(event.at)) && typeof event.type === 'string' &&
        (event.phase === undefined || typeof event.phase === 'string') &&
        (event.message === undefined || typeof event.message === 'string')))) &&
    (trace.error === undefined || typeof trace.error === 'string') &&
    Array.isArray(trace.stages) && trace.stages.length <= TRACE_DEFAULTS.maxStages &&
    trace.stages.every((stage) => stage && typeof stage.stage === 'string' &&
      typeof stage.label === 'string' && statuses.includes(stage.status) &&
      typeof stage.summary === 'string' && Number.isFinite(stage.durationMs) && stage.durationMs >= 0) &&
    !!trace.tokenBreakdown && ['systemTokens', 'userTokens', 'completionTokens', 'totalTokens', 'headroomPct']
      .every((key) => Number.isFinite(trace.tokenBreakdown[key as keyof PipelineTrace['tokenBreakdown']])) &&
    optionalTokenFields.every((key) => trace.tokenBreakdown[key] === undefined ||
      Number.isFinite(trace.tokenBreakdown[key])) &&
    Buffer.byteLength(JSON.stringify(value), 'utf8') <= TRACE_DEFAULTS.maxTraceBytes;
}

/** Synchronous read-modify-atomic-replace keeps requests ordered in the server event loop. */
export class TraceStore {
  constructor(private readonly getDatabaseFile: () => string) {}

  private filename(): string {
    return path.join(path.dirname(this.getDatabaseFile()), TRACE_DEFAULTS.fileName);
  }

  read(): TraceSnapshot {
    const filename = this.filename();
    try {
      if (!fs.lstatSync(filename).isFile()) throw new Error('Trace history must be a regular file.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const empty = { generation: randomUUID(), traces: [] };
      this.write(empty);
      return empty;
    }
    if (fs.statSync(filename).size > TRACE_DEFAULTS.historyLimit * TRACE_DEFAULTS.maxTraceBytes * 2) {
      throw new Error('Trace history exceeds the storage limit.');
    }
    const snapshot = JSON.parse(fs.readFileSync(filename, 'utf8')) as TraceSnapshot;
    if (!snapshot || typeof snapshot.generation !== 'string' || !Array.isArray(snapshot.traces) ||
      snapshot.traces.length > TRACE_DEFAULTS.historyLimit || !snapshot.traces.every(isPipelineTrace)) {
      throw new Error('Trace history is invalid; existing history was not overwritten.');
    }
    return snapshot;
  }

  save(trace: PipelineTrace, generation: string): TraceSnapshot {
    if (!isPipelineTrace(trace)) throw new TypeError('Invalid or oversized execution trace.');
    const snapshot = this.read();
    if (snapshot.generation !== generation) throw new TraceConflictError();
    snapshot.traces = [trace, ...snapshot.traces.filter((item) => item.id !== trace.id)]
      .slice(0, TRACE_DEFAULTS.historyLimit);
    this.write(snapshot);
    return snapshot;
  }

  clear(): TraceSnapshot {
    const empty = { generation: randomUUID(), traces: [] };
    this.write(empty);
    return empty;
  }

  private write(snapshot: TraceSnapshot): void {
    const filename = this.filename();
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    try {
      if (!fs.lstatSync(filename).isFile()) throw new Error('Trace history must be a regular file.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const temporary = `${filename}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, JSON.stringify(snapshot), 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, filename);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      fs.rmSync(temporary, { force: true });
    }
  }
}

export class TraceConflictError extends Error {
  constructor() {
    super('Trace history was cleared or the workspace changed. Refresh before recording more traces.');
  }
}
