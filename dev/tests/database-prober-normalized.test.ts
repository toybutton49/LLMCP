import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getRecordSummary } from '../../src/components/database/databaseFormatters';
import { MemoryAndPromptsView } from '../../src/components/MemoryAndPromptsView';
import { MEMORY_PROBE_TEXT } from '../../src/data/memoryUiText';

const ROOT_DIR = process.cwd();

test('Memory > Probe & Query inspects local records by exact text and probes memory by meaning', () => {
  const querySettings = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'components', 'memory', 'MemoryProbePanel.tsx'),
    'utf-8'
  );
  assert.ok(querySettings.includes("fetch('/api/local-db/query'"));
  assert.equal(querySettings.includes('executeSemanticProbe'), false);
  assert.equal(querySettings.includes('DatabaseMemoryProber'), false);

  const markup = renderToStaticMarkup(React.createElement(MemoryAndPromptsView, {
    memories: [],
    onAddMemory: () => {},
    onUpdateMemory: () => {},
    onToggleMemory: () => {},
    onDeleteMemory: () => {}
  }));
  assert.ok(markup.includes(`aria-label="${MEMORY_PROBE_TEXT.heading.replace('&', '&amp;')}"`), 'the Memory tab renders the Probe & Query section');
  assert.ok(markup.includes(`aria-label="${MEMORY_PROBE_TEXT.queryLabel}"`));
  assert.ok(markup.includes(`aria-label="${MEMORY_PROBE_TEXT.modeLabel}"`), 'one search box switches between meaning and exact text');
  for (const option of MEMORY_PROBE_TEXT.scopes) assert.ok(markup.includes(`value="${option.value}"`));

  const probePanel = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'components', 'memory', 'MemoryProbePanel.tsx'),
    'utf-8'
  );
  assert.ok(probePanel.includes("fetch('/api/memory/probe'"), 'the panel queries the real probe endpoint');

  const probeSchema = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'tools', 'memoryProbeSystemTool.ts'),
    'utf-8'
  );
  assert.ok(probeSchema.includes("MEMORY_PROBE_TOOL_NAME = 'memory_probe'"));
});

test('database record summaries normalize session, message, and memory cards', () => {
  assert.deepEqual(getRecordSummary({ title: 'Recent chat', modelId: 'local-model', messageCount: 3 }), {
    title: 'Recent chat',
    badge: 'local-model',
    snippet: 'Messages: 3'
  });
  assert.deepEqual(getRecordSummary({ role: 'user', content: 'Keep this local.', sessionTitle: 'Workspace' }), {
    title: 'USER Message (Workspace)',
    badge: 'USER',
    snippet: 'Keep this local.'
  });
  assert.deepEqual(getRecordSummary({ key: 'Answer style', fact: 'Be concise.', category: 'preference' }), {
    title: 'Answer style',
    badge: 'preference',
    snippet: 'Be concise.'
  });
});
