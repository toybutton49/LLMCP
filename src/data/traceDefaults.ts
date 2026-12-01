// Shared client/server trace retention and payload bounds.
export const TRACE_DEFAULTS = {
  historyLimit: 50,
  maxTraceBytes: 128 * 1024,
  maxStages: 64,
  fileName: 'turn-traces.json'
} as const;
