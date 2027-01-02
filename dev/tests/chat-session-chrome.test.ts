import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';
import { buildChatMarkdown, downloadChatMarkdown } from '../../src/utils/chatMarkdownExport';
import {
  filterAndSortChatSessions,
  sessionMatchesChatSearch,
  sortSessionsPinnedFirst
} from '../../src/utils/chatSessionSearch';
import {
  INITIAL_SESSIONS,
  stripLegacySessionFeatureFlags,
  type WorkspaceMessage,
  type WorkspaceSession
} from '../../src/data/seedData';
import { Sidebar } from '../../src/components/layout/Sidebar';
import { ChatHeader } from '../../src/components/chat/ChatHeader';

const baseSession = (overrides: Partial<WorkspaceSession>): WorkspaceSession => ({
  id: 'session-a',
  title: 'Alpha chat',
  providerId: 'llamacpp',
  modelId: 'local-model',
  temperature: 0.7,
  enabledPluginIds: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
  messageCount: 0,
  ...overrides
});

test('buildChatMarkdown writes title, model, user and assistant turns, and optional reasoning', () => {
  const messages: WorkspaceMessage[] = [
    { id: 'sys', role: 'system', content: 'Hidden system prompt' },
    { id: 'u1', role: 'user', content: 'What is the capital of France?' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Paris.',
      reasoningContent: 'France is in Europe. The capital is Paris.'
    },
    { id: 'u2', role: 'user', content: 'Thanks.' },
    { id: 'a2', role: 'assistant', content: 'You are welcome.' }
  ];

  const markdown = buildChatMarkdown({
    title: 'Geography notes',
    modelId: 'Qwen-local',
    messages
  });

  assert.ok(markdown.startsWith('# Geography notes\n'));
  assert.ok(markdown.includes('Model: Qwen-local'));
  assert.ok(markdown.includes('## User'));
  assert.ok(markdown.includes('What is the capital of France?'));
  assert.ok(markdown.includes('### Reasoning'));
  assert.ok(markdown.includes('France is in Europe. The capital is Paris.'));
  assert.ok(markdown.includes('## Assistant'));
  assert.ok(markdown.includes('Paris.'));
  assert.ok(markdown.includes('Thanks.'));
  assert.ok(markdown.includes('You are welcome.'));
  assert.equal(markdown.includes('Hidden system prompt'), false);
  assert.equal(markdown.includes('### Reasoning\n\nYou are welcome.'), false);
});

test('chat session search matches title or any message body without regard to case', () => {
  const session = baseSession({ title: 'Weekend plans' });
  const messages: WorkspaceMessage[] = [
    { id: 'm1', role: 'user', content: 'Remind me about the Harbor lantern festival.' }
  ];

  assert.equal(sessionMatchesChatSearch(session, messages, 'weekend'), true);
  assert.equal(sessionMatchesChatSearch(session, messages, 'LANTERN'), true);
  assert.equal(sessionMatchesChatSearch(session, messages, 'unrelated'), false);
  assert.equal(sessionMatchesChatSearch(session, undefined, 'lantern'), false);
  assert.equal(sessionMatchesChatSearch(session, messages, '   '), true);
});

test('pinned chats sort ahead of unpinned chats and keep relative order', () => {
  const sessions = [
    baseSession({ id: 'one', title: 'First', pinned: false }),
    baseSession({ id: 'two', title: 'Second', pinned: true }),
    baseSession({ id: 'three', title: 'Third' }),
    baseSession({ id: 'four', title: 'Fourth', pinned: true })
  ];

  const sorted = sortSessionsPinnedFirst(sessions);
  assert.deepEqual(sorted.map((session) => session.id), ['two', 'four', 'one', 'three']);

  const filtered = filterAndSortChatSessions(
    sessions,
    'third',
    {
      one: [{ id: 'x', role: 'user', content: 'hello' }],
      three: [{ id: 'y', role: 'assistant', content: 'A third note about maps.' }]
    }
  );
  assert.deepEqual(filtered.map((session) => session.id), ['three']);
});

test('stripLegacySessionFeatureFlags keeps the optional pinned flag', () => {
  const cleaned = stripLegacySessionFeatureFlags(baseSession({
    pinned: true,
    title: 'Pinned chat'
  }));
  assert.equal(cleaned.pinned, true);
  assert.equal(cleaned.title, 'Pinned chat');
});

test('downloadChatMarkdown creates a markdown file download', () => {
  const previous = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    URL: Object.getOwnPropertyDescriptor(globalThis, 'URL'),
    Blob: Object.getOwnPropertyDescriptor(globalThis, 'Blob')
  };
  const dom = new Window({ url: 'http://localhost:3000' });
  Object.defineProperty(globalThis, 'document', { value: dom.document, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: dom, configurable: true });
  Object.defineProperty(globalThis, 'URL', { value: dom.URL, configurable: true });
  Object.defineProperty(globalThis, 'Blob', { value: dom.Blob, configurable: true });

  let clickedName = '';
  const originalCreate = dom.document.createElement.bind(dom.document);
  dom.document.createElement = ((tag: string) => {
    const el = originalCreate(tag);
    if (tag === 'a') {
      const originalClick = el.click.bind(el);
      el.click = () => {
        clickedName = (el as unknown as { download?: string }).download || '';
        originalClick();
      };
    }
    return el;
  }) as typeof dom.document.createElement;

  try {
    downloadChatMarkdown('notes:draft', '# Hello\n');
    assert.equal(clickedName, 'notes-draft.md');
  } finally {
    for (const [name, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    void dom.happyDOM.abort();
  }
});

test('Sidebar lists pinned chats first and finds chats by message body', () => {
  const sessions = [
    baseSession({ id: 'plain', title: 'Plain chat', messageCount: 1 }),
    baseSession({ id: 'pinned', title: 'Pinned chat', pinned: true, messageCount: 1 })
  ];
  const markup = renderToStaticMarkup(React.createElement(Sidebar, {
    activeTab: 'chat',
    onSelectTab: () => undefined,
    sessions,
    activeSessionId: 'plain',
    onSelectSession: () => undefined,
    onNewSession: () => undefined,
    onDeleteSession: () => undefined,
    messagesBySession: {
      plain: [{ id: 'm1', role: 'user', content: 'Look up the cobalt invoice total.' }],
      pinned: [{ id: 'm2', role: 'assistant', content: 'Ready when you are.' }]
    },
    onTogglePin: () => undefined,
    searchQuery: 'cobalt invoice',
    onSearchChange: () => undefined,
    mobileOpen: false,
    onCloseMobile: () => undefined,
    activeMemoryCount: 0,
    activeModelId: 'local-model'
  }));

  assert.ok(markup.includes('Filter chats and messages'));
  assert.ok(markup.includes('Plain chat'));
  assert.equal(markup.includes('Pinned chat'), false);
  assert.ok(markup.includes('data-testid="pin-chat-plain"'));

  const unfiltered = renderToStaticMarkup(React.createElement(Sidebar, {
    activeTab: 'chat',
    onSelectTab: () => undefined,
    sessions,
    activeSessionId: 'plain',
    onSelectSession: () => undefined,
    onNewSession: () => undefined,
    onDeleteSession: () => undefined,
    onTogglePin: () => undefined,
    searchQuery: '',
    onSearchChange: () => undefined,
    mobileOpen: false,
    onCloseMobile: () => undefined,
    activeMemoryCount: 0,
    activeModelId: 'local-model'
  }));
  const pinnedIndex = unfiltered.indexOf('Pinned chat');
  const plainIndex = unfiltered.indexOf('Plain chat');
  assert.ok(pinnedIndex >= 0 && plainIndex >= 0);
  assert.ok(pinnedIndex < plainIndex, 'pinned chats must appear before unpinned chats');
});

test('ChatHeader shows model picker, temperature slider, and markdown export', () => {
  const markup = renderToStaticMarkup(React.createElement(ChatHeader, {
    session: INITIAL_SESSIONS[0],
    chatModels: [{ id: 'm1', name: 'Local One' }],
    selectedModelId: 'm1',
    onSelectChatModel: () => undefined,
    temperature: 0.7,
    onChangeTemperature: () => undefined,
    onUpdateSession: () => undefined,
    onClearSessionMessages: () => undefined,
    onOpenTokenAnalytics: () => undefined,
    onExportMarkdown: () => undefined,
    onDownloadChatDebug: () => undefined
  }));
  assert.ok(markup.includes('data-testid="chat-model-picker"'));
  assert.ok(markup.includes('Local One'));
  assert.ok(markup.includes('data-testid="chat-temperature-control"'));
  assert.ok(markup.includes('type="range"'));
  assert.ok(markup.includes('data-testid="export-chat-markdown-btn"'));
  assert.ok(markup.includes('data-testid="download-chat-btn"'));

  const withoutModels = renderToStaticMarkup(React.createElement(ChatHeader, {
    session: INITIAL_SESSIONS[0],
    onUpdateSession: () => undefined,
    onClearSessionMessages: () => undefined,
    onOpenTokenAnalytics: () => undefined
  }));
  assert.equal(withoutModels.includes('data-testid="chat-model-picker"'), false);
  assert.equal(withoutModels.includes('data-testid="export-chat-markdown-btn"'), false);
});
