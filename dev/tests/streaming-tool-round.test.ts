import test from 'node:test';
import assert from 'node:assert/strict';
import { streamOpenAiCompletion } from '../../server/routes/chatStreamingEngine';
import { StreamingToolRound } from '../../server/routes/streamingToolRound';
import { buildRuntimeToolSchemas } from '../../src/tools';
import { MEMORY_PROBE_TOOL_SCHEMA } from '../../src/tools/memoryProbeSystemTool';
import { toLlamaCppTools } from '../../server/llamacpp/llamaCppEngine';
import { GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { normalizeChatGenerationParams, buildRoundUnifiedSystemPrompt, shouldRetryExplicitCalculatorRequest } from '../../server/routes/chatRequestHelpers';
import { ensureLocalDb } from '../../server/db/localDatabase';

test('explicit calculator wording requires one enforced tool-use retry', () => {
  assert.equal(shouldRetryExplicitCalculatorRequest('Use precision_calculator for 2 * 3.', false, false, 1, 4), true);
  assert.equal(shouldRetryExplicitCalculatorRequest('Use precision_calculator for 2 * 3.', true, false, 1, 4), false);
  assert.equal(shouldRetryExplicitCalculatorRequest('Use precision_calculator for 2 * 3.', false, true, 1, 4), false);
  assert.equal(shouldRetryExplicitCalculatorRequest('Explain calculator design.', false, false, 1, 4), false);
});

test('complete memory calls run concurrently with reasoning; fragmented calls wait for complete JSON', { timeout: 5000 }, async (t) => {
  const started: string[] = [];
  let releaseTools!: () => void;
  const toolsMayFinish = new Promise<void>((resolve) => { releaseTools = resolve; });
  let notifyStarted!: () => void;
  const bothStarted = new Promise<void>((resolve) => { notifyStarted = resolve; });
  const round = new StreamingToolRound(new Set(['memory_probe']), new Set(), async (_call, args) => {
    started.push(String(args.query));
    if (started.length === 2) notifyStarted();
    await toolsMayFinish;
    return `Evidence for ${args.query}`;
  });
  const encoder = new TextEncoder();
  let reasoningOverlapped = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const frame = (delta: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
      frame({ tool_calls: [{ index: 0, id: 'm1', function: { name: 'memory_probe', arguments: '{"query":' } }] });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(started, [], 'partial JSON must not launch retrieval');
      frame({ tool_calls: [{ index: 0, function: { arguments: '"units"}' } },
        { index: 1, id: 'm2', function: { name: 'memory_probe', arguments: '{"query":"preferences"}' } }] });
      await bothStarted;
      frame({ tool_calls: [{ index: 0, function: { arguments: ' ' } }] });
      frame({ reasoning_content: 'I can continue considering the question while Nomic searches.' });
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n'));
      controller.close();
    }
  });
  const fakeFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.parallel_tool_calls, true);
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  t.mock.method(globalThis, 'fetch', fakeFetch);
  const result = await streamOpenAiCompletion({
    endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions', modelName: 'test',
    messages: [{ role: 'user', content: 'Recall my units and preferences' }],
    allowTools: true, openAiTools: toLlamaCppTools([MEMORY_PROBE_TOOL_SCHEMA]),
    temperature: 0.3, topP: 0.9, maxTokens: 512, repeatPenalty: 1.1,
    thinkingEnabled: true, reasoningEffort: 'medium', abortSignal: new AbortController().signal,
    onToolCallReady: round.start,
    onChunk: (text) => {
      if (text.includes('while Nomic searches')) {
        reasoningOverlapped = started.length === 2;
        releaseTools();
      }
    }
  });
  const completed = await round.finish(result.toolCalls);
  assert.equal(reasoningOverlapped, true, 'reasoning is not blocked by pending embedding queries');
  assert.deepEqual(completed.map(({ value }) => value), ['Evidence for units', 'Evidence for preferences']);
  assert.deepEqual(completed.map(({ call }) => call.id), ['m1', 'm2'], 'results retain tool-call IDs and order');
});

test('tool rounds reject unauthorized or changed calls, bound fan-out, deduplicate repeats, and surface failures', async () => {
  const executed = new Set<string>();
  const calls: string[] = [];
  const round = new StreamingToolRound(new Set(['system_context']), executed, async (call) => {
    calls.push(call.id);
    return 'clock';
  });
  const clock = { id: 'c1', name: 'system_context', arguments: '{}' };
  round.start(clock);
  const values = await round.finish([clock, { ...clock, id: 'c2', arguments: '{ }' }]);
  assert.equal(values.length, 1, 'equivalent arguments execute once');
  assert.deepEqual(calls, ['c1']);
  const next = new StreamingToolRound(new Set(['system_context']), executed, async () => 'unused');
  assert.deepEqual(await next.finish([{ ...clock, id: 'c3' }]), [], 'same call is not repeated in later rounds');
  assert.throws(() => round.start({ ...clock, name: 'web_search' }),
    (error: Error) => error.message.includes('unauthorized'));
  assert.throws(() => round.start({ ...clock, arguments: '{"format":"compact"}' }),
    (error: Error) => error.message.includes('changed a tool call'));
  const failed = new StreamingToolRound(new Set(['system_context']), new Set(), async () => { throw new Error('retrieval unavailable'); });
  failed.start(clock);
  await failed.settle();
  await assert.rejects(failed.finish([clock]), (error: Error) => error.message === 'retrieval unavailable');
  const practicalFanOut = new StreamingToolRound(new Set(['system_context']), new Set(), async (call) => call.id);
  const practicalCalls = Array.from({ length: 8 }, (_, index) =>
    ({ id: `p${index}`, name: 'system_context', arguments: JSON.stringify({ index }) }));
  assert.equal((await practicalFanOut.finish(practicalCalls)).length, 8,
    'real multi-step research and budget plans can use more than four independent tools');
  const bounded = new StreamingToolRound(new Set(['system_context']), new Set(), async () => 'clock');
  const many = Array.from({ length: GENERATION_DEFAULTS.maxToolCallsPerRound + 1 }, (_, index) =>
    ({ id: `c${index}`, name: 'system_context', arguments: JSON.stringify({ index }) }));
  await assert.rejects(bounded.finish(many), (error: Error) => error.message.includes('tool calls in one round'));
});

test('selected reasoning and exact context/output/thinking caps reach the model prompt', () => {
  const db = structuredClone(ensureLocalDb());
  db.engineSettings.thinkingEnabled = false;
  db.engineSettings.reasoningEffort = 'high';
  const disabled = normalizeChatGenerationParams({ thinkingEnabled: false, reasoningEffort: 'low' }, db, 'test');
  assert.equal(disabled.thinkingEnabled, false);
  assert.equal(disabled.reasoningEffort, 'low');
  const gen = normalizeChatGenerationParams({ thinkingEnabled: true, reasoningEffort: 'medium', maxTokens: 512, thinkingBudget: 8192 }, db, 'test');
  assert.equal(gen.thinkingEnabled, true);
  assert.equal(gen.reasoningEffort, 'medium');
  assert.deepEqual(buildRuntimeToolSchemas(false).map((tool) => tool.name), ['system_context', 'precision_calculator']);
  const prompt = buildRoundUnifiedSystemPrompt({
    gen, preparedSystemPrompt: '', toolInvocations: [], includeSystemTools: true,
    compactedSummary: '', generationTokens: 512, contextWindowTokens: 8192, activeContextBudgetTokens: 6144,
    contextPressure: {
      usedTokens: 5529,
      rawUsedTokens: 7120,
      usedPercent: 86.9,
      thresholdPercent: 90,
      pressure: 'normal',
      pressureAdjusted: true,
      compactedMessageCount: 7
    },
    startMs: 0
  });
  assert.ok(prompt.includes('context window is 8192 tokens'));
  assert.ok(prompt.includes('active context budget this round is 6144 tokens'));
  assert.ok(prompt.includes('at most 512 tokens in total'));
  assert.ok(prompt.includes('Reasoning is capped at 332 tokens'));
  assert.ok(prompt.includes('at least 180 tokens'));
  assert.ok(prompt.includes('Measured context pressure before generation: 5529 used tokens (86.9%)'));
  assert.ok(prompt.includes('pressure is normal with a 90% threshold'));
  assert.ok(prompt.includes('7 older message(s)'));
  assert.ok(prompt.includes('active prompt budget was reduced'));
  assert.ok(prompt.includes('complete, condensed answer'));
});
