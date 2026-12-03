// Source Verification, Fact Grounding Classification, and Citation Extraction Engine
import { WorkspaceMessage } from '../data/seedData';
import { extractUrlsFromText } from './webTools';

export type FactGroundingLevel =
  | 'web_context'
  | 'system_context'
  | 'model_links'
  | 'parametric_model';

export interface ParsedSourceItem {
  id: string;
  title: string;
  url?: string;
  domain?: string;
  excerpt: string;
  score?: number;
  sourceKind: 'web' | 'system' | 'reference';
  timestamp?: string;
}

export interface FactGroundingAnalysis {
  level: FactGroundingLevel;
  levelLabel: string;
  levelDescription: string;
  badgeVariant: 'emerald' | 'purple' | 'zinc';
  sources: ParsedSourceItem[];
  hasSources: boolean;
  citationCount: number;
}

function extractDomainFromUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  let cleaned = rawUrl.trim();
  const httpPrefix = 'http://';
  const httpsPrefix = 'https://';
  if (cleaned.startsWith(httpsPrefix)) {
    cleaned = cleaned.slice(httpsPrefix.length);
  } else if (cleaned.startsWith(httpPrefix)) {
    cleaned = cleaned.slice(httpPrefix.length);
  }
  const slashIdx = cleaned.indexOf('/');
  const colonIdx = cleaned.indexOf(':');
  let domainEnd = cleaned.length;
  if (slashIdx !== -1 && colonIdx !== -1) {
    domainEnd = Math.min(slashIdx, colonIdx);
  } else if (slashIdx !== -1) {
    domainEnd = slashIdx;
  } else if (colonIdx !== -1) {
    domainEnd = colonIdx;
  }
  return cleaned.slice(0, domainEnd).toLowerCase();
}

/** Web tool runs are disclosed through the sources footer rather than as a separate tool badge. */
export function isWebToolInvocation(tool: { pluginId: string; pluginName: string }): boolean {
  return tool.pluginId === 'web_search' ||
    tool.pluginId === 'web_fetch' ||
    tool.pluginId === 'web_context' ||
    tool.pluginName.toLowerCase().includes('web');
}

function parseWebToolSources(
  toolInvocations: NonNullable<WorkspaceMessage['toolInvocations']>
): ParsedSourceItem[] {
  const items: ParsedSourceItem[] = [];
  const seenUrls = new Set<string>();
  let sourceCounter = 0;

  for (const tool of toolInvocations) {
    if (!isWebToolInvocation(tool)) continue;
    const directUrl = tool.inputSummary.startsWith('URL: ')
      ? extractUrlsFromText(tool.inputSummary)[0]
      : undefined;
    if (directUrl && !seenUrls.has(directUrl)) {
      const titleLine = tool.outputSummary.split('\n').find((line) => line.trim().startsWith('Title:'));
      const title = titleLine ? titleLine.slice(titleLine.indexOf(':') + 1).trim() : tool.inputSummary;
      seenUrls.add(directUrl);
      sourceCounter++;
      items.push({
        id: `web_src_${sourceCounter}`,
        title,
        url: directUrl,
        domain: extractDomainFromUrl(directUrl),
        excerpt: tool.outputSummary.slice(0, 600),
        sourceKind: 'web'
      });
      continue;
    }

    const beforeToolItems = items.length;
    const blocks = tool.outputSummary.split('\n\n');
    for (const block of blocks) {
      const trimmedBlock = block.trim();
      if (!trimmedBlock) continue;
      const blockUrls = extractUrlsFromText(trimmedBlock);
      const firstUrl = blockUrls.length > 0 ? blockUrls[0] : undefined;
      if (firstUrl && seenUrls.has(firstUrl)) continue;
      const domain = firstUrl ? extractDomainFromUrl(firstUrl) : undefined;

      const lines = trimmedBlock.split('\n').map((l) => l.trim()).filter(Boolean);
      let title = lines[0] || 'Live Web Source';
      if (title.startsWith('[') && title.includes(']')) {
        const closeIdx = title.indexOf(']');
        const tag = title.slice(1, closeIdx).trim();
        const afterTag = title.slice(closeIdx + 1).trim();
        title = afterTag || tag || title;
      }

      sourceCounter++;
      items.push({
        id: `web_src_${sourceCounter}`,
        title,
        url: firstUrl,
        domain,
        excerpt: lines.slice(1).join(' ') || trimmedBlock,
        sourceKind: 'web'
      });
      if (firstUrl) seenUrls.add(firstUrl);
    }

    if (items.length === beforeToolItems && (tool.inputSummary || tool.outputSummary)) {
      const urls = extractUrlsFromText(`${tool.inputSummary} ${tool.outputSummary}`);
      const firstUrl = urls.length > 0 ? urls[0] : undefined;
      if (firstUrl && seenUrls.has(firstUrl)) continue;
      sourceCounter++;
      items.push({
        id: `web_src_${sourceCounter}`,
        title: tool.inputSummary || 'Live Web Intelligence',
        url: firstUrl,
        domain: firstUrl ? extractDomainFromUrl(firstUrl) : undefined,
        excerpt: tool.outputSummary.slice(0, 400),
        sourceKind: 'web'
      });
      if (firstUrl) seenUrls.add(firstUrl);
    }
  }

  return items;
}

function extractInlineTextCitations(content: string): ParsedSourceItem[] {
  const items: ParsedSourceItem[] = [];
  if (!content) return items;
  const urls = extractUrlsFromText(content);
  let counter = 0;
  for (const url of urls) {
    counter++;
    const domain = extractDomainFromUrl(url);
    items.push({
      id: `inline_url_${counter}`,
      title: domain ? `Source: ${domain}` : 'Online Reference',
      url,
      domain,
      excerpt: url,
      sourceKind: 'reference'
    });
  }
  return items;
}

export function analyzeMessageFactGrounding(msg: WorkspaceMessage): FactGroundingAnalysis {
  const sources: ParsedSourceItem[] = [];
  let sourceCounter = 0;

  if (Array.isArray(msg.toolInvocations) && msg.toolInvocations.length > 0) {
    const webSources = parseWebToolSources(msg.toolInvocations);
    sources.push(...webSources);

    for (const tool of msg.toolInvocations) {
      if (tool.pluginId === 'sys_context' || tool.pluginId === 'system_context') {
        sourceCounter++;
        sources.push({
          id: `sys_src_${sourceCounter}`,
          title: 'System Environment & Clock Context',
          excerpt: tool.outputSummary.slice(0, 300),
          sourceKind: 'system'
        });
      } else if (tool.pluginId === 'precision_calculator') {
        sourceCounter++;
        sources.push({
          id: `calc_src_${sourceCounter}`,
          title: 'Deterministic Calculator Result',
          excerpt: tool.outputSummary.slice(0, 300),
          sourceKind: 'system'
        });
      }
    }
  }

  if (sources.length === 0 && msg.content) {
    const inlineCitations = extractInlineTextCitations(msg.content);
    sources.push(...inlineCitations);
  }

  const hasWeb = sources.some((s) => s.sourceKind === 'web');
  const hasSystem = sources.some((s) => s.sourceKind === 'system');

  if (hasWeb) {
    return {
      level: 'web_context',
      levelLabel: 'Web Tool Context',
      levelDescription: 'Web tool output was available for this response. It does not independently verify the answer.',
      badgeVariant: 'emerald',
      sources,
      hasSources: true,
      citationCount: sources.length
    };
  }

  if (hasSystem) {
    return {
      level: 'system_context',
      levelLabel: 'System Tool Context',
      levelDescription: 'System or calculator tool output was available for this response. Check it against the answer.',
      badgeVariant: 'purple',
      sources,
      hasSources: true,
      citationCount: sources.length
    };
  }

  if (sources.length > 0) {
    return {
      level: 'model_links',
      levelLabel: 'Model-Provided Links',
      levelDescription: 'These links appeared in the model response and have not been independently checked.',
      badgeVariant: 'zinc',
      sources,
      hasSources: true,
      citationCount: sources.length
    };
  }

  return {
    level: 'parametric_model',
    levelLabel: 'Model Response',
    levelDescription: 'No source or tool output is recorded for this response. Check important claims independently.',
    badgeVariant: 'zinc',
    sources: [],
    hasSources: false,
    citationCount: 0
  };
}
