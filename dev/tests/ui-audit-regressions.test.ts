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

test('Active Tokens excludes paused directives and reaches zero when all are paused', () => {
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
  const start = markup.indexOf('>Active Tokens<');
  assert.ok(start >= 0);
  assert.ok(markup.slice(start, start + 220).includes(`~${expected}<`));
  const paused = render([{ ...active, isActive: false }, inactive]);
  const pausedStart = paused.indexOf('>Active Tokens<');
  assert.ok(paused.slice(pausedStart, pausedStart + 220).includes('~0<'));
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

test('Diagnostics retains live traces but has no system tests or baseline controls', () => {
  const markup = renderToStaticMarkup(React.createElement(OrchestratorSettingsSection));
  assert.ok(markup.includes('Live Turn Trace'));
  assert.equal(markup.includes('Self-Test'), false);
  assert.equal(markup.includes('Baseline'), false);
  assert.equal(markup.includes('Execute Diagnostic'), false);
});
