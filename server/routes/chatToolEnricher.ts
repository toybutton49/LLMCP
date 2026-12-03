import type { LocalDatabaseSchema } from '../db/localDatabase';
import { MEMORY_PROBE_DEFAULTS, WEB_SEARCH_DEFAULTS } from '../../src/data/runtimeDefaults';
import { MEMORY_PROBE_TOOL_NAME } from '../../src/tools/memoryProbeSystemTool';
import {
  performWebSearch,
  performWebFetch,
  performWebContext
} from '../tools/webSearchAndFetch';
import { invokeToolCallByName } from '../../src/tools';
import { getSysContextMetadata } from '../../src/tools/plugins/systemContextTool';
import { detectWebGroundingNeed, extractUrlsFromText, queryWantsLiveMeasurement } from '../../src/utils/webTools';
import { probeWorkspaceMemory } from '../llamacpp/octoMemoryRetrieval';
import { APP_ENV } from '../config/env';

export { extractInlineGgufToolCalls as extractInlineModelToolCalls } from './chatToolDetector';

export interface ChatWebGroundingRequest {
  query: string;
  retrievedAt: string;
  timezone: string;
}

function previousUserPrompt(prompt: string, history: Array<{ role: string; content: string }>): string {
  const current = prompt.trim();
  let skippedCurrent = false;
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if (item.role !== 'user' || typeof item.content !== 'string') continue;
    const text = item.content.trim();
    if (!skippedCurrent && text === current) {
      skippedCurrent = true;
      continue;
    }
    if (text) return text;
  }
  return '';
}

/** Rewrites a referential follow-up ("what about there now?") so it carries the earlier subject. */
export function resolveFollowUpSearchQuery(
  prompt: string,
  history: Array<{ role: string; content: string }>
): string {
  const words = prompt.toLowerCase().split(' ').map((w) => w.split('').filter((ch) =>
    (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '\'').join('')).filter(Boolean);
  const referential = new Set<string>(WEB_SEARCH_DEFAULTS.referentialTerms);
  if (!words.some((w) => referential.has(w))) return prompt;
  const previous = previousUserPrompt(prompt, history);
  if (!previous) return prompt;
  const stop = new Set<string>([...WEB_SEARCH_DEFAULTS.followUpStopWords, ...referential]);
  const keep = (text: string) => text.toLowerCase().split(' ').map((w) => w.split('').filter((ch) =>
    (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')).join('')).filter((w) => w && !stop.has(w));
  const currentTerms = keep(prompt);
  const subjectTerms = keep(previous).filter((w) => !currentTerms.includes(w));
  return [...currentTerms, ...subjectTerms].join(' ').slice(0, WEB_SEARCH_DEFAULTS.maxQueryChars) || prompt;
}

export function prepareChatWebGroundingRequest(
  prompt: string,
  history: Array<{ role: string; content: string }>,
  now: Date
): ChatWebGroundingRequest | null {
  if (!prompt) return null;
  const decision = detectWebGroundingNeed(prompt, history);
  const clock = getSysContextMetadata(now);
  const suggested = decision.suggestedQuery || prompt;
  const baseQuery = decision.reason === 'url_reference' || decision.reason === 'correction'
    ? suggested
    : resolveFollowUpSearchQuery(suggested, history);
  const queryLower = baseQuery.toLowerCase();
  // A live reading is always "now"; a date or timezone in the query pulls in archives or other cities.
  const needsDateAnchor = decision.reason !== 'url_reference' && !queryWantsLiveMeasurement(baseQuery) && (
    decision.reason === 'factual_inquiry' ||
    decision.reason === 'correction' ||
    WEB_SEARCH_DEFAULTS.relativeTimeTerms.some((term) => queryLower.includes(term)));
  return {
    query: needsDateAnchor ? `${baseQuery} ${clock.sys_date}` : baseQuery,
    retrievedAt: clock.iso_timestamp,
    timezone: clock.timezone
  };
}

export async function executeChatWebGrounding(
  request: ChatWebGroundingRequest,
  runGrounding: typeof performBuiltInWebGrounding = performBuiltInWebGrounding
) {
  const grounding = await runGrounding(request.query);
  if (!grounding || grounding.passages.length === 0) return null;
  return {
    pluginId: 'web_search',
    pluginName: `Live Web Grounding (${grounding.passages.length} sources)`,
    inputSummary: `Query: "${grounding.searchQuery.slice(0, 80)}"`,
    query: grounding.searchQuery,
    outputSummary: `Retrieved at ${request.retrievedAt} (${request.timezone}).\n${grounding.formattedContext}`,
    durationMs: grounding.durationMs
  };
}

/**
 * Executes built-in live web grounding (search + top page fetch + passage ranking).
 */
export async function performBuiltInWebGrounding(input: string | {
  query: string;
  reason?: string;
}): Promise<{
  pluginId: 'web_search';
  outputSummary: string;
  searchQuery: string;
  formattedContext: string;
  passages: Array<{ id: string; title: string; url: string; excerpt: string; score: number }>;
  durationMs: number;
} | null> {
  const start = performance.now();
  try {
    const query = typeof input === 'string' ? input : input.query;
    const context = await performWebContext({
      query,
      urls: extractUrlsFromText(query),
      topK: 4
    });
    if (!context.passages || context.passages.length === 0) {
      throw new Error('No web passages were available for verification.');
    }

    const formattedLines = context.passages.map(
      (p, i) =>
        `[Web Source ${i + 1}: "${p.title}" (${p.url}) · relevance ${(p.relevanceScore * 100).toFixed(0)}%]\n${p.excerpt}`
    );

    return {
      pluginId: 'web_search',
      outputSummary: formattedLines.join('\n\n'),
      searchQuery: context.query,
      formattedContext: formattedLines.join('\n\n'),
      passages: context.passages.map((p) => ({
        id: p.id,
        title: p.title,
        url: p.url,
        excerpt: p.excerpt,
        score: p.relevanceScore
      })),
      durationMs: Math.max(1, Math.round(performance.now() - start))
    };
  } catch (error) {
    throw new Error(`Built-in web grounding failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

export function parseToolArgsObject(rawArgs: string): Record<string, unknown> {
  if (!rawArgs || !rawArgs.trim()) throw new Error('Model tool arguments must contain a JSON object.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArgs);
  } catch (error) {
    throw new Error(`Model tool arguments must be valid JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Model tool arguments must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

export interface MemoryProbeStats {
  query: string;
  scope: string;
  requestedScope?: string;
  searchedRecords: number;
  totalIndexedRecords: number;
  hits: number;
  /** Handles the model saw (M1, M2...) mapped back to each record's cUID. */
  references: Array<{ handle: string; cuid: string; title: string }>;
}

export function describeMemoryProbeStatus(stats: MemoryProbeStats): string {
  const widened = stats.requestedScope ? `, widened from ${stats.requestedScope}` : '';
  const searched = `for "${stats.query}" searched ${stats.searchedRecords} of ${stats.totalIndexedRecords} records (scope ${stats.scope}${widened})`;
  return stats.hits > 0
    ? `Memory probe ${searched} and matched ${stats.hits} relevant record(s).`
    : `Memory probe ${searched}; no records met the retrieval threshold.`;
}

/**
 * Executes a model-requested tool call on the server, including async web tools.
 */
export async function executeModelToolCallOnServer(
  toolName: string,
  args: Record<string, unknown>,
  localDb: LocalDatabaseSchema,
  runMemoryProbe: typeof probeWorkspaceMemory = probeWorkspaceMemory,
  options: { memoryProbeMaxTokens?: number; currentSessionId?: string; activeMessageIds?: string[]; nextMemoryHandle?: number } = {}
): Promise<{
  pluginId: string;
  pluginName: string;
  inputSummary: string;
  query?: string;
  outputSummary: string;
  durationMs: number;
  memoryProbe?: MemoryProbeStats;
}> {
  const start = performance.now();
  const normalizedName = String(toolName || '').trim().toLowerCase();

  if (normalizedName === MEMORY_PROBE_TOOL_NAME) {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const scope = args.scope === undefined ? 'all' : args.scope;
    if (!query) throw new Error('memory_probe requires a nonempty query.');
    if (scope !== 'all' && scope !== 'memories' && scope !== 'conversations') {
      throw new Error('memory_probe scope must be all, memories, or conversations.');
    }
    const requestedTopK = Number(args.topK);
    const topK = Number.isFinite(requestedTopK)
      ? Math.max(1, Math.min(MEMORY_PROBE_DEFAULTS.maxTopK, Math.round(requestedTopK)))
      : MEMORY_PROBE_DEFAULTS.topK;
    const probeOptions = {
      query,
      topK,
      minCosineScore: localDb.memoryEmbeddingConfig.minScore,
      hybridDenseWeight: localDb.memoryEmbeddingConfig.hybridDenseWeight,
      maxTokens: Math.max(1, Math.min(APP_ENV.memoryProbeMaxTokens, options.memoryProbeMaxTokens ?? APP_ENV.memoryProbeMaxTokens)),
      handleStart: options.nextMemoryHandle ?? 1,
      // Turns still in the hot window are already in the model's context; the probe returns archived memory instead.
      ...(options.currentSessionId ? { currentSessionId: options.currentSessionId, activeMessageIds: options.activeMessageIds } : {})
    };
    let result = await runMemoryProbe(localDb, { ...probeOptions, scope: scope === 'all' ? 'memory_context' : scope });
    let effectiveScope: string = scope;
    let scopeNote = '';
    // A narrowed scope that misses would hide archived chat turns from the model, so search all memory instead.
    if (scope !== 'all' && result.hits.length === 0) {
      const narrowSearched = result.searchedRecords;
      result = await runMemoryProbe(localDb, { ...probeOptions, scope: 'memory_context' });
      effectiveScope = 'all';
      scopeNote = ` Scope "${scope}" matched nothing in ${narrowSearched} record(s), so the probe widened to scope "all".`;
    }
    const liveTurnCount = options.currentSessionId ? options.activeMessageIds?.length ?? 0 : 0;
    const liveNote = liveTurnCount > 0
      ? ` The ${liveTurnCount} turn(s) from the current conversation are not searched because they are already in your context; answer from them directly when they hold the fact.`
      : '';
    const followUpNote = result.hits.length > 0
      ? ' The records below are the retrieved evidence. Synthesize the requested answer now; do not call memory_probe again unless every returned record is unrelated.'
      : '';
    return {
      pluginId: MEMORY_PROBE_TOOL_NAME,
      pluginName: 'Memory Probe',
      inputSummary: `Nomic memory retrieval: "${query.slice(0, 80)}" (scope=${scope}, topK=${topK})`,
      outputSummary: `Model: ${result.model} (${result.dimensions} dimensions).${scopeNote} Searched ${result.searchedRecords} of ${result.totalIndexedRecords} stored records in scope "${effectiveScope}" in ${result.durationMs}ms; matched ${result.hits.length} hit(s).${liveNote}${followUpNote} Each record below is labeled with a handle (M1, M2...); cite records by handle.\n\n${result.formattedContext || (result.hits.length ? 'Matching records could not fit in the available context budget.' : 'No records met the configured retrieval threshold.')}`,
      durationMs: Math.max(1, Math.round(performance.now() - start)),
      memoryProbe: {
        query,
        scope: effectiveScope,
        ...(effectiveScope !== scope ? { requestedScope: String(scope) } : {}),
        searchedRecords: result.searchedRecords,
        totalIndexedRecords: result.totalIndexedRecords,
        hits: result.hits.length,
        references: result.references.map(({ handle, cuid, title }) => ({ handle, cuid, title }))
      }
    };
  }

  try {
    if (
      normalizedName === 'web_search' ||
      normalizedName === 'web_fetch' ||
      normalizedName === 'web_context' ||
      normalizedName === 'live_search'
    ) {
      const mode = String(
        args.mode || (normalizedName === 'live_search' ? 'search' : normalizedName)
      ).toLowerCase();
      const urlArg = String(args.url || '').trim();
      const queryArg = String(args.query || args.input || args.prompt || '').trim();
      const queryUrls = extractUrlsFromText(queryArg);
      const lowerQuery = queryArg.toLowerCase();
      const requestsDirectFetch =
        lowerQuery.startsWith('fetch ') ||
        lowerQuery.startsWith('open ') ||
        lowerQuery.startsWith('read ') ||
        lowerQuery.startsWith('visit ');
      const queryAsUrl = queryUrls.length === 1 && (queryArg === queryUrls[0] || requestsDirectFetch)
        ? queryUrls[0]
        : '';

      if ((mode.includes('fetch') || urlArg.startsWith('http') || Boolean(queryAsUrl)) && (urlArg || queryAsUrl)) {
        const fetched = await performWebFetch(
          urlArg || queryAsUrl,
          Number(args.maxChars) || WEB_SEARCH_DEFAULTS.pageFetchChars
        );
        return {
          pluginId: 'web_search',
          pluginName: 'Live Web Search & Reader',
          inputSummary: `URL: ${fetched.url}`,
          outputSummary: `Title: "${fetched.title}" (${fetched.wordCount} words)\n\n${fetched.content}`,
          durationMs: Math.max(1, Math.round(performance.now() - start))
        };
      }

      if (mode.includes('search') && !mode.includes('context')) {
        if (!queryArg) throw new Error('A search query is required.');
        const results = await performWebSearch(
          queryArg,
          Number(args.maxResults) || WEB_SEARCH_DEFAULTS.searchResults
        );
        const formatted = results
          .map(
            (r, i) =>
              `${i + 1}. ${r.title} (${r.url}) [${r.source}]\n   ${r.snippet}`
          )
          .join('\n\n');
        // Snippets rarely carry the actual answer, so the top result pages are read as well.
        const pages = results.length > 0
          ? await performWebContext({ query: queryArg, searchResults: results })
          : null;
        const excerpts = pages && pages.passages.length > 0
          ? `\n\nPage excerpts:\n${pages.synthesizedSummary}`
          : '';
        return {
          pluginId: 'web_search',
          pluginName: 'Live Web Search & Reader',
          inputSummary: `Search: "${queryArg}"`,
          query: queryArg,
          outputSummary: formatted ? `${formatted}${excerpts}` : 'No results returned.',
          durationMs: Math.max(1, Math.round(performance.now() - start))
        };
      }

      if (!queryArg) throw new Error('A context query is required.');
      const ctx = await performWebContext({
        query: queryArg,
        topK: Number(args.maxResults) || 4
      });
      return {
        pluginId: 'web_search',
        pluginName: 'Live Web Search & Reader',
        inputSummary: `Web Context: "${ctx.query}"`,
        outputSummary: ctx.synthesizedSummary,
        durationMs: Math.max(1, Math.round(performance.now() - start))
      };
    }

  } catch (err) {
    return {
      pluginId: normalizedName || 'tool',
      pluginName: toolName,
      inputSummary: JSON.stringify(args).slice(0, 100),
      outputSummary: `Tool execution error: ${err instanceof Error ? err.message : String(err)}`,
      durationMs: Math.max(1, Math.round(performance.now() - start))
    };
  }

  return invokeToolCallByName(toolName, args, {
    memories: localDb.memories,
    messagesBySession: localDb.messagesBySession,
    sessions: localDb.sessions,
    providerId: 'llamacpp'
  });
}
