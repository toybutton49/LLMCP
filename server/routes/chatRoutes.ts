import type { Express, Request } from 'express';
import { APP_ENV } from '../config/env';
import { serverLogger } from '../config/logger';
import { saveLocalDb, type LocalDatabaseSchema } from '../db/localDatabase';
import { getLlamaCppLoadOptions, resolveModelConfig } from '../db/modelConfigs';
import { acquireInferenceLock } from '../llamacpp/inferenceLock';
import { scanLocalFilesystemModels } from '../../server-db';
import { ggufScanCopyLabel } from '../db/ggufScanRoots';
import { beginActiveInferenceStream, endActiveInferenceStream, executeLlamaCppLoadWithTtl, refreshActiveTtlTimer } from '../llamacpp/llamaCppTtl';
import { getManagedLlamaRouterBaseUrl, resolveLlamaRuntimeBaseUrl } from '../llamacpp/llamaRouter';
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
import { collectRetainedMessageIds, normalizeConversationWithSourceIds, pruneChatHistory } from './chatHistoryPruning';
import {
  createChatRoundPromptBuilder,
  buildToolRoundPromptMessages,
  normalizeChatGenerationParams,
  prepareFittedChatRound,
  shouldRetryExplicitCalculatorRequest
} from './chatRequestHelpers';
import type { ContextOffloadManager, ContextOffloadStatus } from '../llamacpp/contextOffloadManager';
import { StreamingToolRound } from './streamingToolRound';
import { persistInterruptedChatReply } from './chatInterruptedReply';
import { resolveChatTurnBudget } from './chatTurnBudget';
import { prepareAutomaticMemoryRecall } from '../llamacpp/automaticMemoryRecall';
import type { ChatStreamResponse, ChatToolInvocation } from './chatStreamTypes';
import { assertVisionReady, hydrateVisionMessages } from './chatVisionPayload';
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
  runTool: typeof executeModelToolCallOnServer = executeModelToolCallOnServer,
  persistDb: typeof saveLocalDb = saveLocalDb
) {
  return async (req: Pick<Request, 'body'>, res: ChatStreamResponse): Promise<void> => {
    const startMs = Date.now();
    const localDb = getLocalDb();
    const parsedRequest = parseChatPromptRequestForHttp(req.body, res);
    if (!parsedRequest) return;
    const { sessionId, modelId, messages, enabledPluginIds } = parsedRequest;
    const { forceWebGrounding = false } = req.body;
    const scanLocations = ggufScanCopyLabel();
    const discoveredGgufs = scanLocalFilesystemModels().ggufFiles;
    const gen = normalizeChatGenerationParams(req.body as Record<string, unknown>, localDb, sessionId);
    const {
      allowWebSearch, temperature: effectiveTemp, topP: effectiveTopP, maxTokens: effectiveMaxTokens,
      repeatPenalty: effectiveRepeatPenalty,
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
      if (!res.writableEnded) {
        persistInterruptedReply();
        abortController.abort();
      }
    });
    if (!modelId || discoveredGgufs.length === 0) {
      const error = !modelId
        ? 'No chat model is selected. Select a GGUF chat model in Settings > Model.'
        : `No GGUF chat model files were found in ${scanLocations}.`;
      serverLogger.error('inference', 'chat.stream.model_unavailable', new Error(error));
      const payload = toAppErrorPayload(new AppError(
        'CHAT_MODEL_UNAVAILABLE',
        'Chat',
        error,
        `Scan ${scanLocations} and select an available chat model in Settings > Model.`
      ), {
        code: 'CHAT_MODEL_UNAVAILABLE',
        feature: 'Chat',
        action: `Scan ${scanLocations} and select an available chat model in Settings > Model.`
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
    let llamaCppBase = resolveLlamaRuntimeBaseUrl(sanitizeLoopbackEndpoint(
      localDb.engineSettings.llamaCppBaseUrl, APP_ENV.llamaCppBaseUrl
    ));
    while (llamaCppBase.endsWith('/')) llamaCppBase = llamaCppBase.slice(0, -1);
    let targetEndpoint = `${llamaCppBase}/v1/chat/completions`;

    const { messages: prunedMessages, evictedMessages: prePrunedMessages } = pruneChatHistory(
      messages,
      ACTIVE_CONTEXT_MESSAGES + 1,
      Math.max(HARDWARE_DEFAULTS.contextSize * 12, modelConfig.contextSize * 8)
    );
    const { messages: normalizedTurns, sourceIdsByTurn, hasIncomingIds } =
      normalizeConversationWithSourceIds(prunedMessages, Math.max(1, prunedMessages.length));

    const lastUserMsg =
      [...prunedMessages].reverse().find((m) => m.role === 'user')?.content || '';
    let recoveryText = '';
    let responseCompleted = false;
    const recoveryMessageId = `assistant_recovery_${sessionId}_${startMs}`;
    const persistInterruptedReply = () => {
      if (responseCompleted || !recoveryText.trim() || res.writableEnded) return;
      persistInterruptedChatReply({
        getLocalDb,
        persistDb,
        sessionId,
        modelId,
        startMs,
        recoveryMessageId,
        recoveryText,
        messages
      });
    };

    const toolInvocations: ChatToolInvocation[] = [];
    const activeCurrentMessageIds = new Set(
      estimateSessionContextUsage(localDb, sessionId, modelConfig.contextSize).activeMessageIds
    );
    const automaticRecall = await prepareAutomaticMemoryRecall({
      localDb, currentSessionId: sessionId, prompt: lastUserMsg,
      activeCurrentMessageIds, runTool, sendEvent
    });
    if (!automaticRecall.success) { res.end(); return; }
    const automaticMemoryContext = automaticRecall.context;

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

    const buildCurrentUnifiedPrompt = createChatRoundPromptBuilder({
      sessionId, modelId, userPrompt: lastUserMsg, memories: localDb.memories,
      offeredTools: [MEMORY_PROBE_TOOL_SCHEMA.name, ...buildRuntimeToolSchemas(allowWebSearch).map((tool) => tool.name)],
      automaticMemoryContext, toolInvocations, gen, startMs,
      contextWindowTokens: modelConfig.contextSize, maxTokens: effectiveMaxTokens
    });

    let activeStream = false;
    let runtimeModelId = modelId;
    let releaseInference: (() => void) | undefined;
    try {
      sendEvent('status', { phase: 'model_queue', message: 'Checking the local model runtime...' });
      releaseInference = await acquireInferenceLock(abortController.signal);
      if (abortController.signal.aborted) return;
      sendEvent('status', { phase: 'model_load', message: `Starting ${modelId}...` });
      beginActiveInferenceStream();
      activeStream = true;
      const loadOptions = getLlamaCppLoadOptions(modelConfig);
      const loadResult = await loadModel(modelId, effectiveTtlSeconds, loadOptions, llamaCppBase);
      if (abortController.signal.aborted) return;
      if (!loadResult.success) {
        throw new Error(`Failed to load model: ${loadResult.error || 'llama.cpp unavailable'}; offline fallback is disabled.`);
      }
      runtimeModelId = loadResult.modelId;
      const managedBase = getManagedLlamaRouterBaseUrl();
      if (managedBase) { llamaCppBase = managedBase; targetEndpoint = `${llamaCppBase}/v1/chat/completions`; }
      sendEvent('status', { phase: 'context_preparation', message: 'Preparing the prompt and active context...' });
      const configuredContextTokens = modelConfig.contextSize;
      if (abortController.signal.aborted) return;
      const callableTools: CallableToolSchema[] = [MEMORY_PROBE_TOOL_SCHEMA, ...buildRuntimeToolSchemas(allowWebSearch)];
      const openAiTools = toLlamaCppTools(callableTools);
      const allowedTools = new Set(callableTools.map((tool) => tool.name));
      const normalizedConversation: Array<Record<string, unknown>> = normalizedTurns;
      const MAX_TOOL_ROUNDS = APP_ENV.maxToolRounds;
      const executedCallSignatures = new Set<string>();
      let nextMemoryHandle = automaticMemoryContext ? MEMORY_PROBE_DEFAULTS.maxTopK + 1 : 1;
      let hasAppendedRoleToolMessages = false;
      let notifiedContextPressure = false;
      let latestPromptTokens: number | undefined;
      let totalCompletionTokens = 0;
      let totalReasoningTokens = 0;
      let answerText = '';
      let earlierRoundShowedText = false;
      let responseTruncated = false;
      let reasoningTruncated = false;
      let calculatorUsed = false;
      let calculatorRetryIssued = false;
      // One extra round is allowed when the model returns nothing; after tool results it must answer without tools.
      let emptyRoundRetried = false, answerOnlyRetry = false;
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const budget = resolveChatTurnBudget(
          gen,
          totalCompletionTokens,
          totalReasoningTokens,
          !answerOnlyRetry && round < MAX_TOOL_ROUNDS && openAiTools.length > 0
        );
        if (!budget) {
          responseTruncated = true;
          serverLogger.warn('inference', 'chat.stream.turn_budget_exhausted', {
            sessionId,
            modelId: runtimeModelId,
            requestedMaxTokens: effectiveMaxTokens,
            totalCompletionTokens
          });
          break;
        }
        const { roundGen, toolsAllowed, remainingGenerationTokens, remainingReasoningTokens, roundGenerationTokens } = budget;
        const effectiveRoundGen = emptyRoundRetried
          ? { ...roundGen, thinkingEnabled: false, thinkingBudget: 0 }
          : roundGen;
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
          gen: effectiveRoundGen,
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
          calibrationScale,
          notifiedContextPressure: updatedNotified
        } = preparedRound;
        notifiedContextPressure = updatedNotified;
        serverLogger.info('context', 'chat.round.budget', {
          sessionId, round, prunedMessages: fittedContext.prunedCount, usedTokens: fittedContext.usedTokens,
          budgetTokens: contextBudget.effectiveTokens, maxGenerationTokens: fittedContext.maxGenerationTokens,
          requestedMaxTokens: effectiveMaxTokens,
          remainingGenerationTokens,
          roundGenerationTokens,
          remainingReasoningTokens,
          contextSummaryIncluded: unifiedSystemPrompt.includes('Preserved Context Summary')
        });
        assertVisionReady(runtimeModelId, fittedContext.messages);
        const openAiMessages = [
          { role: 'system', content: unifiedSystemPrompt },
          ...hydrateVisionMessages(fittedContext.messages)
        ];
        const memoryProbeMaxTokens = Math.max(1, Math.floor(memoryProbeLimitForRound({
          fitted: fittedContext, roundMessages: [], answerTokens: effectiveRoundGen.maxTokens,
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

        // Text from an earlier tool round is provisional: the round after the tool results restates the
        // full answer, so the client is told to drop the earlier text instead of keeping both copies.
        let answerResetPending = earlierRoundShowedText;
        const roundResult = await (async () => {
          try {
            sendEvent('status', {
              phase: 'model_response',
              message: round > 0 ? 'Waiting for the model to answer with tool results...' : 'Waiting for the first model token...'
            });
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
              thinkingEnabled: effectiveRoundGen.thinkingEnabled,
              reasoningEffort: effectiveRoundGen.reasoningEffort,
              thinkingBudget: effectiveRoundGen.thinkingBudget,
              abortSignal: abortController.signal,
              onToolCallReady: toolRound.start,
              onChunk: (text) => {
                refreshActiveTtlTimer(runtimeModelId, effectiveTtlSeconds);
                if (answerResetPending) {
                  answerResetPending = false;
                  recoveryText = '';
                  sendEvent('answer_reset', { reason: 'tool_round' });
                }
                recoveryText += text;
                sendEvent('chunk', { text });
              }
            });
          } finally {
            await toolRound.settle();
          }
        })();
        if (roundResult.contentText.trim() || roundResult.accumulatedText.trim()) {
          earlierRoundShowedText = true;
        }
        if (roundResult.contentText.trim()) {
          answerText = roundResult.contentText;
        }
        if (abortController.signal.aborted) return;
        if (roundResult.reasoningTruncated) {
          reasoningTruncated = true;
          serverLogger.warn('inference', 'chat.reasoning_budget_trimmed', {
            modelId: runtimeModelId,
            sessionId,
            round,
            reasoningBudget: effectiveRoundGen.thinkingBudget,
            retainedReasoningTokens: roundResult.estimatedReasoningTokens
          });
          sendEvent('status', {
            phase: 'reasoning_limit',
            message: `Reasoning trace reached its ${effectiveRoundGen.thinkingBudget}-token turn budget; continuing with the remaining response budget.`
          });
        }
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
        totalCompletionTokens += roundResult.usage?.completionTokens && roundResult.usage.completionTokens > 0
          ? roundResult.usage.completionTokens
          : roundResult.estimatedCompletionTokens;
        totalReasoningTokens += roundResult.estimatedReasoningTokens;
        const totalStreamedText = roundResult.accumulatedText, roundHasStructuredText = stripThinkingTags(totalStreamedText).trim().length > 0, visibleRoundText = stripThinkingTags(roundResult.contentText).trim(), placeholderAnswer = visibleRoundText.toLowerCase() === 'model response';
        const emptyRound = roundResult.toolCalls.length === 0 && (!roundResult.streamedAny || !roundHasStructuredText || !visibleRoundText || placeholderAnswer);
        if (emptyRound && !emptyRoundRetried && !roundResult.truncated) {
          emptyRoundRetried = true; answerOnlyRetry = hasAppendedRoleToolMessages;
          if (placeholderAnswer) normalizedConversation.push({ role: 'user', content: 'Correction: do not answer with the placeholder "Model Response". Produce the substantive answer to the user request using the retrieved evidence.' });
          serverLogger.warn('inference', 'chat.round.empty_retry', { modelId: runtimeModelId, sessionId, round, answerOnly: answerOnlyRetry });
          sendEvent('status', { phase: 'retry', message: 'The model returned an empty reply; asking it to answer again...' });
          round--;
          continue;
        }
        if (!roundResult.streamedAny && roundResult.toolCalls.length === 0) {
          throw new Error('Inference returned no answer; offline fallback is disabled.');
        }
        if ((!visibleRoundText || (placeholderAnswer && emptyRoundRetried)) && roundResult.toolCalls.length === 0) {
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
        if (completedCalls.some(({ call }) => call.name === 'precision_calculator')) {
          calculatorUsed = true;
        }
        if (completedCalls.length === 0) {
          if (
            shouldRetryExplicitCalculatorRequest(
              lastUserMsg,
              calculatorUsed,
              calculatorRetryIssued,
              round,
              MAX_TOOL_ROUNDS
            )
          ) {
            calculatorRetryIssued = true;
            normalizedConversation.push({
              role: 'user',
              content:
                'Tool-use correction: the user explicitly required precision_calculator. Call it with the exact requested expression before producing the final answer.'
            });
            earlierRoundShowedText = true;
            serverLogger.warn('tool', 'chat.calculator_required_retry', {
              sessionId,
              round,
              prompt: lastUserMsg.slice(0, 160)
            });
            continue;
          }
          if (requestedCalls.length > 0 && !roundResult.contentText.trim()) {
            throw new Error('Model repeated tool calls without producing an answer.');
          }
          break;
        }

        normalizedConversation.push(
          ...buildToolRoundPromptMessages(roundResult.contentText, completedCalls)
        );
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

          hasAppendedRoleToolMessages = true;
        }
      }

      // A first exchange is named by the same loaded model before it is released for idle unload.
      const title = req.body.generateTitle === true && answerText.trim() ? await generateSessionTitle({ endpointUrl: targetEndpoint,
        modelName: loadResult.modelId, userPrompt: lastUserMsg, assistantReply: answerText, signal: abortController.signal }) : null;
      if (title) sendEvent('title', { title });
      activeStream = false;
      await endActiveInferenceStream(runtimeModelId, effectiveTtlSeconds);
      responseCompleted = true;
      sendEvent('done', {
        providerId: 'llamacpp',
        modelId,
        latencyMs: Date.now() - startMs,
        fallbackUsed: false,
        ttlSeconds: effectiveTtlSeconds,
        ...(typeof latestPromptTokens === 'number' ? { promptTokens: latestPromptTokens } : {}),
        ...(totalCompletionTokens > 0 ? { completionTokens: totalCompletionTokens } : {}),
        ...(reasoningTruncated ? { reasoningTruncated: true } : {}),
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
