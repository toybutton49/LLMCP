import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Clock,
  Layers,
  Zap,
  BarChart3,
  FileText
} from 'lucide-react';
import { WorkspaceSession, WorkspaceMessage } from '../../data/seedData';
import { HARDWARE_DEFAULTS, TELEMETRY_DEFAULTS } from '../../data/runtimeDefaults';
import { estimateActiveWindowUsage } from '../../utils/contextWindow';
import { estimateTokenCount } from '../../utils/tokens';
import { useEscapeToClose } from '../../hooks/useEscapeToClose';
import { TOKENS_PER_WORD_ESTIMATE } from '../../utils/tokens';
import { fetchRuntimeStatus, type RuntimeStatusResponse } from '../../utils/runtimeTelemetry';
import { orchestrator } from '../../orchestrators';
import type { MemoryFactInput } from '../../utils/workspaceTypes';
import { selectPromptDirectives } from '../../utils/memory/directiveSelection';
import { buildRuntimeToolSchemas } from '../../tools';
import { MEMORY_PROBE_TOOL_SCHEMA } from '../../tools/memoryProbeSystemTool';

interface TokenAnalyticsModalProps {
  session: WorkspaceSession;
  messages: WorkspaceMessage[];
  memories?: MemoryFactInput[];
  activeModelId?: string;
  isStreaming?: boolean;
  streamingText?: string;
  maxContextTokens?: number;
  isOpen: boolean;
  onClose: () => void;
}

export const TokenAnalyticsModal: React.FC<TokenAnalyticsModalProps> = ({
  session,
  messages,
  memories = [],
  activeModelId = '',
  isStreaming = false,
  streamingText = '',
  maxContextTokens = HARDWARE_DEFAULTS.contextSize,
  isOpen,
  onClose
}) => {
  useEscapeToClose(isOpen, onClose);
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusResponse | null>(null);
  const [runtimeStatusError, setRuntimeStatusError] = useState('');
  const latestTrace = orchestrator
    .getTraceHistory()
    .find((trace) => trace.sessionId === session.id) || null;

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    let active = true;
    const refresh = async () => {
      try {
        const status = await fetchRuntimeStatus(
          session.modelId || activeModelId,
          session.id,
          controller.signal
        );
        if (!active) return;
        setRuntimeStatus(status);
        setRuntimeStatusError('');
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setRuntimeStatusError(error instanceof Error ? error.message : String(error));
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 1000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [isOpen, session.id, session.modelId, activeModelId]);

  const analytics = useMemo(() => {
    let totalPromptTokens = 0;
    let totalLatencyMs = 0;
    let assistantMessageCount = 0;

    const turnData: Array<{
      index: number;
      role: 'user' | 'assistant' | 'system';
      tokens: number;
      latencyMs: number;
      cumulativeTokens: number;
    }> = [];

    let runningTotal = 0;

    messages.forEach((m, idx) => {
      const tokens = m.tokenCount || estimateTokenCount(m.content);
      runningTotal += tokens;
      const latency = m.latencyMs || 0;

      if (m.role === 'assistant') {
        totalLatencyMs += latency;
        assistantMessageCount += 1;
      } else {
        totalPromptTokens += tokens;
      }

      turnData.push({
        index: idx + 1,
        role: m.role,
        tokens,
        latencyMs: latency,
        cumulativeTokens: runningTotal
      });
    });

    const liveOutputTokens = isStreaming && streamingText
      ? estimateTokenCount(streamingText)
      : 0;
    const storedOutputTokens = messages.reduce(
      (sum, message) => sum + (message.role === 'assistant'
        ? message.tokenCount || estimateTokenCount(message.content)
        : 0),
      0
    );
    const visibleOutputTokens = messages.reduce(
      (sum, message) => sum + (message.role === 'assistant'
        ? message.visibleTokenCount ?? estimateTokenCount(message.content)
        : 0),
      0
    );
    const reasoningOutputTokens = messages.reduce(
      (sum, message) => sum + (message.role === 'assistant'
        ? message.reasoningTokenCount ?? estimateTokenCount(message.reasoningContent || '')
        : 0),
      0
    );
    const toolRoundOutputTokens = Math.max(
      0,
      storedOutputTokens - visibleOutputTokens - reasoningOutputTokens
    );
    const overlappingEstimateTokens = Math.max(
      0,
      visibleOutputTokens + reasoningOutputTokens - storedOutputTokens
    );
    const totalCompletionTokensIncludingLive = storedOutputTokens + liveOutputTokens;
    const totalSessionTokens = runningTotal + liveOutputTokens;
    // The active window mirrors inference-side trimming: oldest turns are evicted first
    // and vector-indexed, so usage percentages reflect what is actually in context.
    const traceBreakdown = latestTrace?.tokenBreakdown;
    const directivesTokens = Math.max(
      traceBreakdown?.directivesTokens ?? 0,
      selectPromptDirectives(memories).tokens
    );
    const systemTokens = Math.max(0, (traceBreakdown?.systemTokens ?? 0) - directivesTokens);
    const fallbackToolSchemaTokens = estimateTokenCount(JSON.stringify([
      MEMORY_PROBE_TOOL_SCHEMA,
      ...buildRuntimeToolSchemas(session.webSearchEnabled === true)
    ]));
    const latestUserMessage = [...messages].reverse().find((message) => message.role === 'user');
    const fallbackPromptTokens = latestUserMessage?.tokenCount ??
      estimateTokenCount(latestUserMessage?.content || '');
    const fallbackHistory = estimateActiveWindowUsage(messages, directivesTokens + fallbackToolSchemaTokens, maxContextTokens);
    const historyTokens = traceBreakdown?.chatHistoryTokens ??
      Math.max(0, fallbackHistory.trimmedTokens - directivesTokens - fallbackToolSchemaTokens - fallbackPromptTokens);
    const promptTokens = traceBreakdown?.promptTokens ?? fallbackPromptTokens;
    const toolSchemaTokens = traceBreakdown?.toolSchemasTokens ?? fallbackToolSchemaTokens;
    const knownInputTokens = systemTokens + directivesTokens + historyTokens + promptTokens + toolSchemaTokens;
    const runtimeInputTokens = Math.max(
      0,
      runtimeStatus?.context?.usedTokens ??
        traceBreakdown?.runtimePromptTokens ??
        knownInputTokens
    );
    const tokenCalibrationTokens = Math.max(0, runtimeInputTokens - knownInputTokens);
    const estimatedFixedTokens = directivesTokens + toolSchemaTokens;
    const windowUsage = estimateActiveWindowUsage(messages, estimatedFixedTokens, maxContextTokens);
    const activeInputTokens = Math.max(windowUsage.trimmedTokens, runtimeInputTokens, knownInputTokens);
    const activeWindowTokens = activeInputTokens + liveOutputTokens;
    const contextTrimmed = windowUsage.trimmed;
    const avgLatencyMs =
      assistantMessageCount > 0 ? Math.round(totalLatencyMs / assistantMessageCount) : 0;
    const avgTokPerSec =
      avgLatencyMs > 0 && storedOutputTokens > 0
        ? ((storedOutputTokens / (totalLatencyMs / 1000))).toFixed(1)
        : '0.0';

    const totalUsedPct = Math.min(100, Math.round((activeWindowTokens / maxContextTokens) * 100));
    const remainingTokens = Math.max(0, maxContextTokens - activeWindowTokens);

    return {
      totalPromptTokens,
      totalCompletionTokens: totalCompletionTokensIncludingLive,
      visibleOutputTokens,
      reasoningOutputTokens,
      toolRoundOutputTokens,
      overlappingEstimateTokens,
      totalSessionTokens,
      activeWindowTokens,
      activeInputTokens,
      contextTrimmed,
      avgLatencyMs,
      avgTokPerSec,
      totalUsedPct,
      remainingTokens,
      allocation: {
        systemTokens,
        directivesTokens,
        historyTokens,
        promptTokens,
        toolSchemaTokens,
        tokenCalibrationTokens,
        outputTokens: liveOutputTokens,
        remainingTokens
      },
      turnData
    };
  }, [
    messages,
    memories,
    maxContextTokens,
    session.webSearchEnabled,
    isStreaming,
    streamingText,
    latestTrace,
    runtimeStatus
  ]);

  const maxTurnTokens = Math.max(
    100,
    ...analytics.turnData.map((t) => t.tokens)
  );

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="token-analytics-title"
      className="app-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
    >
      <div className="app-modal-panel w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-accent/10 text-accent">
              <BarChart3 className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="token-analytics-title"
                className="text-sm font-bold text-zinc-900 dark:text-zinc-100"
              >
                Token Use &amp; Context
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 font-mono mt-0.5">
                Session: {session.title} · Model: {session.modelId || activeModelId || 'Active model'}
                {isStreaming ? ' · Live' : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close analytics modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 text-xs">
          {runtimeStatusError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-600 dark:text-rose-300"
            >
              Live system readings are unavailable: {runtimeStatusError}
            </div>
          )}
          {/* KPI Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-900/60">
              <div className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400 font-medium">
                <FileText className="w-3.5 h-3.5 text-sky-500" />
                <span>Message Tokens</span>
              </div>
              <div className="text-lg font-bold font-mono text-zinc-900 dark:text-zinc-100 mt-1">
                {analytics.totalPromptTokens.toLocaleString()}
              </div>
              <div className="text-[0.6875rem] text-zinc-400 mt-0.5">Your messages</div>
            </div>

            <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-900/60">
              <div className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400 font-medium">
                <Zap className="w-3.5 h-3.5 text-accent" />
                <span>Reply Tokens</span>
              </div>
              <div className="text-lg font-bold font-mono text-zinc-900 dark:text-zinc-100 mt-1">
                {analytics.totalCompletionTokens.toLocaleString()}
              </div>
              <div className="text-[0.6875rem] text-zinc-400 mt-0.5">
                {analytics.visibleOutputTokens.toLocaleString()} visible + {analytics.reasoningOutputTokens.toLocaleString()} reasoning
                {analytics.toolRoundOutputTokens > 0
                  ? ` + ${analytics.toolRoundOutputTokens.toLocaleString()} tool-round`
                  : analytics.overlappingEstimateTokens > 0
                  ? ` (component estimates overlap by ${analytics.overlappingEstimateTokens.toLocaleString()})`
                  : ''} · {analytics.avgTokPerSec} tok/sec
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-900/60">
              <div className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400 font-medium">
                <Layers className="w-3.5 h-3.5 text-accent" />
                <span>Total Tokens</span>
              </div>
              <div className="text-lg font-bold font-mono text-zinc-900 dark:text-zinc-100 mt-1">
                {analytics.totalSessionTokens.toLocaleString()}
              </div>
              <div className="text-[0.6875rem] text-zinc-400 mt-0.5">
                {analytics.activeWindowTokens.toLocaleString()} in active window ({analytics.totalUsedPct}% of {maxContextTokens.toLocaleString()})
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-900/60">
              <div className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400 font-medium">
                <Clock className="w-3.5 h-3.5 text-emerald-500" />
                <span>Average Reply Time</span>
              </div>
              <div className="text-lg font-bold font-mono text-zinc-900 dark:text-zinc-100 mt-1">
                {analytics.avgLatencyMs} ms
              </div>
              <div className="text-[0.6875rem] text-zinc-400 mt-0.5">
                Local reply time
              </div>
            </div>
          </div>

          {/* Context Window Budget Breakdown Bar */}
          <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-stone-50/50 dark:bg-zinc-900/40 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                Current Context ({analytics.activeWindowTokens.toLocaleString()} of {maxContextTokens.toLocaleString()} tokens)
              </span>
              <div className="flex items-center gap-2 font-mono">
                <span
                  className={`px-2 py-0.5 rounded text-[0.6875rem] border ${
                    analytics.totalUsedPct >= TELEMETRY_DEFAULTS.contextPressureThresholdPercent
                      ? 'bg-rose-500/15 text-rose-400 border-rose-500/30 font-semibold'
                      : analytics.contextTrimmed
                      ? 'bg-accent-subtle text-accent border-accent font-semibold'
                      : 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20'
                  }`}
                >
                  {analytics.totalUsedPct >= TELEMETRY_DEFAULTS.contextPressureThresholdPercent
                    ? 'Busy - saving older turns for later'
                    : analytics.contextTrimmed
                    ? 'Older turns saved for later recall'
                    : 'Plenty of room'}
                </span>
                <span className="text-zinc-500 dark:text-zinc-400">
                  {analytics.remainingTokens.toLocaleString()} tokens available
                </span>
              </div>
            </div>

            {/* Segmented Progress Bar */}
            <div className="h-4 w-full rounded-md bg-zinc-200 dark:bg-zinc-800 overflow-hidden flex shadow-inner">
              {([
                ['system', analytics.allocation.systemTokens, 'bg-violet-500'],
                ['directives', analytics.allocation.directivesTokens, 'bg-fuchsia-500'],
                ['history', analytics.allocation.historyTokens, 'bg-sky-500'],
                ['current prompt', analytics.allocation.promptTokens, 'bg-cyan-400'],
                ['tools', analytics.allocation.toolSchemaTokens, 'bg-teal-500'],
                ['system overhead', analytics.allocation.tokenCalibrationTokens, 'bg-violet-300'],
                ['live output', analytics.allocation.outputTokens, 'bg-accent']
              ] as const).map(([label, tokens, color]) => (
                tokens > 0 ? (
                  <div
                    key={label}
                    style={{ width: `${Math.min(100, (tokens / maxContextTokens) * 100)}%` }}
                    className={`${color} h-full`}
                    title={`${label}: ${tokens.toLocaleString()} tokens`}
                  />
                ) : null
              ))}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 text-[0.75rem] text-zinc-600 dark:text-zinc-400 pt-1">
              {([
                ['System', analytics.allocation.systemTokens, 'bg-violet-500'],
                ['Directives', analytics.allocation.directivesTokens, 'bg-fuchsia-500'],
                ['History', analytics.allocation.historyTokens, 'bg-sky-500'],
                ['Current prompt', analytics.allocation.promptTokens, 'bg-cyan-400'],
                ['Tools', analytics.allocation.toolSchemaTokens, 'bg-teal-500'],
                ['System overhead', analytics.allocation.tokenCalibrationTokens, 'bg-violet-300'],
                ['Current reply', analytics.allocation.outputTokens, 'bg-accent'],
                ['Available', analytics.remainingTokens, 'bg-zinc-400']
              ] as const).map(([label, tokens, color]) => (
                <div key={label} className="flex items-center gap-1.5 min-w-0">
                  <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${color}`} />
                  <span className="truncate">{label}: {tokens.toLocaleString()} tok</span>
                </div>
              ))}
            </div>
          </div>

          {/* Turn-by-Turn Token Chart */}
          <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                Turn-by-Turn Token Volume ({analytics.turnData.length} messages)
              </span>
              <span className="text-[0.75rem] font-mono text-zinc-400">
                Max single turn: {maxTurnTokens} tok
              </span>
            </div>

            {analytics.turnData.length === 0 ? (
              <div className="py-6 text-center text-zinc-400">
                No conversation turns recorded yet.
              </div>
            ) : (
              <div className="space-y-2 pt-1">
                {analytics.turnData.map((turn) => {
                  const barWidth = Math.max(4, Math.round((turn.tokens / maxTurnTokens) * 100));
                  const isUser = turn.role === 'user';

                  return (
                    <div key={turn.index} className="flex items-center gap-3">
                      <div className="w-14 font-mono text-[0.6875rem] text-zinc-400 shrink-0">
                        Turn {turn.index} ({isUser ? 'User' : 'AI'})
                      </div>
                      <div className="flex-1 h-5 rounded bg-zinc-100 dark:bg-zinc-800/80 overflow-hidden flex items-center px-2">
                        <div
                          style={{ width: `${barWidth}%` }}
                          className={`h-3 rounded-xs ${
                            isUser ? 'bg-sky-500/80' : 'bg-accent'
                          } transition-all duration-300`}
                        />
                      </div>
                      <div className="w-20 font-mono text-[0.75rem] text-right text-zinc-700 dark:text-zinc-300 shrink-0">
                        {turn.tokens} tok
                      </div>
                      {turn.latencyMs > 0 && (
                        <div className="w-16 font-mono text-[0.6875rem] text-right text-zinc-400 shrink-0">
                          {turn.latencyMs} ms
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="app-dialog-actions px-6 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-stone-50/80 dark:bg-zinc-950 flex items-center justify-between">
          <span className="text-[0.75rem] text-zinc-500 font-mono">
            Token counts are estimates (about {TOKENS_PER_WORD_ESTIMATE} tokens per word).
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 text-xs font-medium cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
