import { useCallback, useRef } from 'react';
import { CHAT_NOTICES, GENERATION_DEFAULTS, VISION_DEFAULTS } from '../data/runtimeDefaults';
import { ToolInvocationResult } from '../utils/workspaceTypes';
import { estimateTokenCount } from '../utils/tokens';
import { orchestrator, type OrchestrateTurnResult } from '../orchestrators';
import {
  buildChatContextPayload,
  buildChatStreamRequestBody,
  buildModelLifecyclePreview,
  buildOrchestrateTurnOptions,
  normalizeModelTtlSeconds,
  type UseChatControllerParams
} from './modelLoadCommand';
import { prepareRuntimeContextBudget } from './chatRetrieval';
import { useChatSessionActions } from './chatSessionActions';
import { useChatStreamingState } from './useChatStreamingState';
import { parseChatStreamEvent, readMemoryProbeRecord, recordMemoryProbeStage, recordToolDispatchStages, recordTokenStreamingStage } from './chatStreamEvents';
import type { MemoryProbeRecord } from '../data/seedData';
import { formatAppError } from '../utils/appErrors';
import { cleanToolEchoedAnswer } from './chatAnswerCleanup';
import { resolveChatSessionModelId, resolveChatSessionTemperature } from './chatSessionParams';
import { selectSendHistory, type ChatSendTurnOptions } from './chatTurnSend';
import { createStreamingDisplayScheduler } from './chatStreamingDisplay';
import { GENERATION_ENDED_EARLY_NOTE, GENERATION_STOPPED_NOTE } from '../utils/chatInterrupted';
import { historyWithoutMessage, mergeContinueReply } from './chatContinueGeneration';
import { readChatStreamFailure } from './chatStreamHttp';
export { buildModelLifecyclePreview, normalizeModelTtlSeconds } from './modelLoadCommand';
export { continueInterruptedTurn, CONTINUE_GENERATION_PROMPT } from './chatContinueGeneration';
export { resolveChatSessionModelId, resolveChatSessionTemperature } from './chatSessionParams';

export function useChatController({
  activeSession, activeMessages, setMessagesBySession, setSessions,
  setActiveSessionId, setStatusNotice, activeModelId, defaultTemperature, topP, maxTokens = GENERATION_DEFAULTS.maxTokens, repeatPenalty,
  thinkingEnabled, reasoningEffort, thinkingBudget,
  modelTtlSeconds = GENERATION_DEFAULTS.modelTtlSeconds,
  memories
}: UseChatControllerParams) {
  const {
    isStreaming, setIsStreaming, streamingSessionId, setStreamingSessionId,
    streamingText, setStreamingText, streamingStatus, setStreamingStatus,
    liveToolResults, setLiveToolResults, liveMemoryProbes, setLiveMemoryProbes, liveMemoryCandidate, setLiveMemoryCandidate,
    liveMemoryHits, setLiveMemoryHits, liveMemoryProbeSummary, setLiveMemoryProbeSummary,
    liveMemorySessionId, setLiveMemorySessionId,
    streamAbortRef, streamCancelledByClearRef, handleStopStreaming, dismissMemoryCandidate
  } = useChatStreamingState();
  const turnOwnerSessionIdRef = useRef<string | null>(null);
  // Ownership is claimed synchronously in handleSendMessage, before any await, so the one-stream guard holds during preparation.
  const runSendTurn = useCallback(
    async (
      abortController: AbortController,
      promptText: string,
      truncateBeforeMsgId?: string,
      options?: ChatSendTurnOptions
    ) => {
      const turnImages = options?.images || [];
      const trimmedPrompt = promptText.trim() || (turnImages.length > 0 ? VISION_DEFAULTS.defaultImagePrompt : '');
      const targetSessionId = activeSession.id;
      setStatusNotice(null);
      setLiveMemoryHits([]);
      setLiveMemoryProbeSummary(null);
      setLiveMemorySessionId(targetSessionId);
      const effectivePluginIds: string[] = activeSession.webSearchEnabled === true ? ['web_search'] : [];
      const baseHistory = selectSendHistory(activeMessages, truncateBeforeMsgId, options?.historyOverride);

      const sessionModelId = resolveChatSessionModelId(activeSession.modelId, activeModelId);
      const effectiveTemp = resolveChatSessionTemperature(activeSession.temperature, defaultTemperature);
      const effectiveTtl = normalizeModelTtlSeconds(modelTtlSeconds);
      const lifecyclePreview = buildModelLifecyclePreview(sessionModelId, effectiveTtl);
      let turnPrep: OrchestrateTurnResult;
      let runtimeContext: Awaited<ReturnType<typeof prepareRuntimeContextBudget>>;
      try {
        runtimeContext = await prepareRuntimeContextBudget(
          sessionModelId,
          activeSession.id,
          abortController.signal,
          true
        );
      } catch (error) {
        if (streamAbortRef.current === abortController) streamAbortRef.current = null;
        if (abortController.signal.aborted) return;
        setStatusNotice(formatAppError(error), 'error');
        return;
      }
      if (runtimeContext.notice) setStatusNotice(runtimeContext.notice, runtimeContext.noticeKind || 'warning');
      try {
        turnPrep = await orchestrator.orchestrateTurn(buildOrchestrateTurnOptions({
          rawPrompt: trimmedPrompt,
          session: activeSession,
          enabledPluginIds: effectivePluginIds,
          messages: baseHistory,
          memories,
          maxContextTokens: runtimeContext.effectiveContextTokens,
          temperature: effectiveTemp, topP, maxTokens, repeatPenalty,
          activeModelId: sessionModelId
        }));
      } catch (prepErr) {
        if (streamAbortRef.current === abortController) streamAbortRef.current = null;
        setStatusNotice(formatAppError(prepErr), 'error');
        return;
      }
      if (abortController.signal.aborted || streamAbortRef.current !== abortController) {
        if (streamAbortRef.current === abortController) streamAbortRef.current = null;
        return;
      }
      const effectivePrompt = turnPrep.resolvedPrompt || trimmedPrompt;
      const continueAssistantId = options?.continueAssistantId;
      const continuePrefix = options?.continuePrefix || '';
      const continuing = Boolean(continueAssistantId);
      const userMessage = orchestrator.chatOrchestrator.createMessage({
        sessionId: targetSessionId, role: 'user', content: trimmedPrompt, modelId: sessionModelId,
        images: turnImages
      });
      const recordTraceTimeline = (
        type: string,
        event: { phase?: string; message?: string; details?: Record<string, unknown> } = {}
      ) => {
        const timeline = turnPrep.trace.timeline || (turnPrep.trace.timeline = []);
        timeline.push({ at: new Date().toISOString(), type, ...event });
        if (timeline.length > 256) timeline.splice(0, timeline.length - 256);
      };
      recordTraceTimeline('request_prepared', {
        phase: 'client_orchestration',
        message: 'Prompt, memory context, tools, and token budget were prepared.',
        details: {
          modelId: sessionModelId,
          webSearchEnabled: activeSession.webSearchEnabled === true,
          messageCount: baseHistory.length,
          resolvedPromptTokens: turnPrep.trace.tokenBreakdown.promptTokens
        }
      });
      const updatedHistory = continuing && continueAssistantId
        ? historyWithoutMessage(baseHistory, continueAssistantId)
        : [...baseHistory, userMessage];
      setMessagesBySession((prev) => ({ ...prev, [targetSessionId]: updatedHistory }));
      options?.onPrepared?.();

      const nextTitle = continuing
        ? activeSession.title
        : orchestrator.chatOrchestrator.deriveSessionTitle(activeSession.title, baseHistory.length, trimmedPrompt);
      const shouldGenerateTitle =
        !continuing &&
        baseHistory.length === 0 &&
        orchestrator.chatOrchestrator.isAutomaticSessionTitle(activeSession.title);
      let resolvedTitle = nextTitle;
      setSessions((prev) =>
        orchestrator.chatOrchestrator.updateSessionInList(prev, targetSessionId, {
          title: nextTitle, messageCount: updatedHistory.length
        })
      );

      setIsStreaming(true);
      setStreamingSessionId(targetSessionId);
      setStreamingText(continuing ? continuePrefix : '');
      setStreamingStatus('Preparing chat request...');
      setLiveToolResults([]);
      setLiveMemoryProbes([]);
      setLiveMemoryHits(turnPrep.assembledContext.probedMemoryHits || []);
      setLiveMemoryProbeSummary(turnPrep.assembledContext.memoryProbeSummary || null);
      const candidate = continuing
        ? null
        : orchestrator.memoryOrchestrator.extractCandidate(trimmedPrompt, memories)?.candidate;
      setLiveMemoryCandidate(candidate ? { sessionId: targetSessionId, candidate } : null);

      let partialStreamedText = continuing ? continuePrefix : '';
      let partialCitations = '';
      const streamStartedAt = Date.now();
      orchestrator.loggingOrchestrator.info(
        'inference',
        'stream.start',
        `Routing chat stream to built-in server (${sessionModelId || 'auto-detect'}) with Thinking support (${lifecyclePreview}).`
      );

      try {
        const contextPayload = buildChatContextPayload(turnPrep, baseHistory, userMessage.id, turnImages);
        const structuredEnvelope = orchestrator.chatOrchestrator.buildProgrammaticPromptEnvelope({
          sessionId: targetSessionId,
          prompt: effectivePrompt,
          modelId: sessionModelId,
          timestamp: userMessage.timestamp,
          thinkingEnabled: activeSession.thinkingEnabled ?? thinkingEnabled ?? GENERATION_DEFAULTS.thinkingEnabled,
          temperature: effectiveTemp,
          reasoningEffort: activeSession.reasoningEffort ?? reasoningEffort ?? GENERATION_DEFAULTS.reasoningEffort,
          enabledTools: effectivePluginIds
        });
        const requestBody = buildChatStreamRequestBody({
          sessionId: targetSessionId, structuredEnvelope, contextPayload, prompt: effectivePrompt,
          session: activeSession, modelId: sessionModelId,
          temperature: effectiveTemp, topP, repeatPenalty, thinkingBudget,
          thinkingEnabled, reasoningEffort,
          maxTokens, ttlSeconds: effectiveTtl,
          enabledPluginIds: effectivePluginIds, forceWebGrounding: Boolean(options?.forceWebGrounding),
          generateTitle: shouldGenerateTitle
        });

        const response = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortController.signal,
          body: JSON.stringify(requestBody)
        });

        if (!response.ok || !response.body) {
          throw new Error(await readChatStreamFailure(response));
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let sseBuffer = '';
        let finalContent = '';
        let finalThinking = '';
        let finalCitations = '';
        let finalLatency = Math.max(10, Math.round(turnPrep.trace.totalLatencyMs));
        let finalTokens = 0;
        let firstTokenAt: number | null = null;
        let generationMs: number | undefined;
        let finalPromptTokens = 0;
        let collectedTools: ToolInvocationResult[] = [];
        let memoryProbeCount = 0;
        const memoryProbes: MemoryProbeRecord[] = [];
        let responseTruncated = false;
        let responseReasoningTruncated = false;
        let displayedStreamPhase = '';
        const updateStreamPhase = (phase: string, message: string) => {
          if (displayedStreamPhase === phase) return;
          displayedStreamPhase = phase;
          recordTraceTimeline('phase', { phase, message });
          setStreamingStatus(message);
        };
        const composeLiveDisplay = (thinking: string, content: string) => {
          const visible = continuing ? mergeContinueReply(continuePrefix, content) : content;
          return thinking.trim() ? `<think>\n${thinking.trim()}\n</think>\n\n${visible}` : visible;
        };
        const { scheduleStreamingDisplay, cancelStreamingDisplaySchedule } =
          createStreamingDisplayScheduler(setStreamingText, () => partialStreamedText);

        const processSseEvent = (evt: string) => {
          const parsed = parseChatStreamEvent(evt);
          if (!parsed) return;
          if (parsed.type === 'status') {
            recordTraceTimeline('server_status', {
              phase: typeof parsed.phase === 'string' ? parsed.phase : undefined,
              message: typeof parsed.message === 'string' ? parsed.message : undefined
            });
            if (parsed.phase === 'memory_retrieval') {
              memoryProbeCount += 1;
              const probe = readMemoryProbeRecord(parsed.memoryProbe);
              if (probe) {
                memoryProbes.push(probe);
                setLiveMemoryProbes([...memoryProbes]);
                recordMemoryProbeStage(turnPrep.trace, probe);
              }
              orchestrator.loggingOrchestrator.info('context', 'memory.probe.executed', String(parsed.message || ''));
            }
            if (typeof parsed.message === 'string' && parsed.message.trim()) {
              setStreamingStatus(parsed.message.trim());
            }
          } else if (parsed.type === 'metadata') {
            recordTraceTimeline('metadata', {
              message: 'Server response metadata received.',
              details: {
                toolCount: Array.isArray(parsed.toolInvocations || parsed.toolResults)
                  ? (parsed.toolInvocations || parsed.toolResults).length
                  : 0,
                hasMemoryCandidate: Boolean(parsed.memoryCandidate?.fact),
                hasCitations: Boolean(parsed.citationsSummary)
              }
            });
            const incomingTools: ToolInvocationResult[] =
              parsed.toolInvocations || parsed.toolResults || [];
            if (Array.isArray(incomingTools) && incomingTools.length > 0) {
              collectedTools = incomingTools;
              setLiveToolResults(incomingTools);
              const toolNames = incomingTools.map((t) => t.pluginName || t.pluginId).join(', ');
              setStreamingStatus('Synthesizing response...');
              orchestrator.loggingOrchestrator.info(
                'tool',
                'tool.reflex.executed',
                `Octopus ran ${incomingTools.length} tool call(s): ${toolNames}.`,
                { durationMs: incomingTools.reduce((s, t) => s + (t.durationMs || 0), 0) }
              );
              recordToolDispatchStages(turnPrep.trace, incomingTools);
              orchestrator.recordTrace(turnPrep.trace);
            }
            if (parsed.memoryCandidate?.fact) {
              setLiveMemoryCandidate({ sessionId: targetSessionId, candidate: {
                key: parsed.memoryCandidate.key || 'Session Rule', fact: parsed.memoryCandidate.fact,
                category: parsed.memoryCandidate.category || 'preference', isActive: true
              } });
              orchestrator.loggingOrchestrator.info(
                'context',
                'memory.candidate.extracted',
                `Extracted candidate ${parsed.memoryCandidate.category || 'rule'}: "${parsed.memoryCandidate.fact}"`
              );
            }
            if (parsed.citationsSummary) {
              finalCitations = parsed.citationsSummary;
              partialCitations = finalCitations;
            }
          } else if (parsed.type === 'tool') {
            recordTraceTimeline('tool_result', {
              phase: 'tool_execution',
              message: parsed.invocation?.pluginName || parsed.invocation?.pluginId || 'Tool completed.',
              details: parsed.invocation
                ? {
                    pluginId: parsed.invocation.pluginId,
                    durationMs: parsed.invocation.durationMs,
                    inputSummary: parsed.invocation.inputSummary
                  }
                : undefined
            });
            if (parsed.invocation) {
              const incoming = parsed.invocation as ToolInvocationResult;
              if (!collectedTools.some((t) => t.pluginId === incoming.pluginId && t.inputSummary === incoming.inputSummary)) {
                collectedTools.push(incoming);
                setLiveToolResults([...collectedTools]);
              }
            }
          } else if (parsed.type === 'title') {
            recordTraceTimeline('title_generated', {
              phase: 'session_naming',
              message: typeof parsed.title === 'string' ? parsed.title : undefined
            });
            const generatedTitle = typeof parsed.title === 'string' ? parsed.title.trim() : '';
            // Only replace the provisional title; a chat renamed meanwhile keeps the user's name.
            if (generatedTitle && shouldGenerateTitle) {
              resolvedTitle = generatedTitle;
              setSessions((prev) => prev.map((s) => s.id === targetSessionId && s.title === nextTitle ? { ...s, title: generatedTitle } : s));
            }
          } else if (parsed.type === 'thinking') {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            updateStreamPhase('thinking', 'Reasoning with the selected model...');
            finalThinking += parsed.delta || parsed.text || '';
            partialStreamedText = composeLiveDisplay(finalThinking, finalContent);
            scheduleStreamingDisplay();
          } else if (parsed.type === 'content' || parsed.type === 'chunk') {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            updateStreamPhase('content', 'Writing the response...');
            finalContent += parsed.delta || parsed.text || '';
            partialStreamedText = composeLiveDisplay(finalThinking, finalContent);
            scheduleStreamingDisplay();
          } else if (parsed.type === 'answer_reset') {
            // A later tool round restates the answer; keep earlier reasoning, drop the provisional text.
            const provisional = orchestrator.chatOrchestrator.extractThinkingAndContent(finalContent, finalThinking);
            finalThinking = provisional.reasoningContent || '';
            finalContent = '';
            partialStreamedText = composeLiveDisplay(finalThinking, finalContent);
            scheduleStreamingDisplay();
          } else if (parsed.type === 'done') {
            recordTraceTimeline('generation_done', {
              phase: 'completed',
              message: 'The model stream completed.',
              details: {
                promptTokens: parsed.promptTokens,
                completionTokens: parsed.completionTokens,
                durationMs: parsed.durationMs || parsed.latencyMs,
                truncated: parsed.truncated === true
              }
            });
            finalLatency = parsed.durationMs || parsed.latencyMs || finalLatency;
            generationMs = firstTokenAt === null ? undefined : Math.max(1, Date.now() - firstTokenAt);
            finalPromptTokens = parsed.promptTokens || 0;
            finalTokens = parsed.completionTokens || parsed.tokenCount || estimateTokenCount(`${finalThinking} ${finalContent}`);
            if (parsed.citationsSummary) finalCitations = parsed.citationsSummary;
            if (parsed.truncated === true) {
              responseTruncated = true;
              setStatusNotice(CHAT_NOTICES.responseTokenLimitReached, 'warning');
            }
            if (parsed.reasoningTruncated === true) responseReasoningTruncated = true;
          } else if (parsed.type === 'error') {
            recordTraceTimeline('server_error', {
              phase: 'error',
              message: typeof parsed.error === 'string' ? parsed.error : 'Server streaming error'
            });
            throw new Error(parsed.error || 'Server streaming error');
          }
        };

        const runEventBatch = (events: string[]) => {
          for (const evt of events) processSseEvent(evt);
        };
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              sseBuffer += decoder.decode();
              if (sseBuffer.trim()) runEventBatch(sseBuffer.split('\n'));
              break;
            }
            sseBuffer += decoder.decode(value, { stream: true });
            const events = sseBuffer.split('\n');
            sseBuffer = events.pop() || '';
            runEventBatch(events);
          }
        } finally {
          cancelStreamingDisplaySchedule();
        }

        const extracted = orchestrator.chatOrchestrator.extractThinkingAndContent(finalContent, finalThinking);
        const reasoningContent = extracted.reasoningContent || undefined;
        const cleanContent =
          cleanToolEchoedAnswer(extracted.cleanContent, collectedTools) ||
          (reasoningContent ? '' : 'No response tokens were returned by the model.');
        if (!finalTokens) {
          finalTokens = estimateTokenCount(`${reasoningContent || ''} ${cleanContent}`);
        }

        turnPrep.trace.finishedAt = new Date().toISOString();
        turnPrep.trace.totalLatencyMs = finalLatency;
        turnPrep.trace.toolsExecuted = Math.max(
          turnPrep.trace.toolsExecuted,
          collectedTools.length + memoryProbeCount
        );
        turnPrep.trace.tokenBreakdown.completionTokens = finalTokens;
        turnPrep.trace.tokenBreakdown.runtimePromptTokens = finalPromptTokens || undefined;
        turnPrep.trace.tokenBreakdown.totalTokens =
          (finalPromptTokens || turnPrep.trace.tokenBreakdown.totalTokens) + finalTokens;
        recordTokenStreamingStage(turnPrep.trace, sessionModelId, finalTokens, finalLatency);
        orchestrator.recordTrace(turnPrep.trace);

        const visibleReply = continuing ? mergeContinueReply(continuePrefix, cleanContent) : cleanContent;
        const assistantMsg = orchestrator.chatOrchestrator.createMessage({
          sessionId: targetSessionId, role: 'assistant', content: visibleReply,
          reasoningContent, modelId: sessionModelId, citationsSummary: finalCitations || 'Built-in server',
          latencyMs: finalLatency, generationMs, tokenCount: finalTokens,
          visibleTokenCount: estimateTokenCount(visibleReply),
          reasoningTokenCount: estimateTokenCount(reasoningContent || ''),
          toolInvocations: collectedTools.length > 0 ? collectedTools : undefined,
          truncated: responseTruncated, reasoningTruncated: responseReasoningTruncated,
          memoryProbeCount, memoryProbes
        });
        if (continuing && continueAssistantId) assistantMsg.id = continueAssistantId;

        orchestrator.loggingOrchestrator.info(
          'inference',
          'stream.done',
          `Completed streaming response (${finalTokens} tokens in ${finalLatency}ms, ${collectedTools.length} tool call(s), ${memoryProbeCount} memory probe(s)).`,
          { durationMs: finalLatency, metadata: { modelId: sessionModelId, tokenCount: finalTokens } }
        );

        setMessagesBySession((prev) =>
          targetSessionId in prev ? { ...prev, [targetSessionId]: [...updatedHistory, assistantMsg] } : prev
        );
        setSessions((prev) =>
          orchestrator.chatOrchestrator.updateSessionInList(prev, targetSessionId, {
            title: resolvedTitle, messageCount: updatedHistory.length + 1
          })
        );
      } catch (err) {
        if (streamCancelledByClearRef.current) return;
        if (streamAbortRef.current !== null && streamAbortRef.current !== abortController) return;
        const isAbort = err instanceof Error && err.name === 'AbortError';
        recordTraceTimeline(isAbort ? 'generation_aborted' : 'generation_error', {
          phase: isAbort ? 'aborted' : 'error',
          message: isAbort ? 'Generation stopped by operator.' : (err instanceof Error ? err.message : 'Unknown stream error')
        });
        orchestrator.loggingOrchestrator[isAbort ? 'warn' : 'error'](
          'inference',
          isAbort ? 'stream.aborted' : 'stream.error',
          isAbort ? 'Generation stopped by operator.' : `Stream error: ${err instanceof Error ? err.message : 'Unknown error'}`
        );
        if (turnPrep) {
          turnPrep.trace.finishedAt = new Date().toISOString();
          turnPrep.trace.error = isAbort ? 'Aborted by operator' : (err instanceof Error ? err.message : 'Stream error');
          turnPrep.trace.stages.push({
            stage: 'inference_routing',
            label: isAbort ? 'Stream Aborted' : 'Inference Notice',
            status: 'warn',
            durationMs: Math.max(10, Date.now() - streamStartedAt),
            summary: isAbort ? 'Generation stopped by operator.' : (err instanceof Error ? err.message : 'Endpoint error')
          });
          orchestrator.recordTrace(turnPrep.trace);
        }
        const extractedPartial = orchestrator.chatOrchestrator.extractThinkingAndContent(partialStreamedText);
        const cleanAbortedBody = extractedPartial.cleanContent || '';
        const interruptedText = extractedPartial.cleanContent || extractedPartial.reasoningContent || '';
        if (isAbort || interruptedText) {
          const interruptionNote = isAbort
            ? GENERATION_STOPPED_NOTE
            : GENERATION_ENDED_EARLY_NOTE;
          const stoppedBody = continuing
            ? (cleanAbortedBody || continuePrefix)
            : cleanAbortedBody;
          const stoppedMessage = orchestrator.chatOrchestrator.createMessage({
            sessionId: targetSessionId, role: 'assistant',
            content: `${stoppedBody ? `${stoppedBody}\n\n` : ''}${interruptionNote}`,
            reasoningContent: extractedPartial.reasoningContent, modelId: sessionModelId,
            citationsSummary: partialCitations || 'Stopped by Operator',
            tokenCount: estimateTokenCount(partialStreamedText || 'stopped'),
            latencyMs: Math.max(10, Date.now() - streamStartedAt)
          });
          if (continuing && continueAssistantId) stoppedMessage.id = continueAssistantId;
          setMessagesBySession((prev) =>
            targetSessionId in prev ? { ...prev, [targetSessionId]: [...updatedHistory, stoppedMessage] } : prev
          );
          setSessions((prev) =>
            orchestrator.chatOrchestrator.updateSessionInList(prev, targetSessionId, {
              title: resolvedTitle, messageCount: updatedHistory.length + 1
            })
          );
        }
        if (!isAbort) setStatusNotice(formatAppError(err), 'error');
      } finally {
        if (streamAbortRef.current === abortController) {
          streamAbortRef.current = null;
          setIsStreaming(false);
          setStreamingSessionId(null);
          setStreamingText('');
          setStreamingStatus('');
        }
      }
    },
    [activeMessages, activeSession, activeModelId, modelTtlSeconds, memories, setMessagesBySession, setSessions, setStatusNotice]
  );

  const handleSendMessage = useCallback(
    async (
      promptText: string,
      truncateBeforeMsgId?: string,
      options?: ChatSendTurnOptions
    ) => {
      if (!promptText.trim() && !(options?.images && options.images.length > 0)) return;
      const targetSessionId = activeSession.id;
      if (streamAbortRef.current && turnOwnerSessionIdRef.current && turnOwnerSessionIdRef.current !== targetSessionId) {
        setStatusNotice('Octopus is still answering in another chat. Wait for it to finish, or press Stop there, before sending here.', 'warning');
        return;
      }
      streamAbortRef.current?.abort();
      const abortController = new AbortController();
      streamAbortRef.current = abortController;
      streamCancelledByClearRef.current = false;
      turnOwnerSessionIdRef.current = targetSessionId;
      setStreamingSessionId(targetSessionId);
      try {
        await runSendTurn(abortController, promptText, truncateBeforeMsgId, options);
      } finally {
        if (streamAbortRef.current === abortController) streamAbortRef.current = null;
        if (streamAbortRef.current === null) {
          turnOwnerSessionIdRef.current = null;
          setStreamingSessionId(null);
        }
      }
    },
    [activeSession.id, runSendTurn, setStatusNotice, setStreamingSessionId, streamAbortRef, streamCancelledByClearRef]
  );

  const {
    handleRegenerateLastResponse,
    handleContinueGeneration,
    handleForkSession,
    handleDeleteMessage,
    handleEditMessage,
    handleVerifyWithWeb,
    handleClearSessionMessages
  } = useChatSessionActions({
    activeSession,
    activeMessages,
    setMessagesBySession,
    setSessions,
    setActiveSessionId,
    setStatusNotice,
    isStreaming,
    streamingSessionId,
    streamAbortRef,
    streamCancelledByClearRef,
    setIsStreaming,
    setStreamingSessionId,
    setStreamingText,
    setStreamingStatus,
    setLiveMemoryCandidate,
    handleSendMessage
  });

  const isCurrentSessionStreaming = isStreaming && streamingSessionId === activeSession.id;
  const busyInOtherChat = streamingSessionId !== null && streamingSessionId !== activeSession.id;

  return {
    isStreaming: isCurrentSessionStreaming,
    busyInOtherChat,
    streamingText: isCurrentSessionStreaming ? streamingText : '',
    streamingStatus: isCurrentSessionStreaming ? streamingStatus : '',
    liveToolResults: isCurrentSessionStreaming ? liveToolResults : [],
    liveMemoryProbes: isCurrentSessionStreaming ? liveMemoryProbes : [],
    liveMemoryHits: liveMemorySessionId === activeSession.id ? liveMemoryHits : [],
    liveMemoryProbeSummary: liveMemorySessionId === activeSession.id ? liveMemoryProbeSummary : null,
    liveMemoryCandidate: liveMemoryCandidate?.sessionId === activeSession.id ? liveMemoryCandidate.candidate : null,
    dismissMemoryCandidate,
    handleSendMessage,
    handleVerifyWithWeb,
    handleStopStreaming,
    handleRegenerateLastResponse,
    handleContinueGeneration,
    handleForkSession,
    handleDeleteMessage,
    handleEditMessage,
    handleClearSessionMessages
  };
}
