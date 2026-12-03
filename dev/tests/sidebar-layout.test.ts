import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Sidebar } from '../../src/components/layout/Sidebar';

const ROOT_DIR = process.cwd();

const renderSidebar = (messageCount: number) => renderToStaticMarkup(React.createElement(Sidebar, {
  branding: { appName: 'Octopus', appMonogram: 'O', appSubtitle: 'Local' },
  activeTab: 'chat',
  onSelectTab: () => undefined,
  sessions: [{
    id: 'sess-long',
    title: 'A long running conversation with many turns',
    providerId: 'llamacpp',
    modelId: 'Qwen3.5-4B-Instruct-Very-Long-Quantized-Model-Name-Q4_K_M.gguf',
    temperature: 0.7,
    enabledPluginIds: [],
    updatedAt: '2025-01-01T00:00:00.000Z',
    messageCount
  }],
  activeSessionId: 'sess-long',
  onSelectSession: () => undefined,
  onNewSession: () => undefined,
  onDeleteSession: () => undefined,
  searchQuery: '',
  onSearchChange: () => undefined,
  mobileOpen: false,
  onCloseMobile: () => undefined,
  activeMemoryCount: 3,
  activeProviderId: 'llamacpp',
  activeModelId: 'Qwen3.5-4B'
} as React.ComponentProps<typeof Sidebar>));

const classOfElementContaining = (markup: string, text: string): string => {
  const textIndex = markup.indexOf(text);
  assert.ok(textIndex >= 0, `rendered sidebar must contain "${text}"`);
  const openTag = markup.lastIndexOf('<', textIndex);
  const tag = markup.slice(openTag, markup.indexOf('>', openTag) + 1);
  const classStart = tag.indexOf('class="');
  return classStart < 0 ? '' : tag.slice(classStart + 7, tag.indexOf('"', classStart + 7));
};

test('Sidebar chat rows keep compact message counts and omit per-chat model labels', () => {
  for (const count of [10, 18, 128]) {
    const markup = renderSidebar(count);
    const classes = classOfElementContaining(markup, `${count} msgs`).split(' ');
    assert.ok(classes.includes('whitespace-nowrap'), `"${count} msgs" must not wrap; classes: ${classes.join(' ')}`);
    assert.ok(classes.includes('shrink-0'), `"${count} msgs" must not shrink; classes: ${classes.join(' ')}`);
    assert.equal(
      markup.includes('Qwen3.5-4B-Instruct-Very-Long-Quantized-Model-Name-Q4_K_M.gguf'),
      false,
      'chat rows must use the current global selection instead of repeating a model label'
    );
    assert.ok(markup.includes('Selected model: Qwen3.5-4B'), 'the footer must retain the selected model');
  }
});

test('Sidebar removes the duplicate Config action from the navigation footer', () => {
  const markup = renderSidebar(12);
  assert.equal(markup.includes('>Config<'), false);
  assert.ok(markup.includes('title="Selected model: Qwen3.5-4B"'));
});

test('Sidebar session rows keep full title width once the list overflows and scrolls', () => {
  const markup = renderSidebar(18);
  const actionsStart = markup.lastIndexOf('<div', markup.indexOf('aria-label="Delete conversation'));
  const actionsTag = markup.slice(actionsStart, markup.indexOf('>', actionsStart));
  assert.ok(actionsTag.includes('absolute'), `hover actions must overlay the row instead of reserving width; got ${actionsTag}`);
  assert.ok(actionsTag.includes('pointer-coarse:static'), 'touch screens must keep the actions in flow and visible');
  const listStart = markup.lastIndexOf('<div', markup.indexOf('A long running conversation'));
  const before = markup.slice(0, listStart);
  assert.ok(before.includes('[scrollbar-gutter:stable]'), 'session list must reserve a stable scrollbar gutter so rows do not shift when the list starts scrolling');
});

test('Sidebar dark-mode text is no darker than zinc-400 so it stays readable', () => {
  const source = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'layout', 'Sidebar.tsx'), 'utf-8');
  for (const dim of ['dark:text-zinc-500', 'dark:text-zinc-600', 'dark:text-zinc-700']) {
    assert.equal(source.includes(dim), false, `Sidebar must not use ${dim}`);
  }
});

test('Quick Start modal is removed and its guidance lives in the README', () => {
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'src', 'components', 'modals', 'QuickStartModal.tsx')), false);
  const app = fs.readFileSync(path.join(ROOT_DIR, 'src', 'App.tsx'), 'utf-8');
  assert.equal(app.includes('QuickStart'), false, 'App must not reference the Quick Start modal');
  const markup = renderSidebar(12);
  assert.equal(markup.includes('Quick Start'), false, 'Sidebar must not offer a Quick Start Guide button');
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf-8');
  for (const shortcut of ['Ctrl+B', 'Ctrl+K', 'Alt+N']) {
    assert.ok(readme.includes(shortcut), `README must document the ${shortcut} shortcut`);
  }
});

test('Base UI text sizes are enlarged for readability', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'src', 'index.css'), 'utf-8');
  assert.ok(css.includes('--text-xs: 0.8125rem'), 'text-xs must be raised to 0.8125rem');
  const sources: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.tsx')) sources.push(fs.readFileSync(full, 'utf-8'));
    }
  };
  walk(path.join(ROOT_DIR, 'src'));
  for (const tiny of ['text-[0.5625rem]', 'text-[0.625rem]']) {
    assert.equal(sources.some((source) => source.includes(tiny)), false, `${tiny} is too small to read`);
  }
});
