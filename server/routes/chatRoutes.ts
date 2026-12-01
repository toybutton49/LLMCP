import type { Express, Request } from 'express';
import { APP_ENV } from '../config/env';
import { serverLogger } from '../config/logger';
import type { LocalDatabaseSchema } from '../db/localDatabase';
import { getLlamaCppLoadOptions, resolveModelConfig } from '../db/modelConfigs';
import { acquireInferenceLock } from '../llamacpp/inferenceLock';
import { scanLocalFilesystemModels } from '../../server-db';
import { beginActiveInferenceStream, endActiveInferenceStream, executeLlamaCppLoadWithTtl, refreshActiveTtlTimer } from '../llamacpp/llamaCppTtl';
import { toLlamaCppTools } from '../llamacpp/llamaCppEngine';
import {
  estimateSessionContextUsage, markActiveContextCompleted, publishContextPressure
} from '../llamacpp/runtimeTelemetry';
import { memoryProbeLimitForRound } from '../llamacpp/contextBudget';
import { recordPromptTokenCalibration } from '../llamacpp/tokenEstimator';
import { ACTIVE_CONTEXT_MESSAGES } from '../../src/utils/contextWindow';
import { stripThinkingTags } from '../../src/utils/promptAndMutations';
import { buildRuntimeToolSchemas } from '../../src/tools';
import { sanitizeLoopbackEndpoint } from '../../src/utils/endpointSecurity';
import { HARDWARE_DEFAULTS, MEMORY_PROBE_DEFAULTS, GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { requireEmbeddingModel } from '../llamacpp/embeddingRetrieval';
import { MEMORY_PROBE_TOOL_NAME, MEMORY_PROBE_TOOL_SCHEMA } from '../../src/tools/memoryProbeSystemTool';
import type { CallableToolSchema } from '../../src/tools/types';
import {
  performBuiltInWebGrounding, prepareChatWebGroundingRequest, executeChatWebGrounding,
  extractInlineModelToolCalls, executeModelToolCallOnServer, describeMemoryProbeStatus
} from './chatToolEnricher';
import { streamOpenAiCompletion } from './chatStreamingEngine';
import { generateSessionTitle } from '../llamacpp/sessionTitleGenerator';
import { AppError, toAppErrorPayload } from '../../src/utils/appErrors';
import { parseChatPromptRequestForHttp } from './chatPromptRequest';
import { appendRoundAnswerText, collectRetainedMessageIds, normalizeConversationWithSourceIds, pruneChatHistory } from './chatHistoryPruning';
import {
  buildRoundUnifiedSystemPrompt,
  normalizeChatGenerationParams,
  prepareFittedChatRound
} from './chatRequestHelpers';
import type { ContextOffloadManager, ContextOffloadStatus } from '../llamacpp/contextOffloadManager';
import { StreamingToolRound } from './streamingToolRound';
interface ChatStreamResponse {
  readonly writableEnded: boolean;
  statusCode?: number;
  setHeader(name: string, value: string): unknown;
  flushHeaders?(): void;
  write(chunk: string): unknown;
  end(chunk?: string): unknown;
  on(event: 'close', listener: () => void): unknown;
}
export function registerChatRoutes(
  app: Express,
  getLocalDb: () => LocalDatabaseSchema,
  contextOffloadManager?: Pick<ContextOffloadManager, 'subscribeStatus'>
): void {
  const handler = createChatHandler(getLocalDb, undefined, undefined, contextOffloadManager);
  app.post('/api/chat/stream', (req, res, next) => {
    void handler(req, res).catch(next);
  });
}
export function createChatHandler(
  getLocalDb: () => LocalDatabaseSchema,
  loadModel: typeof executeLlamaCppLoadWithTtl = executeLlamaCppLoadWithTtl,
  runWebGrounding: typeof performBuiltInWebGrounding = performBuiltInWebGrounding,
  contextOffloadManager?: Pick<ContextOffloadManager, 'subscribeStatus'>,
  runTool: typeof executeModelToolCallOnServer = executeModelToolCallOnServer
) {
  return async (req: Pick<Request, 'body'>, res: ChatStreamResponse): Promise<void> => {
    const startMs = Date.now();
    const localDb = getLocalDb();
    const parsedRequest = parseChatPromptRequestForHttp(req.body, res);
    if (!parsedRequest) return;
    const { sessionId, modelId, messages, enabledPluginIds } = parsedRequest;
    const { preparedSystemPrompt = '', forceWebGrounding = false } = req.body;
    const modelsDir = APP_ENV.modelsDir;
    const discoveredGgufs = scanLocalFilesystemModels().ggufFiles;
    const gen = normalizeChatGenerationParams(req.body as Record<string, unknown>, localDb, sessionId);
    const {
      allowWebSearch, temperature: effectiveTemp, topP: effectiveTopP, maxTokens: effectiveMaxTokens,
      repeatPenalty: effectiveRepeatPenalty, thinkingBudget: effectiveThinkingBudget,
      thinkingEnabled: effectiveThinkingEnabled, reasoningEffort: effectiveReasoningEffort,
      ttlSeconds: effectiveTtlSeconds
    } = gen;

    serverLogger.info('inference', 'chat.stream.start', {
      providerId: 'llamacpp',
      modelId: modelId || '(none)',
      sessionId,
      messageCount: Array.isArray(messages) ? messages.length : 0,
      enabledPluginCount: Array.isArray(enabledPluginIds) ? enabledPluginIds.length : 0,
      webSearchEnabled: allowWebSearch,
      thinkingEnabled: effectiveThinkingEnabled,
      reasoningEffort: effectiveReasoningEffort,
      ttlSeconds: effectiveTtlSeconds
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let unsubscribeOffload: (() => void) | undefined;
    const sendEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        const payload =
          data && typeof data === 'object'
            ? event === 'tool'
              ? { type: event, invocation: data, ...(data as Record<string, unknown>) }
              : { type: event, ...(data as Record<string, unknown>) }
            : { type: event, data };
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      }
      if (event === 'error' || event === 'done') unsubscribeOffload?.();
    };
    const abortController = new AbortController();
    let offloadWasIndexing = false;
    unsubscribeOffload = contextOffloadManager?.subscribeStatus((status: ContextOffloadStatus) => {
      if (status.state === 'indexing') {
        offloadWasIndexing = true;
        sendEvent('status', {
          phase: 'context_offload',
          message: `Nomic is indexing ${status.staleRecords} archived conversation record(s) for future context retrieval.`
        });
      } else if (status.state === 'blocked' || status.state === 'error') {
        sendEvent('status', {
          phase: 'context_offload',
          message: `Archived context indexing ${status.state}: ${status.lastError || 'No error details were provided.'}`
        });
      } else if (offloadWasIndexing) {
        offloadWasIndexing = false;
        sendEvent('status', {
          phase: 'context_offload',
          message: `Archived context indexing completed; ${status.indexedRecords} records have been indexed.`
        });
      }
    });
    res.on('close', () => {
      unsubscribeOffload?.();
      if (!res.writableEnded) abortController.abort();
    });
    if (!modelId || discoveredGgufs.length === 0) {
      const error = !modelId
        ? 'No chat model is selected. Select a GGUF chat model in Settings > Model.'
        : `No GGUF chat model files were found in ${modelsDir}.`;
      serverLogger.error('inference', 'chat.stream.model_unavailable', new Error(error));
      const payload = toAppErrorPayload(new AppError(
        'CHAT_MODEL_UNAVAILABLE',
        'Chat',
        error,
        `Scan ${modelsDir} and select an available chat model in Settings > Model.`
      ), {
        code: 'CHAT_MODEL_UNAVAILABLE',
        feature: 'Chat',
        action: `Scan ${modelsDir} and select an available chat model in Settings > Model.`
      });
      sendEvent('error', { ...payload, error: `${payload.error} Next step: ${payload.action}` });
      res.end();
      return;
    }
    try {
      requireEmbeddingModel(String(localDb.memoryEmbeddingConfig.embeddingModel || ''), 'Persistent memory retrieval');
    } catch (error) {
      serverLogger.error('context', 'Required memory embedding model is unavailable', error);
      const payload = toAppErrorPayload(error, {
        code: 'EMBEDDING_MODEL_REQUIRED',
        feature: 'Persistent memory',
        messagePrefix: 'Required Nomic memory model is unavailable: ',
        action: 'Select or install an available Nomic embedding model in Settings > Memory.'
      });
      sendEvent('error', { ...payload, error: `${payload.error} Next step: ${payload.action}` });
      res.end();
      return;
    }

    const modelConfig = resolveModelConfig(
      localDb.engineSettings.modelConfigs, modelId, localDb.engineSettings.activeModelId
    );
    let llamaCppBase = sanitizeLoopbackEndpoint(
      localDb.engineSettings.llamaCppBaseUrl, APP_ENV.llamaCppBaseUrl
    );
    while (llamaCppBase.endsWith('/')) llamaCppBase = llamaCppBase.slice(0, -1);
    const targetEndpoint = `${llamaCppBase}/v1/chat/completions`;

    const { messages: prunedMessages, evictedMessages: prePrunedMessages } = pruneChatHistory(
      messages,
      ACTIVE_CONTEXT_MESSAGES + 1,
      Math.max(HARDWARE_DEFAULTS.contextSize * 12, modelConfig.contextSize * 8)
    );

    const lastUserMsg =
      [...prunedMessages].reverse().find((m) => m.role === 'user')?.content || '';

    const toolInvocations: Array<{
      pluginId: string;
      pluginName: string;
      inputSummary: string;
      query?: string;
      outputSummary: string;
      durationMs: number;
    }> = [];

    // The model decides when to call web_search; the server only grounds an explicit "Verify with web" request.
    const groundingRequest = allowWebSearch && forceWebGrounding
      ? prepareChatWebGroundingRequest(lastUserMsg, prunedMessages, new Date(startMs))
      : null;
    if (groundingRequest) {
      sendEvent('status', {
        phase: 'web_grounding',
        message: 'Checking current information against live web sources...'
      });
      try {
        const toolEntry = await executeChatWebGrounding(groundingRequest, runWebGrounding);
        if (toolEntry) {
          toolInvocations.push(toolEntry);
          sendEvent('tool', toolEntry);
        }
      } catch (error) {
        serverLogger.error('tool', 'Web grounding failed', error);
        const payload = toAppErrorPayload(error, {
          code: 'INFERENCE_FAILED', feature: 'Web grounding',
          action: 'Check the requested web sources and network connection, then retry.'
        });
        sendEvent('error', { ...payload, error: `${payload.error} Next step: ${payload.action}` });
        res.end(); return;
      }
    }
    if (abortController.signal.aborted) return;

    // Rule 8: Never duplicate tool outputs in system prompt when role: 'tool' messages are in conversation
    const buildCurrentUnifiedPrompt = (
      includeSystemTools: boolean,
      compactedSummary = '',
      generationTokens = effectiveMaxTokens,
      activeContextBudgetTokens = modelConfig.contextSize
    ) =>
      buildRoundUnifiedSystemPrompt({
        preparedSystemPrompt: typeof preparedSystemPrompt === 'string' ? preparedSystemPrompt : '',
        toolInvocations,
        includeSystemTools,
        compactedSummary,
        generationTokens,
        contextWindowTokens: modelConfig.contextSize,
        activeContextBudgetTokens,
        gen,
        startMs
      });

    let activeStream = false;
    let runtimeModelId = modelId;
    let releaseInference: (() => void) | undefined;
    try {
      sendEvent('status', { phase: 'model_queue', message: 'Waiting for the local model runtime...' });
      releaseInference = await acquireInferenceLock(abortController.signal);
      if (abortController.signal.aborted) return;
      beginActiveInferenceStream();
      activeStream = true;
      const loadOptions = getLlamaCppLoadOptions(modelConfig);
      const loadResult = await loadModel(modelId, effectiveTtlSeconds, loadOptions, llamaCppBase);
      if (abortController.signal.aborted) return;
      if (!loadResult.success) {
        throw new Error(`Failed to load model: ${loadResult.error || 'llama.cpp unavailable'}; offline fallback is disabled.`);
      }
      runtimeModelId = loadResult.modelId;
      const configuredContextTokens = modelConfig.contextSize;
      if (abortController.signal.aborted) return;
      const callableTools: CallableToolSchema[] = [MEMORY_PROBE_TOOL_SCHEMA, ...buildRuntimeToolSchemas(allowWebSearch)];
      const openAiTools = toLlamaCppTools(callableTools);
      const allowedTools = new Set(callableTools.map((tool) => tool.name));

      const { messages: normalizedTurns, sourceIdsByTurn, hasIncomingIds } = normalizeConversationWithSourceIds(prunedMessages, Math.max(1, prunedMessages.length));
      const normalizedConversation: Array<Record<string, unknown>> = normalizedTurns;

      const MAX_TOOL_ROUNDS = APP_ENV.maxToolRounds;
      const executedCallSignatures = new Set<string>();
      let nextMemoryHandle = 1;
      let hasAppendedRoleToolMessages = false;
      let notifiedContextPressure = false;
      let latestPromptTokens: number | undefined, totalCompletionTokens = 0, answerText = '';
      let earlierRoundShowedAnswerText = false;
      let responseTruncated = false;

      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const toolsAllowed = round < MAX_TOOL_ROUNDS && openAiTools.length > 0;
        const activeToolSchemas = toolsAllowed ? openAiTools : [];
        const preparedRound = await prepareFittedChatRound({
          round,
          sessionId,
          runtimeModelId,
          llamaCppBase,
          configuredContextTokens,
          normalizedConversation,
          prePrunedMessages,
          activeToolSchemas,
          hasAppendedRoleToolMessages,
          notifiedContextPressure,
          gen,
          buildPrompt: buildCurrentUnifiedPrompt,
          abortSignal: abortController.signal,
          sendContextPressureNotice: (message) => {
            sendEvent('status', { phase: 'context_pressure', message });
          }
        });
        if (!preparedRound) return;
        const {
          unifiedSystemPrompt,
          fittedContext,
          contextBudget,
          rawContextTokens,
          calibrationScale,
          notifiedContextPressure: updatedNotified
        } = preparedRound;
        notifiedContextPressure = updatedNotified;
        serverLogger.info('context', 'chat.round.budget', {
          sessionId, round, prunedMessages: fittedContext.prunedCount, usedTokens: fittedContext.usedTokens,
          budgetTokens: contextBudget.effectiveTokens, maxGenerationTokens: fittedContext.maxGenerationTokens,
          requestedMaxTokens: effectiveMaxTokens, contextSummaryIncluded: unifiedSystemPrompt.includes('Preserved Context Summary')
        });
        const openAiMessages = [
          { role: 'system', content: unifiedSystemPrompt },
          ...fittedContext.messages
        ];
        const memoryProbeMaxTokens = Math.max(1, Math.floor(memoryProbeLimitForRound({
          fitted: fittedContext, roundMessages: [], answerTokens: effectiveMaxTokens,
          configuredMaxTokens: APP_ENV.memoryProbeMaxTokens, calibrationScale
        }) / GENERATION_DEFAULTS.maxToolCallsPerRound));
        const activeMessageIds = hasIncomingIds ? collectRetainedMessageIds(fittedContext.messages, sourceIdsByTurn)
          : estimateSessionContextUsage(localDb, sessionId, configuredContextTokens).activeMessageIds;
        const toolRound = new StreamingToolRound(
          toolsAllowed ? allowedTools : new Set<string>(),
          executedCallSignatures,
          async (call, args) => {
            if (abortController.signal.aborted) throw new DOMException('Inference was cancelled.', 'AbortError');
            sendEvent('status', { phase: 'tool_execution', message: `Octopus invoked tool "${call.name}"...` });
            const handleStart = nextMemoryHandle;
            if (call.name === MEMORY_PROBE_TOOL_NAME) nextMemoryHandle += MEMORY_PROBE_DEFAULTS.maxTopK;
            return runTool(call.name, args, localDb, undefined, {
              memoryProbeMaxTokens, currentSessionId: sessionId, activeMessageIds, nextMemoryHandle: handleStart
            });
          }
        );

        // Text from an earlier tool round must not run into this round's answer.
        let roundSeparatorPending = earlierRoundShowedAnswerText;
        const roundResult = await (async () => {
          try {
            return await streamOpenAiCompletion({
              endpointUrl: targetEndpoint,
              modelName: loadResult.modelId,
              messages: openAiMessages,
              allowTools: toolsAllowed,
              openAiTools: toolsAllowed ? openAiTools : [],
              temperature: effectiveTemp,
              topP: effectiveTopP,
              maxTokens: fittedContext.maxGenerationTokens,
              repeatPenalty: effectiveRepeatPenalty,
              thinkingEnabled: effectiveThinkingEnabled,
              reasoningEffort: effectiveReasoningEffort,
              thinkingBudget: effectiveThinkingBudget,
              abortSignal: abortController.signal,
              onToolCallReady: toolRound.start,
              onChunk: (text) => {
                refreshActiveTtlTimer(runtimeModelId, effectiveTtlSeconds);
                if (roundSeparatorPending) {
                  roundSeparatorPending = false;
                  sendEvent('chunk', { text: '\n\n' });
                }
                sendEvent('chunk', { text });
              }
            });
          } finally {
            await toolRound.settle();
          }
        })();
        if (roundResult.contentText.trim()) {
          earlierRoundShowedAnswerText = true;
          answerText = appendRoundAnswerText(answerText, roundResult.contentText);
        }
        if (abortController.signal.aborted) return;
        if (roundResult.usage?.promptTokens && roundResult.usage.promptTokens > 0) {
          latestPromptTokens = roundResult.usage.promptTokens;
          recordPromptTokenCalibration(
            runtimeModelId,
            Math.max(1, Math.round(fittedContext.usedTokens / calibrationScale)),
            roundResult.usage.promptTokens
          );
          publishContextPressure({
            ...contextBudget.contextPressure,
            usedPercent: Math.round((roundResult.usage.promptTokens / configuredContextTokens) * 1000) / 10
          });
        }
        if (roundResult.usage?.completionTokens && roundResult.usage.completionTokens > 0) {
          totalCompletionTokens += roundResult.usage.completionTokens;
        }
        if (!roundResult.streamedAny && roundResult.toolCalls.length === 0) {
          throw new Error('Inference returned no response; offline fallback is disabled.');
        }
        const totalStreamedText = roundResult.accumulatedText;
        if (!stripThinkingTags(totalStreamedText).trim() && roundResult.toolCalls.length === 0) {
          throw new Error('Inference returned no answer; offline fallback is disabled.');
        }
        if (roundResult.truncated) {
          responseTruncated = true;
          serverLogger.warn('inference', 'chat.stream.truncated', {
            modelId: runtimeModelId,
            sessionId,
            maxTokens: fittedContext.maxGenerationTokens
          });
          break;
        }

        let requestedCalls = roundResult.toolCalls;
        if (requestedCalls.length === 0 && toolsAllowed) {
          requestedCalls = extractInlineModelToolCalls(roundResult.contentText);
        }
        const completedCalls = await toolRound.finish(requestedCalls);
        if (completedCalls.length === 0) {
          if (requestedCalls.length > 0 && !roundResult.contentText.trim()) {
            throw new Error('Model repeated tool calls without producing an answer.');
          }
          break;
        }

        normalizedConversation.push({
          role: 'assistant',
          content: roundResult.contentText || null,
          tool_calls: completedCalls.map(({ call: tc }) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: tc.arguments || '{}'
            }
          }))
        });

        for (const { call: tc, value: invocation } of completedCalls) {
          if (abortController.signal.aborted) return;
          if (tc.name === MEMORY_PROBE_TOOL_NAME) {
            const probeStats = invocation.memoryProbe;
            if (probeStats) serverLogger.info('context', 'memory.probe.executed', { sessionId, round, durationMs: invocation.durationMs, ...probeStats });
            sendEvent('status', { phase: 'memory_retrieval', memoryProbe: probeStats,
              message: probeStats ? describeMemoryProbeStatus(probeStats) : invocation.outputSummary.split('\n')[0] });
          } else {
            toolInvocations.push(invocation);
            sendEvent('tool', invocation);
          }

          normalizedConversation.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: invocation.outputSummary
          });
          hasAppendedRoleToolMessages = true;
        }
      }

      // A first exchange is named by the same loaded model before it is released for idle unload.
      const title = req.body.generateTitle === true && answerText.trim() ? await generateSessionTitle({ endpointUrl: targetEndpoint,
        modelName: loadResult.modelId, userPrompt: lastUserMsg, assistantReply: answerText, signal: abortController.signal }) : null;
      if (title) sendEvent('title', { title });
      activeStream = false;
      await endActiveInferenceStream(runtimeModelId, effectiveTtlSeconds);
      sendEvent('done', {
        providerId: 'llamacpp',
        modelId,
        latencyMs: Date.now() - startMs,
        fallbackUsed: false,
        ttlSeconds: effectiveTtlSeconds,
        ...(typeof latestPromptTokens === 'number' ? { promptTokens: latestPromptTokens } : {}),
        ...(totalCompletionTokens > 0 ? { completionTokens: totalCompletionTokens } : {}),
        ...(responseTruncated ? { truncated: true, finishReason: 'length' } : {})
      });
      res.end();
      return;
    } catch (err) {
      if (abortController.signal.aborted) return;
      const errorMessage = err instanceof Error ? err.message : String(err);
      serverLogger.error('inference', 'chat.stream.failed', { providerId: 'llamacpp', modelId, endpoint: targetEndpoint, error: errorMessage });
      const payload = toAppErrorPayload(err, {
        code: 'INFERENCE_FAILED',
        feature: 'Chat inference',
        messagePrefix: 'llama.cpp inference failed: ',
        action: 'Check the selected chat model and built-in server, then retry the same request.'
      });
      sendEvent('error', { ...payload, error: `${payload.error} Next step: ${payload.action}` });
      res.end();
    } finally {
      try {
        if (activeStream) await endActiveInferenceStream(runtimeModelId, effectiveTtlSeconds);
      } catch (error) {
        serverLogger.error('inference', 'Failed to unload the model after inference', {
          error: error instanceof Error ? error.message : String(error)
        });
      } finally {
        markActiveContextCompleted(sessionId);
        releaseInference?.();
      }
    }
  };
}
