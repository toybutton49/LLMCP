import { useCallback, useRef } from 'react';
import { CHAT_NOTICES, GENERATION_DEFAULTS } from '../data/runtimeDefaults';
import { ToolInvocationResult, MemoryFactInput } from '../utils/workspaceTypes';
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
import { parseChatStreamEvent, readMemoryProbeRecord, recordToolDispatchStages, recordTokenStreamingStage } from './chatStreamEvents';
import type { MemoryProbeRecord } from '../data/seedData';
import { formatAppError } from '../utils/appErrors';
export { buildModelLifecyclePreview, normalizeModelTtlSeconds } from './modelLoadCommand';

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
      options?: { forceEnabledPluginIds?: string[]; forceWebGrounding?: boolean; onPrepared?: () => void }
    ) => {
      const trimmedPrompt = promptText.trim();
      const targetSessionId = activeSession.id;
      setLiveMemoryHits([]);
      setLiveMemoryProbeSummary(null);
      setLiveMemorySessionId(targetSessionId);
      const selectedPluginIds = options?.forceEnabledPluginIds ?? activeSession.enabledPluginIds ?? [];
      const effectivePluginIds = selectedPluginIds;
      let baseHistory = activeMessages;
      if (truncateBeforeMsgId) {
        const idx = activeMessages.findIndex((m) => m.id === truncateBeforeMsgId);
        if (idx !== -1) baseHistory = activeMessages.slice(0, idx);
      }

      const sessionModelId = activeModelId || activeSession.modelId;
      const effectiveTemp = defaultTemperature ?? activeSession.temperature;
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
      const userMessage = orchestrator.chatOrchestrator.createMessage({
        sessionId: targetSessionId, role: 'user', content: trimmedPrompt, modelId: sessionModelId
      });
      const updatedHistory = [...baseHistory, userMessage];
      setMessagesBySession((prev) => ({ ...prev, [targetSessionId]: updatedHistory }));
      options?.onPrepared?.();

      const nextTitle = orchestrator.chatOrchestrator.deriveSessionTitle(activeSession.title, baseHistory.length, trimmedPrompt);
      let resolvedTitle = nextTitle;
      setSessions((prev) =>
        orchestrator.chatOrchestrator.updateSessionInList(prev, targetSessionId, {
          title: nextTitle, messageCount: updatedHistory.length
        })
      );

      setIsStreaming(true);
      setStreamingSessionId(targetSessionId);
      setStreamingText('');
      setStreamingStatus(`Warming up built-in server (${sessionModelId || 'local model'})...`);
      setLiveToolResults([]);
      setLiveMemoryProbes([]);
      setLiveMemoryHits(turnPrep.assembledContext.probedMemoryHits || []);
      setLiveMemoryProbeSummary(turnPrep.assembledContext.memoryProbeSummary || null);
      const candidate = orchestrator.memoryOrchestrator.extractCandidate(trimmedPrompt, memories)?.candidate;
      setLiveMemoryCandidate(candidate ? { sessionId: targetSessionId, candidate } : null);

      let partialStreamedText = '';
      let partialCitations = '';
      const streamStartedAt = Date.now();
      orchestrator.loggingOrchestrator.info(
        'inference',
        'stream.start',
        `Routing chat stream to built-in server (${sessionModelId || 'auto-detect'}) with Thinking support (${lifecyclePreview}).`
      );

      try {
        const contextPayload = buildChatContextPayload(turnPrep, baseHistory, userMessage.id);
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
          generateTitle: baseHistory.length === 0
        });

        const response = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortController.signal,
          body: JSON.stringify(requestBody)
        });

        if (!response.ok || !response.body) {
          throw new Error(`Built-in server responded with status ${response.status}`);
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
        let collectedTools: ToolInvocationResult[] = [];
        let memoryProbeCount = 0;
        const memoryProbes: MemoryProbeRecord[] = [];
        let responseTruncated = false;
        const composeLiveDisplay = (thinking: string, content: string) =>
          thinking.trim() ? `<think>\n${thinking.trim()}\n</think>\n\n${content}` : content;
        let rafHandle: number | null = null;
        let pendingDisplayUpdate = false;
        const flushStreamingDisplay = () => {
          rafHandle = null;
          if (!pendingDisplayUpdate) return;
          pendingDisplayUpdate = false;
          setStreamingText(partialStreamedText);
        };
        const scheduleStreamingDisplay = () => {
          pendingDisplayUpdate = true;
          if (rafHandle !== null) return;
          if (typeof requestAnimationFrame === 'function') {
            rafHandle = requestAnimationFrame(flushStreamingDisplay);
          } else {
            flushStreamingDisplay();
          }
        };
        const cancelStreamingDisplaySchedule = () => {
          if (rafHandle !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafHandle);
          }
          rafHandle = null;
          pendingDisplayUpdate = false;
        };

        const processSseEvent = (evt: string) => {
          const parsed = parseChatStreamEvent(evt);
          if (!parsed) return;
          if (parsed.type === 'status') {
            if (parsed.phase === 'memory_retrieval') {
              memoryProbeCount += 1;
              const probe = readMemoryProbeRecord(parsed.memoryProbe);
              if (probe) {
                memoryProbes.push(probe);
                setLiveMemoryProbes([...memoryProbes]);
              }
              orchestrator.loggingOrchestrator.info('context', 'memory.probe.executed', String(parsed.message || ''));
            }
            if (typeof parsed.message === 'string' && parsed.message.trim()) {
              setStreamingStatus(parsed.message.trim());
            }
          } else if (parsed.type === 'metadata') {
            const incomingTools: ToolInvocationResult[] =
              parsed.toolInvocations || parsed.toolResults || [];
            if (Array.isArray(incomingTools) && incomingTools.length > 0) {
              collectedTools = incomingTools;
              setLiveToolResults(incomingTools);
              const toolNames = incomingTools.map((t) => t.pluginName || t.pluginId).join(', ');
              setStreamingStatus(`Executed ${incomingTools.length} tool call(s) (${toolNames}). Synthesizing response...`);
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
            if (parsed.invocation) {
              const incoming = parsed.invocation as ToolInvocationResult;
              if (!collectedTools.some((t) => t.pluginId === incoming.pluginId && t.inputSummary === incoming.inputSummary)) {
                collectedTools.push(incoming);
                setLiveToolResults([...collectedTools]);
              }
            }
          } else if (parsed.type === 'title') {
            const generatedTitle = typeof parsed.title === 'string' ? parsed.title.trim() : '';
            // Only replace the provisional title; a chat renamed meanwhile keeps the user's name.
            if (generatedTitle) {
              resolvedTitle = generatedTitle;
              setSessions((prev) => prev.map((s) => s.id === targetSessionId && s.title === nextTitle ? { ...s, title: generatedTitle } : s));
            }
          } else if (parsed.type === 'thinking') {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            finalThinking += parsed.delta || parsed.text || '';
            partialStreamedText = composeLiveDisplay(finalThinking, finalContent);
            scheduleStreamingDisplay();
          } else if (parsed.type === 'content' || parsed.type === 'chunk') {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            finalContent += parsed.delta || parsed.text || '';
            partialStreamedText = composeLiveDisplay(finalThinking, finalContent);
            scheduleStreamingDisplay();
          } else if (parsed.type === 'done') {
            finalLatency = parsed.durationMs || parsed.latencyMs || finalLatency;
            generationMs = firstTokenAt === null ? undefined : Math.max(1, Date.now() - firstTokenAt);
            finalTokens = parsed.completionTokens || parsed.tokenCount || estimateTokenCount(`${finalThinking} ${finalContent}`);
            if (parsed.citationsSummary) finalCitations = parsed.citationsSummary;
            if (parsed.truncated === true) {
              responseTruncated = true;
              setStatusNotice(CHAT_NOTICES.responseTokenLimitReached, 'warning');
            }
          } else if (parsed.type === 'error') {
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
          extracted.cleanContent ||
          (collectedTools.length > 0
            ? collectedTools.map((t) => `**${t.pluginName}** (${t.inputSummary})\n${t.outputSummary}`).join('\n\n')
            : reasoningContent
              ? ''
              : 'No response tokens were returned by the model.');
        if (!finalTokens) {
          finalTokens = estimateTokenCount(`${reasoningContent || ''} ${cleanContent}`);
        }

        turnPrep.trace.finishedAt = new Date().toISOString();
        turnPrep.trace.totalLatencyMs = finalLatency;
        turnPrep.trace.toolsExecuted = Math.max(turnPrep.trace.toolsExecuted, collectedTools.length);
        turnPrep.trace.tokenBreakdown.completionTokens = finalTokens;
        turnPrep.trace.tokenBreakdown.totalTokens += finalTokens;
        recordTokenStreamingStage(turnPrep.trace, sessionModelId, finalTokens, finalLatency);
        orchestrator.recordTrace(turnPrep.trace);

        const assistantMsg = orchestrator.chatOrchestrator.createMessage({
          sessionId: targetSessionId, role: 'assistant', content: cleanContent,
          reasoningContent, modelId: sessionModelId, citationsSummary: finalCitations || 'Built-in server',
          latencyMs: finalLatency, generationMs, tokenCount: finalTokens,
          toolInvocations: collectedTools.length > 0 ? collectedTools : undefined,
          truncated: responseTruncated, memoryProbeCount, memoryProbes
        });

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
        if (isAbort) {
          const stoppedMessage = orchestrator.chatOrchestrator.createMessage({
            sessionId: targetSessionId, role: 'assistant',
            content: `${cleanAbortedBody ? `${cleanAbortedBody}\n\n` : ''}*[Generation stopped by operator]*`,
            reasoningContent: extractedPartial.reasoningContent, modelId: sessionModelId,
            citationsSummary: partialCitations || 'Stopped by Operator',
            tokenCount: estimateTokenCount(partialStreamedText || 'stopped'),
            latencyMs: Math.max(10, Date.now() - streamStartedAt)
          });
          setMessagesBySession((prev) =>
            targetSessionId in prev ? { ...prev, [targetSessionId]: [...updatedHistory, stoppedMessage] } : prev
          );
          setSessions((prev) =>
            orchestrator.chatOrchestrator.updateSessionInList(prev, targetSessionId, {
              title: resolvedTitle, messageCount: updatedHistory.length + 1
            })
          );
        } else { setStatusNotice(formatAppError(err), 'error'); }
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
      options?: { forceEnabledPluginIds?: string[]; forceWebGrounding?: boolean; onPrepared?: () => void }
    ) => {
      if (!promptText.trim()) return;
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
    handleForkSession,
    handleDeleteMessage,
    handleEditMessage,
    handleClearSessionMessages
  };
}
