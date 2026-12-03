// SSE Streaming Engine for Built-In llama.cpp Runtime & Diagnostic Reporting
export interface OpenAiStreamOptions {
  endpointUrl: string;
  modelName: string;
  messages: Array<Record<string, unknown>>;
  allowTools: boolean;
  openAiTools: Array<Record<string, unknown>>;
  temperature: number;
  topP: number;
  maxTokens: number;
  repeatPenalty: number;
  thinkingEnabled: boolean;
  reasoningEffort: 'low' | 'medium' | 'high';
  thinkingBudget?: number;
  abortSignal: AbortSignal;
  onChunk: (text: string) => void;
  onToolCallReady?: (call: import('./chatToolDetector').ParsedToolCall) => void;
  /** Longest wait for llama.cpp to start responding (prompt processing, model load). */
  firstResponseTimeoutMs?: number;
  /** Longest silence allowed between streamed chunks once the response has started. */
  idleTimeoutMs?: number;
}

export interface StreamTurnResult {
  streamedAny: boolean;
  accumulatedText: string;
  contentText: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  /** True when the answer was cut off by the response-token limit (finish_reason "length"). */
  truncated: boolean;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
  estimatedCompletionTokens: number;
  estimatedReasoningTokens: number;
  reasoningTruncated: boolean;
}

export {
  parseXmlFunctionBlock,
  extractInlineGgufToolCalls,
  detectRawJsonToolCalls,
  stripRawJsonToolCalls,
  extractJsonBlocks,
  extractJsonSpans,
  isTopLevelJsonComplete
} from './chatToolDetector';
import {
  extractInlineGgufToolCalls,
  detectRawJsonToolCalls,
  stripRawJsonToolCalls,
  isTopLevelJsonComplete
} from './chatToolDetector';
import { InlineToolStreamFilter, stripInlineXmlToolBlocks } from './inlineToolStreamFilter';
import { resolveReasoningBudget } from '../../src/utils/reasoningBudget';
import { GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { estimateTokenCount } from '../../src/utils/tokens';

const TOKEN_LIMIT_WITHOUT_ANSWER =
  'Inference reached the Maximum Response Tokens limit before producing an answer. Raise Maximum Response Tokens or lower the reasoning budget in Settings.';
const TOKEN_LIMIT_DURING_TOOL_CALL =
  'Inference reached the Maximum Response Tokens limit while writing a tool call. Raise Maximum Response Tokens in Settings.';

function estimateRoundTokens(
  reasoningText: string,
  visibleText: string,
  toolCalls: Array<{ id: string; name: string; arguments: string }>
): { completion: number; reasoning: number } {
  const reasoning = estimateTokenCount(reasoningText);
  const visible = estimateTokenCount(visibleText);
  const tools = toolCalls.length > 0 ? estimateTokenCount(JSON.stringify(toolCalls)) : 0;
  return { completion: reasoning + visible + tools, reasoning };
}

function clipToTokenBudget(text: string, maxTokens: number): { text: string; truncated: boolean } {
  const clean = String(text || '');
  const budget = Math.max(0, Math.floor(maxTokens));
  if (budget === 0) return { text: '', truncated: clean.length > 0 };
  if (estimateTokenCount(clean) <= budget) return { text: clean, truncated: false };
  let low = 0;
  let high = clean.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokenCount(clean.slice(0, middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  let boundary = low;
  const lastSpace = clean.lastIndexOf(' ', boundary);
  if (lastSpace >= Math.floor(boundary * 0.7)) boundary = lastSpace;
  return { text: clean.slice(0, boundary).trimEnd(), truncated: true };
}

/** Returns true when the model stopped at the token limit; throws for any other abnormal finish. */
function checkFinishReason(reason: string | null | undefined): boolean {
  if (!reason || reason === 'stop' || reason === 'tool_calls' || reason === 'function_call') return false;
  if (reason === 'length') return true;
  throw new Error(`Inference stopped without completing its answer: ${reason}.`);
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// Slow models may stream for many minutes, so only inactivity (not total duration) ends a request.
class StreamWatchdog {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private stallMessage = '';
  readonly signal = this.controller.signal;

  arm(ms: number, stallMessage: string) {
    clearTimeout(this.timer);
    this.stallMessage = stallMessage;
    this.timer = setTimeout(() => this.controller.abort(new Error(this.stallMessage)), ms);
  }

  get stalledError(): Error | null {
    return this.controller.signal.aborted ? new Error(this.stallMessage) : null;
  }

  dispose() {
    clearTimeout(this.timer);
  }
}

export async function streamOpenAiCompletion(options: OpenAiStreamOptions): Promise<StreamTurnResult> {
  const watchdog = new StreamWatchdog();
  try {
    return await streamWithWatchdog(options, watchdog);
  } catch (error) {
    const stalled = watchdog.stalledError;
    if (stalled && !options.abortSignal.aborted) throw stalled;
    throw error;
  } finally {
    watchdog.dispose();
  }
}

async function streamWithWatchdog(options: OpenAiStreamOptions, watchdog: StreamWatchdog): Promise<StreamTurnResult> {
  const {
    endpointUrl, modelName, messages, allowTools, openAiTools, temperature, topP,
    maxTokens, repeatPenalty, thinkingEnabled, reasoningEffort, thinkingBudget,
    abortSignal, onChunk
  } = options;
  const firstResponseTimeoutMs = options.firstResponseTimeoutMs ?? GENERATION_DEFAULTS.streamFirstResponseTimeoutMs;
  const idleTimeoutMs = options.idleTimeoutMs ?? GENERATION_DEFAULTS.streamIdleTimeoutMs;
  const armIdle = () => watchdog.arm(idleTimeoutMs,
    `Inference stalled: llama.cpp sent no output for ${Math.round(idleTimeoutMs / 1000)} seconds.`);

  let accumulatedText = '';
  let contentText = '';
  const allowedToolNames = new Set<string>();
  for (const t of openAiTools || []) {
    const fnName = (((t as Record<string, unknown>).function as Record<string, unknown>)?.name ||
      (t as Record<string, unknown>).name || '') as string;
    if (fnName) allowedToolNames.add(fnName.toLowerCase());
  }

  // llama.cpp enforces reasoning_budget_tokens per request (0 ends thinking immediately).
  const reasoningBudget = resolveReasoningBudget({ thinkingEnabled, reasoningEffort, thinkingBudget, maxTokens });
  const requestBody = JSON.stringify({
    model: modelName, messages, temperature, top_p: topP, max_tokens: maxTokens,
    repeat_penalty: repeatPenalty, stream: true,
    stream_options: { include_usage: true },
    chat_template_kwargs: { enable_thinking: Boolean(thinkingEnabled) },
    reasoning_budget_tokens: reasoningBudget,
    ...(thinkingEnabled ? { reasoning_effort: reasoningEffort } : {}),
    ...(allowTools && openAiTools.length > 0 ? { tools: openAiTools, tool_choice: 'auto', parallel_tool_calls: true } : {})
  });

  let streamRes: Response | null = null;
  watchdog.arm(firstResponseTimeoutMs,
    `Inference timed out: llama.cpp did not start responding within ${Math.round(firstResponseTimeoutMs / 1000)} seconds.`);
  const requestSignal = AbortSignal.any([abortSignal, watchdog.signal]);
  for (let attempt = 0; attempt < 24; attempt++) {
    if (abortSignal.aborted) break;
    streamRes = await fetch(endpointUrl, {
      method: 'POST',
      redirect: 'error',
      signal: requestSignal,
      headers: { 'Content-Type': 'application/json' },
      body: requestBody
    });
    if (streamRes.status !== 503) break;
    if (attempt < 23) {
      await streamRes.body?.cancel().catch(() => undefined);
      await waitWithAbort(500, abortSignal);
    }
  }

  if (!streamRes || !streamRes.ok || !streamRes.body) {
    if (abortSignal.aborted) {
      await streamRes?.body?.cancel().catch(() => undefined);
      throw new DOMException('Inference was cancelled.', 'AbortError');
    }
    if (!streamRes) throw new Error('Inference endpoint returned no response.');
    let detail = '';
    try {
      const errJson = JSON.parse(await streamRes.text()) as { error?: { message?: string } | string };
      const msg = typeof errJson?.error === 'string' ? errJson.error : errJson?.error?.message;
      if (msg) detail = `: ${msg}`;
    } catch {}
    throw new Error(`Inference endpoint returned HTTP ${streamRes.status}${detail}.`);
  }

  armIdle();
  const contentType = streamRes.headers.get('content-type') || '';
  if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
    const jsonBody = (await streamRes.json()) as {
      error?: { message?: string } | string;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string;
          reasoning_content?: string;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    if (jsonBody.error) {
      const message = typeof jsonBody.error === 'string' ? jsonBody.error : jsonBody.error.message;
      throw new Error(`Inference failed: ${message || 'Unknown upstream error.'}`);
    }
    const jsonUsage = jsonBody.usage && (typeof jsonBody.usage.prompt_tokens === 'number' || typeof jsonBody.usage.completion_tokens === 'number')
      ? {
          promptTokens: typeof jsonBody.usage.prompt_tokens === 'number' ? jsonBody.usage.prompt_tokens : undefined,
          completionTokens: typeof jsonBody.usage.completion_tokens === 'number' ? jsonBody.usage.completion_tokens : undefined
        }
      : undefined;
    const jsonTruncated = checkFinishReason(jsonBody.choices?.[0]?.finish_reason);
    const firstMsg = jsonBody.choices?.[0]?.message;
    const boundedReasoning = clipToTokenBudget(
      firstMsg?.reasoning_content || '',
      reasoningBudget
    );
    const tcs = (firstMsg?.tool_calls || []).map((tc, idx) => ({
      id: tc.id || `call_${idx}`,
      name: tc.function?.name || '',
      arguments: tc.function?.arguments || '{}'
    }));
    if (tcs.length > 0) {
      if (jsonTruncated) throw new Error(TOKEN_LIMIT_DURING_TOOL_CALL);
      const estimated = estimateRoundTokens(
        boundedReasoning.text,
        firstMsg?.content || '',
        tcs
      );
      return {
        streamedAny: false,
        accumulatedText: '',
        contentText: firstMsg?.content || '',
        toolCalls: tcs,
        truncated: false,
        usage: jsonUsage,
        estimatedCompletionTokens: estimated.completion,
        estimatedReasoningTokens: estimated.reasoning,
        reasoningTruncated: boundedReasoning.truncated
      };
    }
    if (jsonTruncated && !firstMsg?.content?.trim()) throw new Error(TOKEN_LIMIT_WITHOUT_ANSWER);
    let fullOut = '';
    if (boundedReasoning.text) {
      fullOut += `<think>\n${boundedReasoning.text}\n</think>\n\n`;
    }
    if (firstMsg?.content) {
      fullOut += firstMsg.content;
      contentText = firstMsg.content;
    }
    const inlineCalls = allowTools ? extractInlineGgufToolCalls(fullOut) : [];
    const rawJsonCalls =
      allowTools && inlineCalls.length === 0
        ? detectRawJsonToolCalls(fullOut, allowedToolNames)
        : [];
    const resolvedCalls = inlineCalls.length > 0 ? inlineCalls : rawJsonCalls;
    if (resolvedCalls.length > 0) {
      if (jsonTruncated) throw new Error(TOKEN_LIMIT_DURING_TOOL_CALL);
      const estimated = estimateRoundTokens(boundedReasoning.text, '', resolvedCalls);
      return {
        streamedAny: false,
        accumulatedText: '',
        contentText: '',
        toolCalls: resolvedCalls,
        truncated: false,
        usage: jsonUsage,
        estimatedCompletionTokens: estimated.completion,
        estimatedReasoningTokens: estimated.reasoning,
        reasoningTruncated: boundedReasoning.truncated
      };
    }
    if (fullOut) {
      accumulatedText += fullOut;
      onChunk(fullOut);
      const estimated = estimateRoundTokens(boundedReasoning.text, contentText, []);
      return {
        streamedAny: true,
        accumulatedText,
        contentText,
        toolCalls: [],
        truncated: jsonTruncated,
        usage: jsonUsage,
        estimatedCompletionTokens: estimated.completion,
        estimatedReasoningTokens: estimated.reasoning,
        reasoningTruncated: boundedReasoning.truncated
      };
    }
    return {
      streamedAny: false,
      accumulatedText: '',
      contentText: '',
      toolCalls: [],
      truncated: false,
      usage: jsonUsage,
      estimatedCompletionTokens: 0,
      estimatedReasoningTokens: 0,
      reasoningTruncated: boundedReasoning.truncated
    };
  }

  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  let inReasoningBlock = false;
  let reasoningText = '';
  let reasoningTruncated = false;
  let streamedAny = false;
  let receivedDone = false;
  let truncated = false;
  let streamUsage: { promptTokens?: number; completionTokens?: number } | undefined;
  const toolCallMap = new Map<number, { id: string; name: string; arguments: string }>();
  const submittedCalls = new Map<number, string>();
  const toolFilter = new InlineToolStreamFilter(allowTools, allowedToolNames, onChunk);
  let inContentReasoningBlock = false;
  let bufferedContent = '';

  const closeReasoningIfNeeded = () => {
    if (inReasoningBlock) {
      inReasoningBlock = false;
      const closeThink = '\n</think>\n\n';
      accumulatedText += closeThink;
      onChunk(closeThink);
    }
  };

  const emitReasoningDelta = (text: string) => {
    const cleanText = text
      .replaceAll('<think>', '')
      .replaceAll('</think>', '');
    if (!cleanText) return;
    const boundedReasoningText = clipToTokenBudget(
      `${reasoningText}${cleanText}`,
      reasoningBudget
    );
    const acceptedText = boundedReasoningText.text.slice(reasoningText.length);
    if (boundedReasoningText.truncated) reasoningTruncated = true;
    if (!acceptedText) return;
    if (!inReasoningBlock) {
      inReasoningBlock = true;
      const openThink = '<think>\n';
      accumulatedText += openThink;
      onChunk(openThink);
    }
    accumulatedText += acceptedText;
    reasoningText += acceptedText;
    streamedAny = true;
    onChunk(acceptedText);
  };

  const emitVisibleContentDelta = (text: string) => {
    if (!text) return;
    closeReasoningIfNeeded();
    accumulatedText += text;
    contentText += text;
    streamedAny = true;
    toolFilter.push(text);
  };

  const pendingTagSuffixLength = (text: string, marker: string) => {
    const lower = text.toLowerCase();
    for (let length = Math.min(marker.length - 1, lower.length); length > 0; length--) {
      if (lower.endsWith(marker.slice(0, length))) return length;
    }
    return 0;
  };

  const processContentDelta = (text: string) => {
    bufferedContent += text;
    while (bufferedContent) {
      const lower = bufferedContent.toLowerCase();
      if (!inContentReasoningBlock) {
        const openIndex = lower.indexOf('<think>');
        if (openIndex < 0) {
          const pendingLength = pendingTagSuffixLength(bufferedContent, '<think>');
          const flushLength = bufferedContent.length - pendingLength;
          if (flushLength === 0) return;
          emitVisibleContentDelta(bufferedContent.slice(0, flushLength));
          bufferedContent = bufferedContent.slice(flushLength);
          return;
        }
        emitVisibleContentDelta(bufferedContent.slice(0, openIndex));
        bufferedContent = bufferedContent.slice(openIndex + '<think>'.length);
        inContentReasoningBlock = true;
        continue;
      }

      const closeIndex = lower.indexOf('</think>');
      if (closeIndex < 0) {
        const pendingLength = pendingTagSuffixLength(bufferedContent, '</think>');
        const flushLength = bufferedContent.length - pendingLength;
        if (flushLength === 0) return;
        emitReasoningDelta(bufferedContent.slice(0, flushLength));
        bufferedContent = bufferedContent.slice(flushLength);
        return;
      }
      emitReasoningDelta(bufferedContent.slice(0, closeIndex));
      bufferedContent = bufferedContent.slice(closeIndex + '</think>'.length);
      inContentReasoningBlock = false;
      closeReasoningIfNeeded();
    }
  };

  const flushBufferedContent = () => {
    if (!bufferedContent) return;
    if (inContentReasoningBlock) emitReasoningDelta(bufferedContent);
    else emitVisibleContentDelta(bufferedContent);
    bufferedContent = '';
    closeReasoningIfNeeded();
  };

  let streamEndedCleanly = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      armIdle();
      sseBuffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = sseBuffer.split('\n');
      sseBuffer = done ? '' : lines.pop() || '';

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') { receivedDone = true; break; }

          let parsed: {
            error?: { message?: string } | string;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string;
                reasoning_content?: string;
                reasoning?: string;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          try { parsed = JSON.parse(payload); }
          catch { throw new Error('Inference returned a malformed streaming frame.'); }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Inference returned a malformed streaming frame.');
          }
          if (parsed.error) {
            const message = typeof parsed.error === 'string' ? parsed.error : parsed.error.message;
            throw new Error(`Inference stream failed: ${message || 'Unknown upstream error.'}`);
          }
          if (parsed.usage && (typeof parsed.usage.prompt_tokens === 'number' || typeof parsed.usage.completion_tokens === 'number')) {
            streamUsage = {
              promptTokens: typeof parsed.usage.prompt_tokens === 'number' ? parsed.usage.prompt_tokens : streamUsage?.promptTokens,
              completionTokens: typeof parsed.usage.completion_tokens === 'number' ? parsed.usage.completion_tokens : streamUsage?.completionTokens
            };
          }
          if (checkFinishReason(parsed.choices?.[0]?.finish_reason)) truncated = true;
          const delta = parsed.choices?.[0]?.delta;
          if (!delta) continue;

          if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
            closeReasoningIfNeeded();
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const existing = toolCallMap.get(idx) || {
                id: tc.id || `call_${idx}`,
                name: '',
                arguments: ''
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.name += tc.function.name;
              if (tc.function?.arguments) existing.arguments += tc.function.arguments;
              toolCallMap.set(idx, existing);
              if (allowTools && options.onToolCallReady && existing.name && isTopLevelJsonComplete(existing.arguments)) {
                const signature = JSON.stringify({ ...existing, arguments: JSON.parse(existing.arguments) });
                const submitted = submittedCalls.get(idx);
                if (submitted && submitted !== signature) throw new Error('Model changed a tool call after submitting its arguments.');
                if (!submitted) {
                  submittedCalls.set(idx, signature);
                  options.onToolCallReady({ ...existing });
                }
              }
            }
          }

          const rawReasoningDelta = delta.reasoning_content || delta.reasoning;
          if (rawReasoningDelta) {
            emitReasoningDelta(rawReasoningDelta);
          }

          if (delta.content) {
            processContentDelta(delta.content);
          }
      }
      if (receivedDone) {
        await reader.cancel().catch(() => undefined);
        streamEndedCleanly = true;
        break;
      }
      if (done) {
        streamEndedCleanly = true;
        break;
      }
    }
  } finally {
    if (!streamEndedCleanly) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }

  if (!receivedDone) throw new Error('Inference stream ended before the completion marker.');
  flushBufferedContent();

  const structuredCalls = Array.from(toolCallMap.values()).filter((t) => t.name);
  const inlineCalls =
    structuredCalls.length === 0
      ? extractInlineGgufToolCalls(accumulatedText)
      : [];
  const rawJsonCalls =
    structuredCalls.length === 0 && inlineCalls.length === 0
      ? detectRawJsonToolCalls(accumulatedText, allowedToolNames)
      : [];
  const finalToolCalls = allowTools
    ? (structuredCalls.length > 0
        ? structuredCalls
        : inlineCalls.length > 0
          ? inlineCalls
          : rawJsonCalls)
    : [];

  const stillInInlineToolBlock = toolFilter.isInXmlToolBlock();
  toolFilter.flush(finalToolCalls.length);

  let cleanedContent = stripInlineXmlToolBlocks(contentText);
  if (finalToolCalls.length > 0 && structuredCalls.length === 0 && inlineCalls.length === 0) {
    cleanedContent = stripRawJsonToolCalls(cleanedContent, allowedToolNames);
  }
  const thinkOpen = cleanedContent.toLowerCase().indexOf('<think>');
  const thinkClose = cleanedContent.toLowerCase().indexOf('</think>');
  if (thinkOpen !== -1 && thinkClose !== -1 && thinkClose > thinkOpen) {
    cleanedContent =
      cleanedContent.slice(0, thinkOpen) + cleanedContent.slice(thinkClose + '</think>'.length);
  }
  const cleanContentText = cleanedContent.trim();
  if (truncated && (finalToolCalls.length > 0 || stillInInlineToolBlock)) throw new Error(TOKEN_LIMIT_DURING_TOOL_CALL);
  if (truncated && !cleanContentText) throw new Error(TOKEN_LIMIT_WITHOUT_ANSWER);
  const estimated = estimateRoundTokens(reasoningText, cleanContentText, finalToolCalls);

  return {
    streamedAny,
    accumulatedText,
    contentText: cleanContentText,
    toolCalls: finalToolCalls,
    truncated,
    usage: streamUsage,
    estimatedCompletionTokens: estimated.completion,
    estimatedReasoningTokens: estimated.reasoning,
    reasoningTruncated
  };
}
