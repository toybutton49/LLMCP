import type { OrchestrateTurnResult } from '../orchestrators';
import type { MemoryProbeRecord } from '../data/seedData';

type TurnTrace = OrchestrateTurnResult['trace'];

/** Records one trace stage per tool call, skipping calls already recorded for the same signature. */
export function recordToolDispatchStages(trace: TurnTrace, tools: Array<{ pluginId: string; pluginName?: string; inputSummary?: string; outputSummary?: string; durationMs?: number }>): void {
  for (const tool of tools) {
    const toolSig = `${tool.pluginId}::${tool.inputSummary || ''}`;
    if (trace.stages.some((s: any) => s.details?.toolSignature === toolSig)) continue;
    trace.stages.push({
      stage: 'tool_dispatch',
      label: `Tool: ${tool.pluginName || tool.pluginId}`,
      status: 'success',
      durationMs: tool.durationMs || 1,
      summary: `${tool.pluginName || tool.pluginId} (${tool.inputSummary || 'Inspect'}) -> ${tool.outputSummary?.slice(0, 100) || 'Done'}`,
      details: { toolSignature: toolSig, pluginId: tool.pluginId, pluginName: tool.pluginName }
    });
  }
  trace.toolsExecuted = Math.max(trace.toolsExecuted, tools.length);
}

export function recordMemoryProbeStage(
  trace: TurnTrace,
  probe: Pick<MemoryProbeRecord, 'query' | 'scope' | 'searchedRecords' | 'totalIndexedRecords' | 'hits'>,
  durationMs?: number
): void {
  trace.stages.push({
    stage: 'tool_dispatch',
    label: 'Tool: Memory Probe',
    status: 'success',
    durationMs: Math.max(1, Math.round(durationMs || 1)),
    summary: `memory_probe ("${probe.query}") searched ${probe.searchedRecords} of ${probe.totalIndexedRecords} records and matched ${probe.hits}.`,
    details: {
      pluginId: 'memory_probe',
      query: probe.query,
      scope: probe.scope,
      searchedRecords: probe.searchedRecords,
      totalIndexedRecords: probe.totalIndexedRecords,
      hits: probe.hits
    }
  });
  trace.toolsExecuted += 1;
}

export function recordTokenStreamingStage(trace: TurnTrace, model: string, tokens: number, latencyMs: number): void {
  trace.stages.push({
    stage: 'inference_routing',
    label: 'Built-in server token streaming',
    status: 'success',
    durationMs: latencyMs,
    summary: `Streamed ${tokens} tokens from ${model || 'local model'} in ${latencyMs}ms.`,
    details: { model, tokens }
  });
}

export function parseChatStreamEvent(eventText: string): Record<string, any> | null {
  const line = eventText.trim();
  if (!line.startsWith('data:')) return null;
  const json = line.slice(5).trim();
  if (!json || json === '[DONE]') return null;
  try {
    return JSON.parse(json) as Record<string, any>;
  } catch {
    return null;
  }
}

/** Reads the structured memory probe stats a status event carries; anything malformed is ignored. */
export function readMemoryProbeRecord(value: unknown): MemoryProbeRecord | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const count = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (typeof v.query !== 'string' || typeof v.scope !== 'string') return null;
  if (!count(v.searchedRecords) || !count(v.totalIndexedRecords) || !count(v.hits)) return null;
  const references = (Array.isArray(v.references) ? v.references : []).flatMap((entry) => {
    const r = entry as Record<string, unknown> | null;
    return r && typeof r.handle === 'string' && typeof r.cuid === 'string' && typeof r.title === 'string'
      ? [{ handle: r.handle, cuid: r.cuid, title: r.title }]
      : [];
  });
  return {
    query: v.query,
    scope: v.scope,
    ...(typeof v.requestedScope === 'string' ? { requestedScope: v.requestedScope } : {}),
    searchedRecords: v.searchedRecords as number,
    totalIndexedRecords: v.totalIndexedRecords as number,
    hits: v.hits as number,
    ...(references.length > 0 ? { references } : {})
  };
}