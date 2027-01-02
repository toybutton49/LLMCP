import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownContent } from '../../src/components/chat/MarkdownContent';
import { highlightCode, tokenizeCode } from '../../src/components/chat/markdownHighlight';

function joined(tokens: { text: string }[]): string {
  let out = '';
  for (const token of tokens) out += token.text;
  return out;
}

function hasKindText(tokens: { text: string; kind: string }[], kind: string, snippet: string): boolean {
  for (const token of tokens) {
    if (token.kind === kind && token.text.includes(snippet)) return true;
  }
  return false;
}

test('TypeScript highlighting marks keywords, strings, and comments', () => {
  const code = 'const label = "hello"; // note';
  const tokens = tokenizeCode(code, 'ts');
  assert.equal(joined(tokens), code);
  assert.equal(hasKindText(tokens, 'keyword', 'const'), true);
  assert.equal(hasKindText(tokens, 'string', 'hello'), true);
  assert.equal(hasKindText(tokens, 'comment', 'note'), true);
});

test('Python highlighting marks keywords, strings, and comments', () => {
  const code = 'def greet():\n    return "ok"  # done';
  const tokens = tokenizeCode(code, 'py');
  assert.equal(joined(tokens), code);
  assert.equal(hasKindText(tokens, 'keyword', 'def'), true);
  assert.equal(hasKindText(tokens, 'keyword', 'return'), true);
  assert.equal(hasKindText(tokens, 'string', 'ok'), true);
  assert.equal(hasKindText(tokens, 'comment', 'done'), true);
});

test('unknown language stays a single plain token', () => {
  const code = 'const label = "hello"; // note';
  const tokens = tokenizeCode(code, 'brainfuck');
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].kind, 'plain');
  assert.equal(tokens[0].text, code);
});

test('empty code does not crash for known or unknown languages', () => {
  assert.deepEqual(tokenizeCode('', 'ts'), []);
  assert.deepEqual(tokenizeCode('', 'py'), []);
  assert.deepEqual(tokenizeCode('', 'unknown-lang'), []);
  assert.equal(highlightCode('', 'ts'), '');
  assert.equal(highlightCode('', ''), '');
});

test('MarkdownContent code blocks keep copy controls and render highlighted tokens', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
    content: '```ts\nconst label = "hello"; // note\n```'
  }));
  assert.ok(html.includes('Copy'));
  assert.ok(html.includes('TS') || html.includes('ts'));
  assert.ok(html.includes('text-accent'));
  assert.ok(html.includes('text-emerald-300'));
  assert.ok(html.includes('text-zinc-500'));
  assert.ok(html.includes('hello'));
  assert.ok(html.includes('note'));
});
