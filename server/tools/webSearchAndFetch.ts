// Server-side live web search (local DDGS MCP metasearch), guarded page fetch, and ranked page-context extraction

import {
  WebContextResult, WebFetchResult, WebSearchResultItem,
  buildWebContextFromPages, evaluateWebSearchRelevance, normalizeWebSearchQuery, parseHtmlToReadableDocument, validateSafeWebUrl
} from '../../src/utils/webTools';
import { DEFAULT_MAX_REMOTE_RESPONSE_BYTES, readResponseTextWithLimit, safeFetchWithManualRedirects } from './safeWebFetch';
import { searchTextWithDdgs } from './ddgsMcpClient';
import { WEB_SEARCH_DEFAULTS } from '../../src/data/runtimeDefaults';
import { serverLogger } from '../config/logger';

export { readResponseTextWithLimit, safeFetchWithManualRedirects } from './safeWebFetch';

function canonicalizeSearchResultUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    for (const key of [...url.searchParams.keys()]) {
      const normalized = key.toLowerCase();
      if (
        normalized.startsWith('utm_') ||
        normalized === 'gclid' ||
        normalized === 'fbclid' ||
        normalized === '_guid_iss_'
      ) {
        url.searchParams.delete(key);
      }
    }
    url.hash = '';
    return url.toString();
  } catch {
    return rawUrl.trim();
  }
}

export async function performWebSearch(
  query: string,
  maxResults: number = 6
): Promise<WebSearchResultItem[]> {
  const cleanQuery = (query || '').trim().slice(0, 300);
  if (!cleanQuery) return [];
  const boundedMax = Math.max(1, Math.min(12, Number(maxResults) || 6));
  const providerQuery = normalizeWebSearchQuery(cleanQuery);
  const found = await searchTextWithDdgs(providerQuery, boundedMax);

  const seenUrls = new Set<string>();
  const candidates: Array<WebSearchResultItem & { relevance: number }> = [];
  for (const item of found) {
    const canonicalUrl = canonicalizeSearchResultUrl(item.href);
    const key = canonicalUrl.toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    const result = {
      id: `ddgs_${candidates.length}`,
      title: item.title,
      url: canonicalUrl,
      snippet: (item.body || item.title).slice(0, 650),
      source: 'ddgs',
      score: 0
    };
    const relevance = evaluateWebSearchRelevance(cleanQuery, result);
    candidates.push({ ...result, relevance });
    if (candidates.length >= boundedMax) break;
  }
  candidates.sort((a, b) => b.relevance - a.relevance);
  const relevant = candidates.filter((item) => item.relevance >= 0.28);
  const selected = relevant.length > 0 ? relevant : [];
  if (selected.length === 0 && candidates.length > 0) {
    const best = candidates[0];
    throw new Error(
      `Web search returned only off-topic results for "${cleanQuery}" ` +
      `(best match relevance ${Math.round(best.relevance * 100)}%: "${best.title}").`
    );
  }
  if (candidates.length !== selected.length) {
    serverLogger.warn('tool', 'Discarded off-topic DDGS search results.', {
      query: cleanQuery,
      returned: candidates.length,
      retained: selected.length
    });
  }
  return selected.map(({ relevance, ...result }, index) => ({
    ...result,
    score: Number(Math.max(0.01, relevance - index * 0.01).toFixed(3))
  }));
}

export async function performWebFetch(
  rawUrl: string,
  maxChars: number = 12000
): Promise<WebFetchResult> {
  const check = validateSafeWebUrl(rawUrl);
  if (!check.valid) {
    throw new Error(check.reason || 'Blocked unsafe URL in web_fetch.');
  }

  const { response: resp, finalUrl } = await safeFetchWithManualRedirects(
    check.normalizedUrl,
    {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8'
      },
      signal: AbortSignal.timeout(WEB_SEARCH_DEFAULTS.pageFetchTimeoutMs)
    }
  );

  const finalUrlCheck = validateSafeWebUrl(finalUrl);
  if (!finalUrlCheck.valid) {
    throw new Error(`Redirect target blocked by SSRF guard: ${finalUrlCheck.reason}`);
  }

  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} (${resp.statusText}) from ${finalUrlCheck.normalizedUrl}`);
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const rawBody = await readResponseTextWithLimit(resp, DEFAULT_MAX_REMOTE_RESPONSE_BYTES);

  if (contentType.includes('application/json')) {
    let formatted = rawBody;
    try {
      formatted = JSON.stringify(JSON.parse(rawBody), null, 2);
    } catch {
      // Keep raw string
    }
    const clipped = formatted.slice(0, maxChars);
    return {
      url: finalUrlCheck.normalizedUrl,
      title: `JSON Payload (${new URL(finalUrlCheck.normalizedUrl).hostname})`,
      description: 'Structured JSON response payload',
      content: clipped,
      headings: ['JSON Root'],
      links: [],
      wordCount: clipped.split(' ').filter(Boolean).length,
      charCount: clipped.length,
      fetchedAt: new Date().toISOString()
    };
  }

  return parseHtmlToReadableDocument(rawBody, finalUrlCheck.normalizedUrl, maxChars);
}

export async function performWebContext(params: {
  query: string;
  urls?: string[];
  topK?: number;
  searchResults?: WebSearchResultItem[];
}): Promise<WebContextResult> {
  const cleanQuery = (params.query || '').trim();
  const topK = Math.max(1, Math.min(8, Number(params.topK) || WEB_SEARCH_DEFAULTS.contextTopK));
  const explicitUrls = (params.urls || []).filter(Boolean).slice(0, 3);
  for (const targetUrl of explicitUrls) {
    const check = validateSafeWebUrl(targetUrl);
    if (!check.valid) {
      throw new Error(check.reason || 'Blocked unsafe URL in web_context.');
    }
  }
  const pages: Array<{ url: string; title: string; content: string }> = [];

  const explicitPages = await Promise.all(
    explicitUrls.map(async (targetUrl) => {
      const fetched = await performWebFetch(targetUrl, WEB_SEARCH_DEFAULTS.pageFetchChars);
      return {
        url: fetched.url,
        title: fetched.title,
        content: fetched.content
      };
    })
  );
  pages.push(...explicitPages);

  if (pages.length === 0) {
    const searchItems = params.searchResults ?? await performWebSearch(cleanQuery, WEB_SEARCH_DEFAULTS.searchResults);
    const discovered = await Promise.all(searchItems.map(async (item, index) => {
      if (index < WEB_SEARCH_DEFAULTS.pagesToRead) {
        try {
          const fetched = await performWebFetch(item.url, WEB_SEARCH_DEFAULTS.pageFetchChars);

          if (fetched.content.trim()) return { url: fetched.url, title: fetched.title, content: fetched.content };
        } catch {
          // A search snippet can still provide context when the page cannot be fetched.
        }
      }
      return { url: item.url, title: item.title, content: `Search snippet: ${item.snippet}` };
    }));
    pages.push(...discovered);
  }

  return buildWebContextFromPages(cleanQuery, pages, topK);
}