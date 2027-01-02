import React from 'react';

export type HighlightKind = 'plain' | 'comment' | 'string' | 'number' | 'keyword';

export interface HighlightToken {
  text: string;
  kind: HighlightKind;
}

interface LangRules {
  lineComments: string[];
  blockOpen: string;
  blockClose: string;
  htmlComments: boolean;
  quotes: string[];
  tripleQuotes: boolean;
  pyStringPrefix: boolean;
  hashNeedsBoundary: boolean;
  keywords: Record<string, true>;
  identDollar: boolean;
  htmlTags: boolean;
  cssAtRules: boolean;
  mdMarkup: boolean;
}

function keywordTable(words: string): Record<string, true> {
  const table: Record<string, true> = {};
  let start = 0;
  for (let i = 0; i <= words.length; i++) {
    if (i === words.length || words[i] === ' ') {
      if (i > start) table[words.slice(start, i)] = true;
      start = i + 1;
    }
  }
  return table;
}

const JS_KEYWORDS = keywordTable(
  'as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of package private protected public return set static super switch this throw true try type typeof undefined var void while with yield keyof infer readonly satisfies namespace declare module override unknown never any boolean number string object symbol bigint abstract'
);

const PY_KEYWORDS = keywordTable(
  'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'
);

const JSON_KEYWORDS = keywordTable('true false null');

const BASH_KEYWORDS = keywordTable(
  'if then else elif fi for while until do done case esac in function return exit export local readonly unset shift source alias echo cd pwd set'
);

const CSS_KEYWORDS = keywordTable(
  'important inherit initial unset none auto solid dashed dotted relative absolute fixed sticky block inline flex grid'
);

const EMPTY_KEYWORDS: Record<string, true> = {};

function isAsciiAlpha(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isAsciiDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isHexDigit(ch: string): boolean {
  return isAsciiDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function isIdentStart(ch: string, identDollar: boolean): boolean {
  return isAsciiAlpha(ch) || ch === '_' || (identDollar && ch === '$');
}

function isIdentPart(ch: string, identDollar: boolean): boolean {
  return isIdentStart(ch, identDollar) || isAsciiDigit(ch);
}

function isSpaceOrTab(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

function isLineBreak(ch: string): boolean {
  return ch === '\n' || ch === '\r';
}

function startsWithAt(code: string, index: number, piece: string): boolean {
  if (!piece || index + piece.length > code.length) return false;
  for (let i = 0; i < piece.length; i++) {
    if (code[index + i] !== piece[i]) return false;
  }
  return true;
}

function firstLangToken(lang: string): string {
  const trimmed = lang.trim().toLowerCase();
  let end = 0;
  while (end < trimmed.length) {
    const ch = trimmed[end];
    if (ch === ' ' || ch === '\t' || ch === ':' || ch === '{' || ch === ',') break;
    end++;
  }
  return trimmed.slice(0, end);
}

function normalizeLang(lang: string): string {
  const base = firstLangToken(lang);
  if (base === 'typescript') return 'ts';
  if (base === 'javascript') return 'js';
  if (base === 'python') return 'py';
  if (base === 'shell' || base === 'zsh') return 'bash';
  if (base === 'markdown') return 'md';
  if (base === 'htm' || base === 'xhtml') return 'html';
  if (base === 'plaintext' || base === 'plain' || base === 'txt') return 'text';
  return base;
}

function rulesFor(lang: string): LangRules | null {
  const id = normalizeLang(lang);
  if (id === 'ts' || id === 'tsx' || id === 'js' || id === 'jsx') {
    return {
      lineComments: ['//'],
      blockOpen: '/*',
      blockClose: '*/',
      htmlComments: false,
      quotes: ['"', "'", '`'],
      tripleQuotes: false,
      pyStringPrefix: false,
      hashNeedsBoundary: false,
      keywords: JS_KEYWORDS,
      identDollar: true,
      htmlTags: false,
      cssAtRules: false,
      mdMarkup: false
    };
  }
  if (id === 'json') {
    return {
      lineComments: [],
      blockOpen: '',
      blockClose: '',
      htmlComments: false,
      quotes: ['"'],
      tripleQuotes: false,
      pyStringPrefix: false,
      hashNeedsBoundary: false,
      keywords: JSON_KEYWORDS,
      identDollar: false,
      htmlTags: false,
      cssAtRules: false,
      mdMarkup: false
    };
  }
  if (id === 'py') {
    return {
      lineComments: ['#'],
      blockOpen: '',
      blockClose: '',
      htmlComments: false,
      quotes: ['"', "'"],
      tripleQuotes: true,
      pyStringPrefix: true,
      hashNeedsBoundary: false,
      keywords: PY_KEYWORDS,
      identDollar: false,
      htmlTags: false,
      cssAtRules: false,
      mdMarkup: false
    };
  }
  if (id === 'bash' || id === 'sh') {
    return {
      lineComments: ['#'],
      blockOpen: '',
      blockClose: '',
      htmlComments: false,
      quotes: ['"', "'"],
      tripleQuotes: false,
      pyStringPrefix: false,
      hashNeedsBoundary: true,
      keywords: BASH_KEYWORDS,
      identDollar: false,
      htmlTags: false,
      cssAtRules: false,
      mdMarkup: false
    };
  }
  if (id === 'css') {
    return {
      lineComments: [],
      blockOpen: '/*',
      blockClose: '*/',
      htmlComments: false,
      quotes: ['"', "'"],
      tripleQuotes: false,
      pyStringPrefix: false,
      hashNeedsBoundary: false,
      keywords: CSS_KEYWORDS,
      identDollar: false,
      htmlTags: false,
      cssAtRules: true,
      mdMarkup: false
    };
  }
  if (id === 'html') {
    return {
      lineComments: [],
      blockOpen: '',
      blockClose: '',
      htmlComments: true,
      quotes: ['"', "'"],
      tripleQuotes: false,
      pyStringPrefix: false,
      hashNeedsBoundary: false,
      keywords: EMPTY_KEYWORDS,
      identDollar: false,
      htmlTags: true,
      cssAtRules: false,
      mdMarkup: false
    };
  }
  if (id === 'md') {
    return {
      lineComments: [],
      blockOpen: '',
      blockClose: '',
      htmlComments: false,
      quotes: ['`'],
      tripleQuotes: false,
      pyStringPrefix: false,
      hashNeedsBoundary: false,
      keywords: EMPTY_KEYWORDS,
      identDollar: false,
      htmlTags: false,
      cssAtRules: false,
      mdMarkup: true
    };
  }
  return null;
}

function pushToken(tokens: HighlightToken[], text: string, kind: HighlightKind): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
    return;
  }
  tokens.push({ text, kind });
}

function readUntilClose(code: string, start: number, close: string): number {
  let i = start;
  while (i < code.length) {
    if (startsWithAt(code, i, close)) return i + close.length;
    i++;
  }
  return code.length;
}

function readLineComment(code: string, start: number): number {
  let i = start;
  while (i < code.length && !isLineBreak(code[i])) i++;
  return i;
}

function readQuoted(code: string, start: number, quote: string, multiline: boolean): number {
  let i = start + quote.length;
  while (i < code.length) {
    if (!multiline && isLineBreak(code[i])) return i;
    if (code[i] === '\\' && i + 1 < code.length) {
      i += 2;
      continue;
    }
    if (startsWithAt(code, i, quote)) return i + quote.length;
    i++;
  }
  return code.length;
}

function readNumber(code: string, start: number): number {
  let i = start;
  if (code[i] === '.') i++;
  if (code[i] === '0' && i + 1 < code.length && (code[i + 1] === 'x' || code[i + 1] === 'X')) {
    i += 2;
    while (i < code.length && (isHexDigit(code[i]) || code[i] === '_')) i++;
    return i;
  }
  while (i < code.length && (isAsciiDigit(code[i]) || code[i] === '_')) i++;
  if (i < code.length && code[i] === '.' && i + 1 < code.length && isAsciiDigit(code[i + 1])) {
    i++;
    while (i < code.length && (isAsciiDigit(code[i]) || code[i] === '_')) i++;
  }
  if (i < code.length && (code[i] === 'e' || code[i] === 'E')) {
    let j = i + 1;
    if (j < code.length && (code[j] === '+' || code[j] === '-')) j++;
    if (j < code.length && isAsciiDigit(code[j])) {
      i = j + 1;
      while (i < code.length && (isAsciiDigit(code[i]) || code[i] === '_')) i++;
    }
  }
  return i;
}

function readIdent(code: string, start: number, identDollar: boolean): number {
  let i = start + 1;
  while (i < code.length && isIdentPart(code[i], identDollar)) i++;
  return i;
}

function pyPrefixLength(code: string, start: number): number {
  const max = Math.min(2, code.length - start);
  let len = 0;
  while (len < max) {
    const ch = code[start + len];
    const lower = ch >= 'A' && ch <= 'Z' ? ch.toLowerCase() : ch;
    if (lower !== 'f' && lower !== 'r' && lower !== 'b' && lower !== 'u') break;
    len++;
  }
  if (len === 0) return 0;
  const quoteAt = start + len;
  if (quoteAt >= code.length) return 0;
  if (code[quoteAt] !== '"' && code[quoteAt] !== "'") return 0;
  if (start > 0 && isIdentPart(code[start - 1], false)) return 0;
  return len;
}

function atLineStart(code: string, index: number): boolean {
  if (index === 0) return true;
  return isLineBreak(code[index - 1]);
}

function hashCommentAllowed(code: string, index: number, needsBoundary: boolean): boolean {
  if (!needsBoundary) return true;
  if (index === 0) return true;
  const prev = code[index - 1];
  return isSpaceOrTab(prev) || isLineBreak(prev);
}

function tokenizeWithRules(code: string, rules: LangRules): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) pushToken(tokens, code.slice(plainStart, end), 'plain');
  };

  while (i < code.length) {
    if (rules.htmlComments && startsWithAt(code, i, '<!--')) {
      flushPlain(i);
      const end = readUntilClose(code, i + 4, '-->');
      pushToken(tokens, code.slice(i, end), 'comment');
      i = end;
      plainStart = i;
      continue;
    }

    if (rules.blockOpen && startsWithAt(code, i, rules.blockOpen)) {
      flushPlain(i);
      const end = readUntilClose(code, i + rules.blockOpen.length, rules.blockClose);
      pushToken(tokens, code.slice(i, end), 'comment');
      i = end;
      plainStart = i;
      continue;
    }

    let matchedLine = '';
    for (let c = 0; c < rules.lineComments.length; c++) {
      const marker = rules.lineComments[c];
      if (startsWithAt(code, i, marker)) {
        if (marker === '#' && !hashCommentAllowed(code, i, rules.hashNeedsBoundary)) continue;
        matchedLine = marker;
        break;
      }
    }
    if (matchedLine) {
      flushPlain(i);
      const end = readLineComment(code, i + matchedLine.length);
      pushToken(tokens, code.slice(i, end), 'comment');
      i = end;
      plainStart = i;
      continue;
    }

    if (rules.mdMarkup && atLineStart(code, i) && code[i] === '#') {
      let hashes = 0;
      while (i + hashes < code.length && code[i + hashes] === '#' && hashes < 6) hashes++;
      if (hashes > 0 && (i + hashes === code.length || isSpaceOrTab(code[i + hashes]))) {
        flushPlain(i);
        const end = readLineComment(code, i + hashes);
        pushToken(tokens, code.slice(i, end), 'keyword');
        i = end;
        plainStart = i;
        continue;
      }
    }

    if (rules.pyStringPrefix) {
      const prefixLen = pyPrefixLength(code, i);
      if (prefixLen > 0) {
        flushPlain(i);
        const quoteAt = i + prefixLen;
        const quote = code[quoteAt];
        const triple = rules.tripleQuotes && startsWithAt(code, quoteAt, quote + quote + quote);
        const delim = triple ? quote + quote + quote : quote;
        const end = readQuoted(code, quoteAt, delim, triple);
        pushToken(tokens, code.slice(i, end), 'string');
        i = end;
        plainStart = i;
        continue;
      }
    }

    let matchedQuote = '';
    for (let q = 0; q < rules.quotes.length; q++) {
      const quote = rules.quotes[q];
      if (rules.tripleQuotes && startsWithAt(code, i, quote + quote + quote)) {
        matchedQuote = quote + quote + quote;
        break;
      }
      if (code[i] === quote) {
        matchedQuote = quote;
        break;
      }
    }
    if (matchedQuote) {
      flushPlain(i);
      const multiline = matchedQuote.length === 3 || matchedQuote === '`';
      const end = readQuoted(code, i, matchedQuote, multiline);
      pushToken(tokens, code.slice(i, end), 'string');
      i = end;
      plainStart = i;
      continue;
    }

    if (rules.htmlTags && code[i] === '<') {
      let cursor = i + 1;
      if (cursor < code.length && code[cursor] === '/') cursor++;
      if (cursor < code.length && isIdentStart(code[cursor], false)) {
        flushPlain(i);
        pushToken(tokens, code.slice(i, cursor), 'plain');
        const end = readIdent(code, cursor, false);
        pushToken(tokens, code.slice(cursor, end), 'keyword');
        i = end;
        plainStart = i;
        continue;
      }
    }

    if (rules.cssAtRules && code[i] === '@' && i + 1 < code.length && isIdentStart(code[i + 1], false)) {
      flushPlain(i);
      const end = readIdent(code, i + 1, false);
      pushToken(tokens, code.slice(i, end), 'keyword');
      i = end;
      plainStart = i;
      continue;
    }

    const digitStart = isAsciiDigit(code[i]);
    const dotStart = code[i] === '.' && i + 1 < code.length && isAsciiDigit(code[i + 1]);
    if (digitStart || dotStart) {
      const prevIsIdent = i > 0 && isIdentPart(code[i - 1], rules.identDollar);
      if (!prevIsIdent) {
        flushPlain(i);
        const end = readNumber(code, i);
        pushToken(tokens, code.slice(i, end), 'number');
        i = end;
        plainStart = i;
        continue;
      }
    }

    if (isIdentStart(code[i], rules.identDollar)) {
      const end = readIdent(code, i, rules.identDollar);
      const word = code.slice(i, end);
      if (rules.keywords[word]) {
        flushPlain(i);
        pushToken(tokens, word, 'keyword');
        i = end;
        plainStart = i;
        continue;
      }
      i = end;
      continue;
    }

    i++;
  }

  flushPlain(code.length);
  return tokens;
}

export function tokenizeCode(code: string, lang: string): HighlightToken[] {
  if (!code) return [];
  const rules = rulesFor(lang || '');
  if (!rules) return [{ text: code, kind: 'plain' }];
  return tokenizeWithRules(code, rules);
}

export function highlightTokenClass(kind: HighlightKind): string {
  if (kind === 'comment') return 'text-zinc-500';
  if (kind === 'string') return 'text-emerald-300';
  if (kind === 'number') return 'text-sky-300';
  if (kind === 'keyword') return 'text-accent';
  return 'text-zinc-100';
}

export function highlightCode(code: string, lang: string): React.ReactNode {
  const tokens = tokenizeCode(code, lang);
  if (tokens.length === 0) return code;
  if (tokens.length === 1 && tokens[0].kind === 'plain') return tokens[0].text;
  return tokens.map((token, index) => {
    if (token.kind === 'plain') return token.text;
    return React.createElement(
      'span',
      { key: index, className: highlightTokenClass(token.kind) },
      token.text
    );
  });
}
