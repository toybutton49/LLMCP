import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { canAffordContextSummary, fitConversationToContext, memoryProbeLimitForRound, memoryProbeTokenBudget } from '../../server/llamacpp/contextBudget';
import { ContextOrchestrator } from '../../src/orchestrators/contextOrchestrator';
import { ChatOrchestrator } from '../../src/orchestrators/chatOrchestrator';
import { INITIAL_SESSIONS } from '../../src/data/seedData';
import { normalizeConversationHistory } from '../../src/utils/promptAndMutations';
import {
  collectRetainedMessageIds, normalizeConversationWithSourceIds,
  type ChatHistoryMessage
} from '../../server/routes/chatHistoryPruning';
import { clipToolOutputForPrompt } from '../../server/routes/chatRequestHelpers';
import { estimateTokenCount } from '../../src/utils/tokens';

test('tool evidence is clipped for the prompt without pretending the source output disappeared', () => {
  const full = Array.from({ length: 500 }, (_, index) => `evidence-${index}`).join(' ');
  const clipped = clipToolOutputForPrompt(full, 96);
  assert.ok(estimateTokenCount(clipped) <= 96);
  assert.ok(clipped.startsWith('evidence-0'));
  assert.ok(clipped.includes('full result remains in sources and the debug export'));
});

test('client and server normalize the same turns while retaining source message IDs', () => {
  const history: ChatHistoryMessage[] = [
    { id: 'dropped', role: 'assistant', content: ' earlier reply ' },
    { id: ' user-1 ', role: 'user', content: ' first question ' },
    { id: 'user-2', role: 'user', content: ' more details ' },
    { id: 'system', role: 'system', content: 'ignored instruction' },
    { id: 'reply-1', role: 'assistant', content: ' first answer ' },
    { id: 'reply-1', role: 'assistant', content: ' more answer ' },
    { id: 'blank', role: 'user', content: '  ' },
    { id: 'user-3', role: 'user', content: ' latest question ' }
  ];
  const result = normalizeConversationWithSourceIds(history);
  const expected = [
    { role: 'user', content: 'first question\n\nmore details' },
    { role: 'assistant', content: 'first answer\n\nmore answer' },
    { role: 'user', content: 'latest question' }
  ];
  assert.deepEqual(result.messages, expected);
  assert.deepEqual(normalizeConversationHistory(history), expected);
  assert.equal(result.hasIncomingIds, true);
  assert.deepEqual(collectRetainedMessageIds(result.messages, result.sourceIdsByTurn), [
    'user-1', 'user-2', 'reply-1', 'user-3'
  ]);
  assert.deepEqual(collectRetainedMessageIds(result.messages.slice(1), result.sourceIdsByTurn), [
    'reply-1', 'user-3'
  ]);
  assert.deepEqual(collectRetainedMessageIds([{ ...result.messages[0] }], result.sourceIdsByTurn), []);

  const limited = normalizeConversationWithSourceIds(history, 2);
  assert.deepEqual(limited.messages, [
    { role: 'user', content: 'latest question' }
  ]);
  assert.deepEqual(normalizeConversationHistory(history, 2), limited.messages);
  assert.deepEqual(collectRetainedMessageIds(limited.messages, limited.sourceIdsByTurn), ['user-3']);
});

test('discarded leading assistant IDs still mark history as having incoming IDs', () => {
  const result = normalizeConversationWithSourceIds([
    { id: ' discarded ', role: 'assistant', content: 'prior answer' },
    { role: 'user', content: 'current question' }
  ]);
  assert.equal(result.hasIncomingIds, true);
  assert.deepEqual(result.messages, [{ role: 'user', content: 'current question' }]);
  assert.deepEqual(collectRetainedMessageIds(result.messages, result.sourceIdsByTurn), []);
});

test('pressure-compacted context keeps a short new prompt usable without reinjecting archived turns', () => {
  const chat = new ChatOrchestrator();
  const session = { ...INITIAL_SESSIONS[0], modelId: 'test-model', webSearchEnabled: false };
  const historyMessages = Array.from({ length: 6 }, (_,index) => [
    chat.createMessage({
      sessionId: session.id,
      role: 'user',
      modelId: session.modelId,
      content: `ARCHIVED-CODE-${index}: ${'harbor maintenance planning '.repeat(50)}`
    }),
    chat.createMessage({
      sessionId: session.id,
      role: 'assistant',
      modelId: session.modelId,
      content: 'Detailed operational recommendations for the harbor. '.repeat(50)
    })
  ]).flat();
  const { output } = new ContextOrchestrator().assemble({
    session,
    historyMessages,
    userPrompt: 'Summarize the latest plan in one short sentence.',
    memories: [],
    maxContextTokens: 1536,
    maxGenerationTokens: 512
  });

  assert.equal(output.tokenBudget.isBudgetExceeded, false);
  assert.ok(output.tokenBudget.maxGenerationTokens >= 64);
  assert.ok(output.tokenBudget.totalAssembledTokens + output.tokenBudget.maxGenerationTokens + 500 <= 1536);
  assert.equal(output.composedSystemPrompt.includes('ARCHIVED-CODE-'), false);
  assert.ok(output.normalizedHistory.length < historyMessages.length);
});

test('context pressure pruning removes oldest history and keeps the latest user turn', () => {
  const fitted = fitConversationToContext([
    { role: 'user', content: 'old message '.repeat(200) },
    { role: 'assistant', content: 'middle response '.repeat(200) },
    { role: 'user', content: 'latest question' }
  ], 'system', [], 64, 1024);

  assert.equal(fitted.prunedCount, 2);
  assert.equal(fitted.messages.length, 1);
  assert.equal(fitted.messages[0].content, 'latest question');
  assert.ok(fitted.usedTokens < 1024);
});

test('fitted context counts attached images as a fixed token cost', () => {
  const textOnly = fitConversationToContext(
    [{ role: 'user', content: 'what is in this picture?' }],
    'system',
    [],
    64,
    4096
  );
  const withImage = fitConversationToContext(
    [{ role: 'user', content: 'what is in this picture?', imageIds: ['a'.repeat(32)] }],
    'system',
    [],
    64,
    4096
  );
  assert.ok(withImage.usedTokens >= textOnly.usedTokens + 768);
});

test('context budget failure is explicit when fixed prompt and response headroom cannot fit', () => {
  assert.throws(
    () => fitConversationToContext([{ role: 'user', content: 'question' }], 'system', [], 4096, 512),
    (error: unknown) => error instanceof Error && error.message.includes('effective 512-token context budget')
  );
});

test('response tokens are capped to the remaining context budget', () => {
  const fitted = fitConversationToContext(
    [{ role: 'user', content: 'question' }],
    'system',
    [],
    4096,
    4096
  );
  assert.ok(fitted.maxGenerationTokens >= 64);
  assert.ok(fitted.maxGenerationTokens < 4096);
  assert.ok(fitted.usedTokens + fitted.maxGenerationTokens + 500 <= 4096);
});

test('older turns are archived before the configured response length is reduced', () => {
  const fitted = fitConversationToContext([
    { role: 'user', content: 'first archived topic '.repeat(60) },
    { role: 'assistant', content: 'first archived answer '.repeat(60) },
    { role: 'user', content: 'second recent topic '.repeat(20) },
    { role: 'assistant', content: 'second recent answer '.repeat(20) },
    { role: 'user', content: 'latest question' }
  ], 'system', [], 768, 2048);

  assert.equal(fitted.maxGenerationTokens, 768, 'the full configured response length stays available');
  assert.ok(fitted.prunedCount >= 2, 'the oldest turn is archived to make room');
  assert.equal(fitted.messages.at(-1)?.content, 'latest question');
  assert.ok(fitted.usedTokens + fitted.maxGenerationTokens + 500 <= 2048);
});

test('context fitting accounts for tool-call arguments when pruning history', () => {
  const fitted = fitConversationToContext([
    { role: 'user', content: 'earlier question' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{
        id: 'call-1',
        function: { name: 'large_input', arguments: JSON.stringify({ value: 'x'.repeat(6000) }) }
      }]
    },
    { role: 'tool', content: 'tool result' },
    { role: 'user', content: 'latest question' }
  ], '', [], 64, 1024);

  assert.deepEqual(fitted.messages, [{ role: 'user', content: 'latest question' }]);
  assert.ok(fitted.prunedCount >= 3);

  assert.throws(() => fitConversationToContext([
    { role: 'user', content: 'latest question' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'call-2', function: { name: 'large_input', arguments: 'x'.repeat(6000) } }]
    },
    { role: 'tool', content: 'tool result' }
  ], '', [], 64, 1024), /context budget/);
});

test('dynamic prompt token calibration adapts estimates from llama.cpp usage feedback', async () => {
  const {
    applyTokenCalibration,
    clearPromptTokenCalibrations,
    getPromptTokenCalibration,
    recordPromptTokenCalibration
  } = await import('../../server/llamacpp/tokenEstimator');

  clearPromptTokenCalibrations();
  assert.equal(getPromptTokenCalibration('Qwen3.5-4B-Q4_K_M').ratio, 1.0);
  assert.equal(applyTokenCalibration(100, 'Qwen3.5-4B-Q4_K_M'), 100);

  const updated = recordPromptTokenCalibration('Qwen3.5-4B-Q4_K_M', 1000, 1200);
  assert.equal(updated.ratio, 1.2);
  assert.equal(updated.samples, 1);
  assert.equal(applyTokenCalibration(1000, 'Qwen3.5-4B-Q4_K_M'), 1200);

  const fittedScaled = fitConversationToContext([
    { role: 'user', content: 'word '.repeat(250) },
    { role: 'user', content: 'latest question' }
  ], 'system', [], 64, 1024, updated.ratio);
  assert.ok(fittedScaled.usedTokens > 0);
  clearPromptTokenCalibrations();
});

test('pre-flight /tokenize calibration sets initial ratio before first completion and falls back cleanly', async (t) => {
  const {
    calibratePromptTokensWithServer,
    clearPromptTokenCalibrations,
    getPromptTokenCalibration
  } = await import('../../server/llamacpp/tokenEstimator');
  const { estimateTokenCount } = await import('../../src/utils/tokens');

  clearPromptTokenCalibrations();
  const sampleText = 'Precise pre-flight tokenization test message '.repeat(12);
  const heuristic = estimateTokenCount(sampleText);
  const exactCount = Math.round(heuristic * 1.25);

  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ tokens: new Array(exactCount).fill(1) })
  );
  const calibrated = await calibratePromptTokensWithServer({
    baseUrl: 'http://127.0.0.1:8080',
    modelId: 'Qwen3.5-9B-Q4_K_M',
    sampleText
  });
  assert.equal(calibrated.samples, 1);
  assert.ok(calibrated.ratio >= 1.2 && calibrated.ratio <= 1.3);

  // Graceful fallback when /tokenize is unavailable for an uncalibrated model
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('ECONNREFUSED');
  });
  const fallback = await calibratePromptTokensWithServer({
    baseUrl: 'http://127.0.0.1:8080',
    modelId: 'gemma-4-12B-it-Q4_K_M',
    sampleText
  });
  assert.equal(fallback.samples, 0);
  assert.equal(fallback.ratio, 1.0);
  assert.equal(getPromptTokenCalibration('gemma-4-12B-it-Q4_K_M').ratio, 1.0);
  clearPromptTokenCalibrations();
});

test('memory probe results are sized so the follow-up answer keeps its response room', () => {
  const fitted = fitConversationToContext([{ role: 'user', content: 'question' }], 'system', [], 768, 2048);
  assert.ok(fitted.availableGenerationTokens >= fitted.maxGenerationTokens);

  assert.equal(memoryProbeTokenBudget({ availableGenerationTokens: 3000, answerTokens: 768, configuredMaxTokens: 500 }), 500);
  assert.equal(memoryProbeTokenBudget({ availableGenerationTokens: 1000, answerTokens: 768, configuredMaxTokens: 500 }), 500,
    'when the answer cannot get its full length, the probe and answer share the room');
  assert.equal(memoryProbeTokenBudget({ availableGenerationTokens: 1400, answerTokens: 768, configuredMaxTokens: 1000 }), 700);
  assert.equal(memoryProbeTokenBudget({ availableGenerationTokens: 600, answerTokens: 768, configuredMaxTokens: 500 }), 300);
  assert.ok(memoryProbeTokenBudget({ availableGenerationTokens: 0, answerTokens: 768, configuredMaxTokens: 500 }) >= 1);
});

test('a full chat can trade old history for memory evidence without dropping the latest question or answer budget', () => {
  const latest = { role: 'user', content: 'Recall the original calibration code.' };
  const history = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', content: 'Engineering log observations '.repeat(70)
  }));
  const messages = [...history, latest];
  const fitted = fitConversationToContext(messages, 'system instructions', [], 256, 3072);
  const toolCall = { role: 'assistant', content: null, tool_calls: [
    { id: 'recall', type: 'function', function: { name: 'memory_probe', arguments: '{"query":"original calibration"}' } }
  ] };
  const limit = memoryProbeLimitForRound({
    fitted, roundMessages: [toolCall], answerTokens: 256, configuredMaxTokens: 1000, calibrationScale: 1
  });
  assert.equal(limit, 1000, 'old history must not consume the requested recall budget');
  assert.ok(limit > memoryProbeTokenBudget({
    availableGenerationTokens: fitted.availableGenerationTokens, answerTokens: 256, configuredMaxTokens: 1000
  }));
  const evidence = { role: 'tool', tool_call_id: 'recall', content: 'Recovered calibration evidence '.repeat(100) };
  const next = fitConversationToContext([...messages, toolCall, evidence], 'system instructions', [], 256, 3072);
  assert.ok(next.messages.includes(latest));
  assert.ok(next.messages.includes(toolCall));
  assert.ok(next.messages.includes(evidence));
  assert.equal(next.maxGenerationTokens, 256);
  assert.ok(next.prunedCount > 0);
});

test('the archived-context summary never takes room from the configured response length', () => {
  const tight = fitConversationToContext([{ role: 'user', content: 'question' }], 'system', [], 768, 1400);
  assert.equal(canAffordContextSummary({ fitted: tight, summaryTokens: 150, answerTokens: 768 }), false);

  const roomy = fitConversationToContext([{ role: 'user', content: 'question' }], 'system', [], 768, 4096);
  assert.equal(canAffordContextSummary({ fitted: roomy, summaryTokens: 150, answerTokens: 768 }), true);
  assert.equal(canAffordContextSummary({ fitted: roomy, summaryTokens: 0, answerTokens: 768 }), false);
});

test('chat requests forward the configured response length; only the server, which archives turns, may lower it', () => {
  const controller = fs.readFileSync(path.join(process.cwd(), 'src', 'hooks', 'useChatController.ts'), 'utf-8');
  assert.equal(controller.includes('maxTokens: turnPrep.inferencePayload.body.max_tokens'), false,
    'the client-side estimate must not silently replace the user setting');
  assert.ok(controller.includes('maxTokens, ttlSeconds: effectiveTtl'));
});