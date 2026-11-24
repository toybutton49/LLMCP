import { parseHtmlToReadableDocument, validateSafeWebUrl } from '../../src/utils/webTools';
import { stripHtmlTagsScanner } from '../../src/utils/structuredParsers';
import { readResponseTextWithLimit, safeFetchWithManualRedirects } from './safeWebFetch';
import { WEB_SEARCH_DEFAULTS } from '../../src/data/runtimeDefaults';

export async function searchDuckDuckGo(query: string, limit: number) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const { response } = await safeFetchWithManualRedirects(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(WEB_SEARCH_DEFAULTS.duckDuckGoTimeoutMs)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await readResponseTextWithLimit(response);
  if (html.includes('anomaly-modal') || html.includes('challenge-form')) {
    throw new Error('Search provider requires a challenge.');
  }
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  let cursor = 0;
  while (results.length < limit) {
    const marker = html.indexOf('result__a', cursor);
    if (marker < 0) break;
    const start = html.lastIndexOf('<a ', marker);
    const close = html.indexOf('</a>', marker);
    if (start < cursor || close < 0) break;
    const next = html.indexOf('result__a', close);
    const end = next < 0 ? html.length : html.lastIndexOf('<a ', next);
    const anchor = parseHtmlToReadableDocument(html.slice(start, close + 4), url).links[0];
    cursor = close + 4;
    if (!anchor) continue;
    let target: string;
    try {
      const link = new URL(anchor.href.replaceAll('&amp;', '&'));
      target = link.hostname.endsWith('duckduckgo.com')
        ? link.searchParams.get('uddg') || ''
        : link.toString();
    } catch {
      continue;
    }
    const checked = validateSafeWebUrl(target);
    if (!checked.valid) continue;
    const snippetMarker = html.indexOf('result__snippet', close);
    let snippet = anchor.text;
    if (snippetMarker >= 0 && snippetMarker < end) {
      const snippetStart = html.indexOf('>', snippetMarker);
      const snippetEnd = html.indexOf('</a>', snippetStart);
      if (snippetStart >= 0 && snippetEnd >= 0 && snippetEnd <= end) {
        snippet = stripHtmlTagsScanner(html.slice(snippetStart + 1, snippetEnd)) || snippet;
      }
    }
    results.push({ title: anchor.text, url: checked.normalizedUrl, snippet: snippet.slice(0, 650) });
  }
  if (!results.length && !html.includes('No results found')) {
    throw new Error('Search provider returned an unrecognized page.');
  }
  return results;
}
