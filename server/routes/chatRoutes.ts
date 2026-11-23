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
  estimateSessionContextUsage, getContextBudgetForUsage, markActiveContextCompleted, publishContextPressure, recordActiveContext
} from '../llamacpp/runtimeTelemetry';
import { canAffordContextSummary, fitConversationToContext, memoryProbeLimitForRound } from '../llamacpp/contextBudget';
import {
  applyTokenCalibration, calibratePromptTokensWithServer, getPromptTokenCalibration, recordPromptTokenCalibration
} from '../llamacpp/tokenEstimator';
import { ACTIVE_CONTEXT_MESSAGES } from '../../src/utils/contextWindow';
import { compactEvictedContext, composeSystemInstruction, normalizeConversationHistory, stripThinkingTags } from '../../src/utils/promptAndMutations';
import { estimateTokenCount } from '../../src/utils/tokens';
import { ReasoningEffortLevel } from '../../src/utils/workspaceTypes';
import { buildCallableToolSchemas } from '../../src/tools';
import { sanitizeLoopbackEndpoint } from '../../src/utils/endpointSecurity';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { probeWorkspaceMemory } from '../llamacpp/octoMemoryRetrieval';
import { requireEmbeddingModel } from '../llamacpp/embeddingRetrieval';
import { MEMORY_PROBE_TOOL_NAME, MEMORY_PROBE_TOOL_SCHEMA } from '../../src/tools/memoryProbeSystemTool';
import type { CallableToolSchema } from '../../src/tools/types';
import {
  performBuiltInWebGrounding, prepareChatWebGroundingRequest, executeChatWebGrounding, parseToolArgsObject,
  extractInlineModelToolCalls, executeModelToolCallOnServer, describeMemoryProbeStatus
} from './chatToolEnricher';
import { resolveReasoningBudget } from '../../src/utils/reasoningBudget';
import { streamOpenAiCompletion } from './chatStreamingEngine';
import { generateSessionTitle } from '../llamacpp/sessionTitleGenerator';
import { AppError, toAppErrorPayload } from '../../src/utils/appErrors';
import { parseChatPromptRequestForHttp } from './chatPromptRequest';
import { pruneChatHistory } from './chatHistoryPruning';
import type { ContextOffloadManager, ContextOffloadStatus } from '../llamacpp/contextOffloadManager';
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
  contextOffloadManager?: Pick<ContextOffloadManager, 'subscribeStatus'>
) {
  return async (req: Pick<Request, 'body'>, res: ChatStreamResponse): Promise<void> => {
    const startMs = Date.now();
    const localDb = getLocalDb();
    const parsedRequest = parseChatPromptRequestForHttp(req.body, res);
    if (!parsedRequest) return;
    const { sessionId, modelId, messages, enabledPluginIds } = parsedRequest;
    const {
      preparedSystemPrompt = '',
      temperature, topP, maxTokens, repeatPenalty,
      thinkingBudget, thinkingEnabled, reasoningEffort, ttlSeconds, forceWebGrounding = false, webSearchEnabled
    } = req.body;

    const savedWebSearch = localDb.sessions.find((s) => s.id === sessionId)?.webSearchEnabled;
    const allowWebSearch = typeof webSearchEnabled === 'boolean' ? webSearchEnabled : savedWebSearch === true;
    const modelsDir = APP_ENV.modelsDir;
    const discoveredGgufs = scanLocalFilesystemModels().ggufFiles;
    const effectiveTemp =
      typeof temperature === 'number' && Number.isFinite(temperature)
        ? Math.max(GENERATION_DEFAULTS.minTemperature, Math.min(GENERATION_DEFAULTS.maxTemperature, temperature))
        : localDb.engineSettings.defaultTemperature;
    const effectiveTopP =
      typeof topP === 'number' && Number.isFinite(topP)
        ? Math.max(GENERATION_DEFAULTS.minTopP, Math.min(GENERATION_DEFAULTS.maxTopP, topP))
        : localDb.engineSettings.topP;
    const effectiveMaxTokens =
      typeof maxTokens === 'number' && Number.isFinite(maxTokens)
        ? Math.max(GENERATION_DEFAULTS.minMaxTokens, Math.min(GENERATION_DEFAULTS.maxMaxTokens, Math.round(maxTokens)))
        : localDb.engineSettings.maxTokens;
    const effectiveRepeatPenalty =
      typeof repeatPenalty === 'number' && Number.isFinite(repeatPenalty)
        ? Math.max(GENERATION_DEFAULTS.minRepeatPenalty, Math.min(GENERATION_DEFAULTS.maxRepeatPenalty, repeatPenalty))
        : localDb.engineSettings.repeatPenalty;
    const effectiveThinkingBudget =
      typeof thinkingBudget === 'number' && Number.isFinite(thinkingBudget)
        ? Math.max(GENERATION_DEFAULTS.minThinkingBudget, Math.min(GENERATION_DEFAULTS.maxThinkingBudget, Math.round(thinkingBudget)))
        : localDb.engineSettings.thinkingBudget ?? GENERATION_DEFAULTS.thinkingBudget;

    const effectiveThinkingEnabled =
      typeof thinkingEnabled === 'boolean'
        ? thinkingEnabled
        : Boolean(localDb.engineSettings.thinkingEnabled);
    const rawEffort = String(
      reasoningEffort || localDb.engineSettings.reasoningEffort || GENERATION_DEFAULTS.reasoningEffort
    ).toLowerCase();
    const effectiveReasoningEffort: ReasoningEffortLevel =
      rawEffort === 'low' || rawEffort === 'high' ? rawEffort : GENERATION_DEFAULTS.reasoningEffort;

    const ttl = Number(ttlSeconds ?? localDb.engineSettings.modelTtlSeconds ?? APP_ENV.modelTtlSeconds);
    const effectiveTtlSeconds = Number.isFinite(ttl)
      ? Math.max(0, Math.min(GENERATION_DEFAULTS.maxModelTtlSeconds, Math.round(ttl)))
      : APP_ENV.modelTtlSeconds;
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
    const buildCurrentUnifiedPrompt = (includeSystemTools: boolean, compactedSummary = '', generationTokens = effectiveMaxTokens) =>
      composeSystemInstruction({
        preparedSystemPrompt: typeof preparedSystemPrompt === 'string' ? preparedSystemPrompt : '',
        memories: [],
        toolResults: includeSystemTools ? toolInvocations : [],
        compactedContextSummary: compactedSummary,
        thinkingEnabled: effectiveThinkingEnabled,
        reasoningEffort: effectiveReasoningEffort,
        currentTime: new Date(startMs),
        webSearchEnabled: allowWebSearch,
        responseBudget: { maxGenerationTokens: generationTokens, reasoningBudgetTokens: resolveReasoningBudget({
          thinkingEnabled: effectiveThinkingEnabled, reasoningEffort: effectiveReasoningEffort,
          thinkingBudget: effectiveThinkingBudget, maxTokens: generationTokens }) }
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
      const rawOptIds = [...new Set(enabledPluginIds.filter((id) =>
        allowWebSearch || (id !== 'web_search' && id !== 'live_search')
      ))];
      const optionalToolSchemas = buildCallableToolSchemas(
        allowWebSearch ? ['web_search', ...rawOptIds] : rawOptIds
      );
      const callableTools: CallableToolSchema[] = [MEMORY_PROBE_TOOL_SCHEMA, ...optionalToolSchemas];
      const openAiTools = toLlamaCppTools(callableTools);
      const allowedTools = new Set(callableTools.map((tool) => tool.name));

      const normalizedConversation: Array<Record<string, unknown>> =
        normalizeConversationHistory(prunedMessages, Math.max(1, prunedMessages.length)).map((m) => ({
          role: m.role,
          content: m.content
        }));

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
        let unifiedSystemPrompt = buildCurrentUnifiedPrompt(!hasAppendedRoleToolMessages);
        const activeToolSchemas = toolsAllowed ? openAiTools : [];
        if (round === 0 && getPromptTokenCalibration(runtimeModelId).samples === 0) {
          const sampleText = [
            unifiedSystemPrompt,
            ...normalizedConversation.map((m) =>
              typeof m.content === 'string' ? m.content : JSON.stringify(m)
            )
          ]
            .filter(Boolean)
            .join('\n');
          await calibratePromptTokensWithServer({
            baseUrl: llamaCppBase,
            modelId: runtimeModelId,
            sampleText,
            abortSignal: abortController.signal
          });
          if (abortController.signal.aborted) return;
        }
        const calibrationScale = getPromptTokenCalibration(runtimeModelId).ratio;
        const rawEstimatedTokens =
          estimateTokenCount(unifiedSystemPrompt) +
          estimateTokenCount(JSON.stringify(activeToolSchemas)) +
          normalizedConversation.reduce((sum, message) => sum + estimateTokenCount(JSON.stringify(message)), 0);
        const rawContextTokens = applyTokenCalibration(rawEstimatedTokens, runtimeModelId);
        const contextBudget = getContextBudgetForUsage(
          configuredContextTokens,
          rawContextTokens,
          undefined,
          undefined,
          sessionId
        );
        publishContextPressure(contextBudget.contextPressure);
        if (contextBudget.pressureAdjusted && !notifiedContextPressure) {
          notifiedContextPressure = true;
          sendEvent('status', {
            phase: 'context_pressure',
            message: `Context length reached ${contextBudget.contextPressure.usedPercent}% of ${configuredContextTokens} max tokens (>= ${contextBudget.contextPressure.thresholdPercent}%); active prompt budget compacted to ${contextBudget.effectiveTokens} tokens.`
          });
        }
        let fittedContext = fitConversationToContext(
          normalizedConversation,
          unifiedSystemPrompt,
          activeToolSchemas,
          effectiveMaxTokens,
          contextBudget.effectiveTokens,
          calibrationScale
        );
        let compactedSummaryUsed = '';
        if (
          !unifiedSystemPrompt.includes('Preserved Context Summary') &&
          (prePrunedMessages.length > 0 || fittedContext.evictedMessages.length > 0)
        ) {
          const evictedTextTurns = [
            ...prePrunedMessages,
            ...fittedContext.evictedMessages
              .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
              .map((m) => ({ role: String(m.role), content: String(m.content) }))
          ];
          const summaryCandidate = compactEvictedContext(evictedTextTurns, 600);
          const summaryCost = applyTokenCalibration(estimateTokenCount(summaryCandidate), runtimeModelId);
          if (canAffordContextSummary({ fitted: fittedContext, summaryTokens: summaryCandidate ? summaryCost : 0, answerTokens: effectiveMaxTokens })) {
            const withSummaryPrompt = buildCurrentUnifiedPrompt(!hasAppendedRoleToolMessages, summaryCandidate);
            const refitted = fitConversationToContext(
              normalizedConversation,
              withSummaryPrompt,
              activeToolSchemas,
              effectiveMaxTokens,
              contextBudget.effectiveTokens,
              calibrationScale
            );
            unifiedSystemPrompt = withSummaryPrompt;
            fittedContext = refitted;
            compactedSummaryUsed = summaryCandidate;
          }
        }
        if (fittedContext.maxGenerationTokens !== effectiveMaxTokens) {
          // Context pressure shrank the reply budget, so the model is told the limit that is actually sent.
          unifiedSystemPrompt = buildCurrentUnifiedPrompt(!hasAppendedRoleToolMessages, compactedSummaryUsed, fittedContext.maxGenerationTokens);
          fittedContext = fitConversationToContext(normalizedConversation, unifiedSystemPrompt, activeToolSchemas,
            fittedContext.maxGenerationTokens, contextBudget.effectiveTokens, calibrationScale);
        }
        recordActiveContext({
          sessionId,
          modelId: runtimeModelId,
          usedTokens: fittedContext.usedTokens,
          rawUsedTokens: rawContextTokens,
          maxContextTokens: configuredContextTokens,
          usedPercent: contextBudget.contextPressure.usedPercent,
          budgetTokens: contextBudget.effectiveTokens,
          pressureAdjusted: contextBudget.pressureAdjusted
        });
        serverLogger.info('context', 'chat.round.budget', {
          sessionId, round, prunedMessages: fittedContext.prunedCount, usedTokens: fittedContext.usedTokens,
          budgetTokens: contextBudget.effectiveTokens, maxGenerationTokens: fittedContext.maxGenerationTokens,
          requestedMaxTokens: effectiveMaxTokens, contextSummaryIncluded: unifiedSystemPrompt.includes('Preserved Context Summary')
        });
        const openAiMessages = [
          { role: 'system', content: unifiedSystemPrompt },
          ...fittedContext.messages
        ];

        // Text from an earlier tool round must not run into this round's answer.
        let roundSeparatorPending = earlierRoundShowedAnswerText;
        const roundResult = await streamOpenAiCompletion({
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
          onChunk: (text) => {
            refreshActiveTtlTimer(runtimeModelId, effectiveTtlSeconds);
            if (roundSeparatorPending) {
              roundSeparatorPending = false;
              sendEvent('chunk', { text: '\n\n' });
            }
            sendEvent('chunk', { text });
          }
        });
        if (roundResult.contentText.trim()) { earlierRoundShowedAnswerText = true; answerText += roundResult.contentText; }
        if (abortController.signal.aborted) return;
        if (roundResult.usage?.promptTokens && roundResult.usage.promptTokens > 0) {
          latestPromptTokens = roundResult.usage.promptTokens;
          recordPromptTokenCalibration(
            runtimeModelId,
            Math.max(1, Math.round(fittedContext.usedTokens / calibrationScale)),
            roundResult.usage.promptTokens
          );
          recordActiveContext({
            sessionId,
            modelId: runtimeModelId,
            usedTokens: roundResult.usage.promptTokens,
            rawUsedTokens: Math.max(rawContextTokens, roundResult.usage.promptTokens),
            maxContextTokens: configuredContextTokens,
            usedPercent: Math.round((roundResult.usage.promptTokens / configuredContextTokens) * 1000) / 10,
            budgetTokens: contextBudget.effectiveTokens,
            pressureAdjusted: contextBudget.pressureAdjusted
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
        const novelToolCalls = requestedCalls.filter((tc) => {
          const sig = `${tc.name}::${tc.arguments || '{}'}`;
          if (executedCallSignatures.has(sig)) return false;
          executedCallSignatures.add(sig);
          return true;
        });

        if (novelToolCalls.length === 0) {
          break;
        }

        const roundMessagesStart = normalizedConversation.length;
        normalizedConversation.push({
          role: 'assistant',
          content: roundResult.contentText || null,
          tool_calls: novelToolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: tc.arguments || '{}'
            }
          }))
        });

        for (const tc of novelToolCalls) {
          if (!allowedTools.has(tc.name)) {
            throw new Error(`Model requested an unauthorized tool: ${tc.name}`);
          }
          const parsedArgs = parseToolArgsObject(tc.arguments);
          sendEvent('status', {
            phase: 'tool_execution',
            message: `Octopus invoked tool "${tc.name}"...`
          });

          const memoryProbeMaxTokens = memoryProbeLimitForRound({
            fitted: fittedContext, roundMessages: normalizedConversation.slice(roundMessagesStart),
            answerTokens: effectiveMaxTokens, configuredMaxTokens: APP_ENV.memoryProbeMaxTokens, calibrationScale
          });
          const activeMessageIds = estimateSessionContextUsage(localDb, sessionId, configuredContextTokens).activeMessageIds;
          const invocation = await executeModelToolCallOnServer(tc.name, parsedArgs, localDb, undefined, { memoryProbeMaxTokens, currentSessionId: sessionId, activeMessageIds, nextMemoryHandle });
          nextMemoryHandle += invocation.memoryProbe?.references.length ?? 0;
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
