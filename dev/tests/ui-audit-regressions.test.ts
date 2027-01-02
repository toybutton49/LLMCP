import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoriesPanel } from '../../src/components/memory/MemoriesPanel';
import { OrchestratorSettingsSection } from '../../src/components/orchestrator/OrchestratorSettingsSection';
import { ChatHeader } from '../../src/components/chat/ChatHeader';
import { INITIAL_SESSIONS } from '../../src/data/seedData';
import { computeMemoryStats } from '../../src/utils/memory';
import { estimateTokenCount } from '../../src/utils/tokens';
import type { MemoryFactInput } from '../../src/utils/workspaceTypes';
import { mergeRuntimeLogEntries } from '../../src/components/analytics/RuntimeLogsPanel';
import type { StructuredLogEntry } from '../../src/orchestrators';
import { StructuredJsonMessage } from '../../src/components/chat/StructuredJsonMessage';

function visibleMarkupText(markup: string): string {
  let text = '';
  let inTag = false;
  for (let i = 0; i < markup.length; i++) {
    const ch = markup[i];
    if (ch === '<') {
      inTag = true;
      continue;
    }
    if (ch === '>') {
      inTag = false;
      continue;
    }
    if (!inTag) text += ch;
  }
  return text;
}

test('user prompts preserve arithmetic operators literally', () => {
  const prompt = 'Verify 180*6*1.10 and 33264+1080+2100+576 exactly.';
  const markup = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: {
      id: 'literal-user',
      role: 'user',
      content: prompt,
      createdAt: '2026-12-02T00:00:00.000Z'
    },
    onCopy() {},
    copiedId: null
  }));
  const visible = visibleMarkupText(markup);
  assert.ok(markup.includes('literal-user-prompt'));
  // Markdown may wrap escaped multiplication marks in spans; the visible prompt must still keep the operators.
  assert.ok(visible.includes('180*6*1.10'));
  assert.ok(visible.includes('33264+1080+2100+576'));
  assert.equal(markup.includes('<em>'), false);
  assert.equal(visible.includes('\\*'), false);
});

test('runtime logs deduplicate mirrored client/server entries semantically', () => {
  const client: StructuredLogEntry = {
    id: 'client-1', timestamp: '2026-12-02T18:00:00.123Z', level: 'INFO',
    subsystem: 'inference', event: 'stream.done',
    message: 'Completed streaming response (100 tokens).'
  };
  const server: StructuredLogEntry = {
    id: 'server-1', timestamp: '2026-12-02T18:00:00.123Z', level: 'INFO',
    subsystem: 'inference', event: 'server.inference',
    message: '[stream.done] Completed streaming response (100 tokens).'
  };
  const unique = mergeRuntimeLogEntries([client], [server]);
  assert.equal(unique.length, 1);
  assert.equal(unique[0].id, 'server-1');
});

test('runtime logs deduplicate mirrored entries across post latency and compact server events', () => {
  const client: StructuredLogEntry = {
    id: 'client-2', timestamp: '2026-12-02T18:00:00.998Z', level: 'INFO',
    subsystem: 'inference', event: 'stream.start',
    message: 'Routing chat stream to built-in server.'
  };
  const server: StructuredLogEntry = {
    id: 'server-2', timestamp: '2026-12-02T18:00:01.040Z', level: 'INFO',
    subsystem: 'inference', event: 'server.inference',
    message: 'chat.stream.start'
  };
  const repeatedNextTurn: StructuredLogEntry = {
    ...client,
    id: 'client-3',
    timestamp: '2026-12-02T18:01:00.998Z'
  };
  const unique = mergeRuntimeLogEntries([client, repeatedNextTurn], [server]);
  assert.equal(unique.length, 2);
  assert.equal(unique.some((entry) => entry.id === 'server-2'), true);
  assert.equal(unique.some((entry) => entry.id === 'client-3'), true);
});

test('Memory size excludes paused instructions and reaches zero when all are paused', () => {
  const active: MemoryFactInput = { id: 'a', key: 'Units', fact: 'Use metric units.', category: 'preference', isActive: true };
  const inactive: MemoryFactInput = { id: 'b', key: 'Paused', fact: 'Inactive text '.repeat(80), category: 'constraint', isActive: false };
  const expected = estimateTokenCount(`${active.key}: ${active.fact}`);
  const stats = computeMemoryStats([active, inactive]);
  assert.equal(stats.activeTokens, expected);
  assert.ok(stats.totalTokens > expected, 'total still includes saved inactive directives');
  const render = (memories: MemoryFactInput[]) => renderToStaticMarkup(React.createElement(MemoriesPanel, {
    memories, onAddMemory() {}, onUpdateMemory() {}, onToggleMemory() {}, onDeleteMemory() {}
  }));
  const markup = render([active, inactive]);
  const start = markup.indexOf('>Approx. Size<');
  assert.ok(start >= 0);
  assert.ok(markup.slice(start, start + 220).includes(`~${expected} tokens`));
  const paused = render([{ ...active, isActive: false }, inactive]);
  const pausedStart = paused.indexOf('>Approx. Size<');
  assert.ok(paused.slice(pausedStart, pausedStart + 220).includes('~0 tokens'));
});

test('chat header keeps Web Search opt-in and exposes always-on memory', () => {
  const props = {
    session: INITIAL_SESSIONS[0],
    onUpdateSession() {},
    onClearSessionMessages() {},
    onOpenTokenAnalytics() {}
  };
  for (const enabled of [false, true]) {
    const markup = renderToStaticMarkup(React.createElement(ChatHeader, {
      ...props, session: { ...props.session, webSearchEnabled: enabled }
    }));
    assert.ok(markup.includes(`aria-pressed="${enabled}"`));
    assert.ok(markup.includes('Web Search'));
    assert.ok(markup.includes('Memory is always on'));
    assert.ok(markup.includes('memory-indicator-pulse'));
    assert.equal(markup.includes('tools-popup-window'), false);
    assert.equal(markup.includes('calculator'), false);
    assert.equal(markup.includes('system_context'), false);
  }
});

test('Diagnostics uses the compact runtime card without trace or baseline controls', () => {
  const markup = renderToStaticMarkup(React.createElement(OrchestratorSettingsSection));
  assert.ok(markup.includes('Runtime Diagnostics'));
  assert.equal(markup.includes('Live Turn Trace'), false);
  assert.equal(markup.includes('Self-Test'), false);
  assert.equal(markup.includes('Baseline'), false);
  assert.equal(markup.includes('Execute Diagnostic'), false);
});
