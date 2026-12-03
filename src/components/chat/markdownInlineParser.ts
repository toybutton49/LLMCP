import React from 'react';

export function stripOuterBoldMarkers(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 4 && trimmed.startsWith('**') && trimmed.endsWith('**')) {
    const inner = trimmed.slice(2, -2).trim();
    if (!inner.includes('**')) {
      return inner;
    }
  }
  return trimmed;
}

function hasUnsafeUrlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 32 || code === 127 || value[i] === '\\') {
      return true;
    }
  }
  return false;
}

/**
 * Validates Markdown link targets without regex: allows same-origin relative paths
 * (blocking protocol-relative `//host`), fragments (`#...`), and explicit `http(s)://` URLs.
 */
export function isSafeMarkdownHref(rawHref: string): string | null {
  const trimmed = String(rawHref || '').trim();
  if (!trimmed || hasUnsafeUrlChars(trimmed)) {
    return null;
  }
  if (trimmed.startsWith('//')) {
    return null;
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) {
    return trimmed;
  }
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('https://') && !lower.startsWith('http://')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

function isExternalHttpHref(href: string): boolean {
  const lower = href.toLowerCase();
  return lower.startsWith('https://') || lower.startsWith('http://');
}

function isCitationBracketLabel(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length < 2 || trimmed.length > 52) return false;
  if (trimmed.includes('\n') || trimmed.includes('[') || trimmed.includes(']')) return false;
  const lower = trimmed.toLowerCase();
  if (lower[0] === 'm') return lower.slice(1).split('').every((ch) => ch >= '0' && ch <= '9');
  if (lower.startsWith('source ')) return lower.slice(7).split('').every((ch) => ch >= '0' && ch <= '9');
  if (lower.startsWith('web source ')) return lower.slice(11).split('').every((ch) => ch >= '0' && ch <= '9');
  return false;
}

export function renderInlineTokens(text: string): React.ReactNode[] {
  let normalized = '';
  for (let index = 0; index < text.length;) {
    if (text.startsWith('\\text{', index)) {
      const end = text.indexOf('}', index + 6);
      if (end !== -1) {
        normalized += text.slice(index + 6, end);
        index = end + 1;
        continue;
      }
    }
    if (text.startsWith('\\times', index)) {
      normalized += '×';
      index += 6;
      continue;
    }
    if (text.startsWith('\\cdot', index)) {
      normalized += '·';
      index += 5;
      continue;
    }
    if (text.startsWith('\\left', index) || text.startsWith('\\right', index)) {
      index += text[index + 1] === 'l' ? 5 : 6;
      continue;
    }
    normalized += text[index];
    index++;
  }
  text = normalized;
  const nodes: React.ReactNode[] = [];
  let i = 0;
  let plainStart = 0;
  let keyCounter = 0;
  const flushPlain = (end: number) => {
    if (end > plainStart) {
      nodes.push(React.createElement('span', { key: keyCounter++ }, text.slice(plainStart, end)));
    }
  };

  while (i < text.length) {
    if (text.startsWith('$$', i)) {
      const closeBlock = text.indexOf('$$', i + 2);
      if (closeBlock !== -1) {
        flushPlain(i);
        nodes.push(React.createElement('span', {
          key: keyCounter++,
          className: 'font-mono text-zinc-900 dark:text-stone-100'
        }, renderInlineTokens(text.slice(i + 2, closeBlock).trim())));
        i = closeBlock + 2;
        plainStart = i;
        continue;
      }
    }

    if (text[i] === '$') {
      const closeInline = text.indexOf('$', i + 1);
      if (closeInline !== -1) {
        const math = text.slice(i + 1, closeInline).trim();
        const looksLikeMath =
          math.length <= 120 &&
          (math.includes('=') || math.includes('+') || math.includes(' - ') ||
            math.includes('×') || math.includes('\\times') || math.includes('\\cdot') ||
            (math.split('').every((ch) => (ch >= '0' && ch <= '9') || ch === ' ')));
        if (looksLikeMath) {
          flushPlain(i);
          nodes.push(React.createElement('span', {
            key: keyCounter++,
            className: 'font-mono text-zinc-900 dark:text-stone-100'
          }, renderInlineTokens(math)));
          i = closeInline + 1;
          plainStart = i;
          continue;
        }
      }
    }

    if (
      text[i] === '\\' &&
      i + 1 < text.length &&
      '\\$[]*`()_'.includes(text[i + 1])
    ) {
      flushPlain(i);
      nodes.push(React.createElement('span', { key: keyCounter++ }, text[i + 1]));
      i += 2;
      plainStart = i;
      continue;
    }

    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1) {
        flushPlain(i);
        nodes.push(React.createElement('code', {
          key: keyCounter++,
          className: 'px-1.5 py-0.5 mx-0.5 text-[0.75rem] font-mono rounded-md bg-stone-200/75 dark:bg-zinc-800/90 text-accent border border-stone-300/70 dark:border-zinc-700/70'
        }, text.slice(i + 1, closeTick)));
        i = closeTick + 1;
        plainStart = i;
        continue;
      }
    }

    if (text[i] === '*' && i + 1 < text.length && text[i + 1] === '*') {
      const closeBold = text.indexOf('**', i + 2);
      if (closeBold !== -1) {
        flushPlain(i);
        nodes.push(React.createElement('strong', {
          key: keyCounter++,
          className: 'font-semibold text-zinc-950 dark:text-stone-100'
        }, renderInlineTokens(text.slice(i + 2, closeBold))));
        i = closeBold + 2;
        plainStart = i;
        continue;
      }
    }

    if (text[i] === '*' && i + 1 < text.length && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      let searchFrom = i + 1;
      let closeItalic = -1;
      while (searchFrom < text.length) {
        const candidate = text.indexOf('*', searchFrom);
        if (candidate === -1) break;
        if (candidate + 1 < text.length && text[candidate + 1] === '*') {
          searchFrom = candidate + 2;
          continue;
        }
        if (text[candidate - 1] !== ' ') {
          closeItalic = candidate;
          break;
        }
        searchFrom = candidate + 1;
      }
      if (closeItalic !== -1) {
        flushPlain(i);
        nodes.push(React.createElement('em', {
          key: keyCounter++,
          className: 'italic text-zinc-800 dark:text-stone-200'
        }, renderInlineTokens(text.slice(i + 1, closeItalic))));
        i = closeItalic + 1;
        plainStart = i;
        continue;
      }
    }

    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1) {
        const label = text.slice(i + 1, closeBracket);
        if (closeBracket + 1 < text.length && text[closeBracket + 1] === '(') {
          const closeParen = text.indexOf(')', closeBracket + 2);
          if (closeParen !== -1) {
            flushPlain(i);
            const rawHref = text.slice(closeBracket + 2, closeParen).trim();
            const safeHref = isSafeMarkdownHref(rawHref);
            const href = safeHref || '#';
            const external = safeHref !== null && isExternalHttpHref(safeHref);
            nodes.push(React.createElement('a', {
              key: keyCounter++,
              href,
              target: external ? '_blank' : undefined,
              rel: external ? 'noopener noreferrer' : undefined,
              className: 'text-accent underline decoration-current/40 underline-offset-2 hover:opacity-80 font-medium transition-opacity'
            }, label || href));
            i = closeParen + 1;
            plainStart = i;
            continue;
          }
        } else if (isCitationBracketLabel(label)) {
          flushPlain(i);
          nodes.push(React.createElement('span', {
            key: keyCounter++,
            className: 'inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded text-[0.75rem] font-mono font-medium bg-stone-200/75 dark:bg-zinc-800/85 text-zinc-700 dark:text-zinc-300 border border-stone-300/70 dark:border-zinc-700/80 align-baseline leading-none'
          }, label.trim()));
          i = closeBracket + 1;
          plainStart = i;
          continue;
        }
      }
    }

    const sliceLower = text.slice(i, i + 8).toLowerCase();
    const isHttps = sliceLower === 'https://';
    const isHttp = !isHttps && sliceLower.startsWith('http://');
    if (
      (isHttps || isHttp) &&
      (i === 0 || text[i - 1] === ' ' || text[i - 1] === '(' || text[i - 1] === '\n')
    ) {
      let urlEnd = i + (isHttps ? 8 : 7);
      while (urlEnd < text.length && !' \n)]"\''.includes(text[urlEnd])) {
        urlEnd++;
      }
      const rawUrl = text.slice(i, urlEnd);
      const safeUrl = isSafeMarkdownHref(rawUrl);
      if (safeUrl) {
        flushPlain(i);
        nodes.push(React.createElement('a', {
          key: keyCounter++,
          href: safeUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          className: 'text-accent underline decoration-current/40 underline-offset-2 hover:opacity-80 font-mono text-[0.71875rem] transition-opacity'
        }, rawUrl));
        i = urlEnd;
        plainStart = i;
        continue;
      }
    }

    i++;
  }

  flushPlain(text.length);
  return nodes;
}
