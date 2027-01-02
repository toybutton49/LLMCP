import React, { useState } from 'react';
import {
  Globe,
  Cpu,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Copy,
  Check,
  Wrench
} from 'lucide-react';
import { WorkspaceMessage } from '../../data/seedData';
import { CHAT_ACTIVITY_TEXT } from '../../data/chatUiText';
import {
  analyzeMessageFactGrounding,
  isWebToolInvocation,
  ParsedSourceItem
} from '../../utils/sourceVerification';
import { OctopusIcon } from '../layout/OctopusIcon';
import { MemoryProbeChip } from './MemoryProbeChip';
import { stripInterruptionNote } from '../../utils/chatInterrupted';

interface SourceVerificationDrawerProps {
  message: WorkspaceMessage;
  isStreaming?: boolean;
  /** Reasoning trace text; the toggle also shows while thinking streams before any text arrives. */
  reasoningContent?: string;
  showReasoning?: boolean;
  reasoningStreaming?: boolean;
  onVerifyWithWeb?: (claimOrPrompt: string) => void;
  /** Clean assistant reply used as the web verification claim. */
  verifyClaim?: string;
}

export function summarizeWebSearchActivity(queries: string[], toolCount: number): string {
  if (toolCount > 1 || queries.length > 1) {
    return `${Math.max(toolCount, queries.length)} searches`;
  }
  const query = queries[0] || '';
  return query && query.length <= 72 && !query.includes('{') && !query.includes('}')
    ? query
    : 'Multi-query research';
}

/**
 * Activity above each Octopus answer: reasoning toggle, web search chip, memory probe
 * chips and other tool chips on one row, with reasoning, sources and tool details below.
 */
export const SourceVerificationDrawer: React.FC<SourceVerificationDrawerProps> = ({
  message,
  isStreaming = false,
  reasoningContent,
  showReasoning = false,
  reasoningStreaming = false,
  onVerifyWithWeb,
  verifyClaim
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [reasoningOpen, setReasoningOpen] = useState(isStreaming);
  const [copiedSourceId, setCopiedSourceId] = useState<string | null>(null);

  const analysis = analyzeMessageFactGrounding(message);
  const tools = message.toolInvocations || [];
  const webTools = tools.filter((tool) => isWebToolInvocation(tool));
  const otherTools = tools.filter((tool) => !isWebToolInvocation(tool));
  // Older saved answers have no structured query; their summary is already labeled and quoted.
  const webQueries = [...new Set(webTools.map((tool) => (tool.query?.trim() ? `"${tool.query.trim()}"` : tool.inputSummary.trim())).filter(Boolean))];
  const webSourceCount = analysis.sources.filter((source) => source.sourceKind === 'web').length;
  const webChipQuery = summarizeWebSearchActivity(webQueries, webTools.length);
  const memoryProbes = message.memoryProbes || [];
  const showGroundingPill = webTools.length === 0 && !isStreaming;
  const hasDetails = analysis.sources.length > 0 || tools.length > 0;
  const verifyText = stripInterruptionNote(verifyClaim || message.content || '');
  const showVerifyWithWeb =
    Boolean(onVerifyWithWeb) &&
    !isStreaming &&
    message.role === 'assistant' &&
    verifyText.length > 0;
  if (
    !showReasoning &&
    webTools.length === 0 &&
    memoryProbes.length === 0 &&
    otherTools.length === 0 &&
    !hasDetails &&
    !showVerifyWithWeb
  ) {
    return null;
  }
  if (
    !showReasoning &&
    webTools.length === 0 &&
    memoryProbes.length === 0 &&
    otherTools.length === 0 &&
    isStreaming
  ) {
    return null;
  }

  const handleCopyExcerpt = (item: ParsedSourceItem) => {
    const text = item.url ? `[${item.title}](${item.url})\n${item.excerpt}` : `[${item.title}]\n${item.excerpt}`;
    navigator.clipboard?.writeText(text);
    setCopiedSourceId(item.id);
    setTimeout(() => setCopiedSourceId(null), 1800);
  };

  const getBadgeStyle = () => {
    switch (analysis.badgeVariant) {
      case 'emerald':
        return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30';
      case 'purple':
        return 'bg-purple-500/10 text-purple-400 border-purple-500/30';
      default:
        return 'bg-zinc-800 text-zinc-400 border-zinc-700';
    }
  };

  const getSourceIcon = (kind: ParsedSourceItem['sourceKind']) => {
    switch (kind) {
      case 'web':
      case 'reference':
        return <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
      case 'system':
        return <Cpu className="w-3.5 h-3.5 text-purple-400 shrink-0" />;
    }
  };

  const chip = 'inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-full text-[0.75rem] border transition-colors';

  return (
    <div data-testid="response-activity-footer" className="mb-3 pb-3 border-b border-zinc-100 dark:border-zinc-800 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {showReasoning && (
            <button
              type="button"
              onClick={() => setReasoningOpen((prev) => !prev)}
              aria-expanded={reasoningOpen}
              className={`${chip} font-medium cursor-pointer ${
                reasoningOpen
                  ? 'bg-accent/15 text-accent border-accent/40'
                  : 'bg-zinc-100 dark:bg-zinc-800/70 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-accent/40'
              }`}
            >
              <OctopusIcon className={`w-3.5 h-3.5 shrink-0 ${reasoningStreaming ? 'animate-pulse' : ''}`} />
              <span>{reasoningStreaming ? CHAT_ACTIVITY_TEXT.reasoningStreaming : CHAT_ACTIVITY_TEXT.reasoning}</span>
              {reasoningOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          )}

          {webTools.length > 0 && (
            <button
              type="button"
              data-testid="web-search-chip"
              onClick={() => setIsOpen((prev) => !prev)}
              aria-expanded={isOpen}
              title={CHAT_ACTIVITY_TEXT.webChipTitle(webQueries, webSourceCount)}
              className={`${chip} bg-accent/10 text-zinc-700 dark:text-zinc-300 border-accent/25 hover:bg-accent/15 hover:border-accent/40 cursor-pointer`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0 text-accent" />
              <span className="font-medium shrink-0 whitespace-nowrap">{CHAT_ACTIVITY_TEXT.webSearch}</span>
              {webChipQuery && <span className="min-w-0 truncate max-w-[16rem]">{webChipQuery}</span>}
              {webSourceCount > 0 && (
                <span className="opacity-75 shrink-0 whitespace-nowrap tabular-nums">· {CHAT_ACTIVITY_TEXT.webSources(webSourceCount)}</span>
              )}
              {isOpen ? <ChevronUp className="w-3 h-3 shrink-0" /> : <ChevronDown className="w-3 h-3 shrink-0" />}
            </button>
          )}

          {memoryProbes.map((probe, i) => <MemoryProbeChip key={`probe_${i}`} probe={probe} />)}

          {otherTools.map((tool, i) => (
            <span
              key={`tool_${i}`}
              title={tool.inputSummary}
              className={`${chip} font-mono bg-zinc-100 dark:bg-zinc-800/70 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700`}
            >
              <Wrench className="w-3 h-3 shrink-0" />
              <span>{tool.pluginName}</span>
              <span className="opacity-70">({CHAT_ACTIVITY_TEXT.toolDuration(tool.durationMs)})</span>
            </span>
          ))}

          {showGroundingPill && !hasDetails && (
            <span className={`${chip} font-medium ${getBadgeStyle()}`}>
              <span>{analysis.levelLabel}</span>
              {analysis.citationCount > 0 && (
                <span className="opacity-75 tabular-nums">· {CHAT_ACTIVITY_TEXT.webSources(analysis.citationCount)}</span>
              )}
            </span>
          )}

          {showVerifyWithWeb && onVerifyWithWeb && (
            <button
              type="button"
              data-testid="verify-with-web-btn"
              title={CHAT_ACTIVITY_TEXT.verifyWithWebTitle}
              onClick={() => onVerifyWithWeb(verifyText)}
              className={`${chip} font-medium cursor-pointer bg-accent/10 text-zinc-700 dark:text-zinc-300 border-accent/25 hover:bg-accent/15 hover:border-accent/40`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0 text-accent" />
              <span>{CHAT_ACTIVITY_TEXT.verifyWithWeb}</span>
            </button>
          )}
        </div>

      </div>

      {showReasoning && reasoningOpen && reasoningContent && (
        <div className="space-y-1.5">
          {message.reasoningTruncated && (
            <p
              role="status"
              className="rounded-md border border-accent/30 bg-accent/10 px-2.5 py-1.5 text-[0.75rem] text-zinc-700 dark:text-zinc-300"
            >
              Thinking reached its limit, so Octopus shortened the hidden reasoning and saved room for the answer.
            </p>
          )}
          <pre
            data-testid="reasoning-trace"
            className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200 dark:border-zinc-800 text-[0.75rem] font-mono text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap max-h-60 overflow-y-auto leading-relaxed"
          >
            {reasoningContent}
          </pre>
        </div>
      )}

      {isOpen && hasDetails && (
        <div data-testid="response-tool-details" className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200 dark:border-zinc-800 space-y-2.5 text-xs">
          {analysis.sources.length > 0 && (
            <div className="text-[0.75rem] text-zinc-500 dark:text-zinc-400 leading-normal">
              {analysis.levelDescription}
            </div>
          )}

          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {analysis.sources.map((item) => (
              <div
                key={item.id}
                className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {getSourceIcon(item.sourceKind)}
                    <span className="font-semibold text-zinc-800 dark:text-zinc-200 truncate">
                      {item.title}
                    </span>
                    {item.domain && (
                      <span className="px-1.5 py-0.2 rounded text-[0.6875rem] font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400">
                        {item.domain}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {item.url && (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="p-1 rounded text-zinc-400 hover:text-accent hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                        title="Open external source URL in new tab"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopyExcerpt(item)}
                      className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                      title="Copy citation excerpt"
                    >
                      {copiedSourceId === item.id ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="text-[0.75rem] text-zinc-600 dark:text-zinc-300 font-mono leading-relaxed bg-zinc-50 dark:bg-zinc-950 p-2 rounded border border-zinc-100 dark:border-zinc-800 whitespace-pre-wrap max-h-28 overflow-y-auto">
                  {item.excerpt}
                </div>
              </div>
            ))}
          </div>
          {tools.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-medium text-zinc-600 dark:text-zinc-300">Tool details</h3>
              {tools.map((tool, i) => (
                <details
                  key={`${tool.pluginId}-${i}`}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900"
                >
                  <summary className="flex items-center gap-2 cursor-pointer px-3 py-2 text-zinc-600 dark:text-zinc-300">
                    <ChevronDown className="w-3 h-3 shrink-0 text-accent" />
                    <span>{isWebToolInvocation(tool) ? CHAT_ACTIVITY_TEXT.webSearch : tool.pluginName || tool.pluginId}</span>
                    <span className="ml-auto shrink-0 text-zinc-500 tabular-nums">{CHAT_ACTIVITY_TEXT.toolDuration(tool.durationMs)}</span>
                  </summary>
                  <div className="space-y-2 border-t border-zinc-200 dark:border-zinc-800 p-3">
                    <p className="break-words text-zinc-500 dark:text-zinc-400">{tool.inputSummary}</p>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-zinc-700 dark:text-zinc-300">
                      {tool.outputSummary}
                    </pre>
                  </div>
                </details>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
