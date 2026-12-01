import { GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import type { ParsedToolCall } from './chatToolDetector';
import { parseToolArgsObject } from './chatToolEnricher';

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Starts read-only model tools as soon as their complete arguments arrive, without blocking generation. */
export class StreamingToolRound<T> {
  private readonly pending = new Map<string, Promise<Outcome<T>>>();
  private readonly callsById = new Map<string, string>();

  constructor(
    private readonly allowedTools: Set<string>,
    private readonly executedSignatures: Set<string>,
    private readonly execute: (call: ParsedToolCall, args: Record<string, unknown>) => Promise<T>
  ) {}

  public start = (call: ParsedToolCall): void => {
    if (!this.allowedTools.has(call.name)) throw new Error(`Model requested an unauthorized tool: ${call.name}`);
    const args = parseToolArgsObject(call.arguments);
    const signature = `${call.name}::${JSON.stringify(args)}`;
    const previous = this.callsById.get(call.id);
    if (previous && previous !== signature) throw new Error('Model changed a tool call after submitting its arguments.');
    this.callsById.set(call.id, signature);
    if (this.executedSignatures.has(signature)) return;
    if (this.pending.size >= GENERATION_DEFAULTS.maxToolCallsPerRound) {
      throw new Error(`Model exceeded ${GENERATION_DEFAULTS.maxToolCallsPerRound} tool calls in one round.`);
    }
    this.executedSignatures.add(signature);
    const task = Promise.resolve().then(() => this.execute({ ...call }, args));
    this.pending.set(signature, task.then(
      (value): Outcome<T> => ({ ok: true, value }),
      (error: unknown): Outcome<T> => ({ ok: false, error })
    ));
  };

  public async settle(): Promise<void> {
    await Promise.all(this.pending.values());
  }

  public async finish(calls: ParsedToolCall[]): Promise<Array<{ call: ParsedToolCall; value: T }>> {
    try {
      for (const call of calls) this.start(call);
      const finalSignatures = new Set(calls.map((call) => `${call.name}::${JSON.stringify(parseToolArgsObject(call.arguments))}`));
      if ([...this.pending.keys()].some((signature) => !finalSignatures.has(signature))) {
        throw new Error('Inference discarded a tool call after submitting its arguments.');
      }
      const results: Array<{ call: ParsedToolCall; value: T }> = [];
      for (const call of calls) {
        const signature = `${call.name}::${JSON.stringify(parseToolArgsObject(call.arguments))}`;
        const task = this.pending.get(signature);
        if (!task) continue;
        this.pending.delete(signature);
        const outcome = await task;
        if (!outcome.ok) throw outcome.error;
        results.push({ call, value: outcome.value });
      }
      return results;
    } finally {
      await this.settle();
    }
  }
}
