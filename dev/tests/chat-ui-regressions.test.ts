import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';
import { ChatComposer } from '../../src/components/chat/ChatComposer';
import { DatabaseAndSnapshotsSettings } from '../../src/components/settings/DatabaseAndSnapshotsSettings';
import {
  getRequiredResponseScrollRunwayHeight,
  isAtLatestResponseStart,
  scrollToLatestResponseStart,
  shouldFlowComposerBelowMessages
} from '../../src/hooks/useChatResponseScroll';
import { orchestrator } from '../../src/orchestrators';
import type { WorkspaceMessage } from '../../src/data/seedData';
import fs from 'node:fs';
import { cleanToolEchoedAnswer, EMPTY_TOOL_ANSWER } from '../../src/hooks/chatAnswerCleanup';
import { syncDynamicViewportVariables } from '../../src/hooks/useDynamicViewport';

test('Stop cancels streaming without submitting a preserved composer draft', async (t) => {
  const dom = new Window({ url: 'http://localhost:3000' });
  const globals = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = new Map(
    globals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  );
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    IS_REACT_ACT_ENVIRONMENT: true
  })) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  const { createRoot } = await import('react-dom/client');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let submitCount = 0;
  const Harness = () => {
    const [streaming, setStreaming] = React.useState(true);
    return React.createElement(ChatComposer, {
      inputPrompt: 'Preserve this unsent draft',
      onChangePrompt: () => {},
      onSubmitPrompt: () => { submitCount += 1; },
      isStreaming: streaming,
      onStopStreaming: () => setStreaming(false)
    });
  };
  t.after(async () => {
    try {
      await act(async () => root.unmount());
      await dom.happyDOM.abort();
    } finally {
      for (const name of globals) {
        const descriptor = previous.get(name);
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  await act(async () => root.render(React.createElement(Harness)));
  const stop = Array.from(container.querySelectorAll('button'))
    .find((button) => button.textContent?.trim() === 'Stop');
  assert.ok(stop);
  const clickEvent = new dom.window.MouseEvent('click', {
    bubbles: true,
    cancelable: true
  }) as unknown as MouseEvent;
  await act(async () => stop.dispatchEvent(clickEvent));

  assert.equal(
    clickEvent.defaultPrevented,
    true,
    'Stop must cancel the click before the control becomes a submit button'
  );
  assert.equal(
    submitCount,
    0,
    'changing Stop into Send during the click must not submit the draft'
  );
  assert.equal(
    container.querySelector<HTMLTextAreaElement>('[aria-label="Prompt input"]')?.value,
    'Preserve this unsent draft'
  );
});

test('a manual pre-prompt title disables automatic naming', () => {
  assert.equal(orchestrator.chatOrchestrator.isAutomaticSessionTitle('New Chat'), true);
  assert.equal(orchestrator.chatOrchestrator.isAutomaticSessionTitle('Chat #12'), true);
  assert.equal(
    orchestrator.chatOrchestrator.isAutomaticSessionTitle('Quarterly planning'),
    false
  );
  assert.equal(
    orchestrator.chatOrchestrator.deriveSessionTitle(
      'Quarterly planning',
      0,
      'Summarize the current roadmap and risks.'
    ),
    'Quarterly planning'
  );
});

test('latest-response scrolling anchors the assistant header instead of the page bottom', () => {
  const dom = new Window({ url: 'http://localhost:3000' });
  const container = dom.document.createElement('div');
  const previous = dom.document.createElement('div');
  const latest = dom.document.createElement('div');
  previous.setAttribute('data-testid', 'structured-assistant-message');
  latest.setAttribute('data-testid', 'structured-assistant-message');
  container.append(previous, latest);
  container.scrollTop = 44;
  Object.defineProperty(container, 'scrollHeight', { value: 2000 });
  Object.defineProperty(container, 'getBoundingClientRect', {
    value: () => ({ top: 100 })
  });
  Object.defineProperty(latest, 'getBoundingClientRect', {
    value: () => ({ top: 420 })
  });
  const calls: ScrollToOptions[] = [];
  Object.defineProperty(container, 'scrollTo', {
    value: (options: ScrollToOptions) => calls.push(options)
  });

  assert.equal(
    scrollToLatestResponseStart(container as unknown as HTMLElement),
    true
  );
  assert.deepEqual(calls, [{ top: 364, behavior: 'auto' }]);
  assert.notEqual(calls[0].top, 2000);
});

test('a response start remains followed before it becomes tall enough to scroll', () => {
  const dom = new Window({ url: 'http://localhost:3000' });
  const container = dom.document.createElement('div');
  const response = dom.document.createElement('div');
  response.setAttribute('data-testid', 'structured-assistant-message');
  container.append(response);
  container.scrollTop = 0;
  Object.defineProperty(container, 'scrollHeight', { value: 600 });
  Object.defineProperty(container, 'clientHeight', { value: 800 });
  Object.defineProperty(container, 'getBoundingClientRect', {
    value: () => ({ top: 100 })
  });
  Object.defineProperty(response, 'getBoundingClientRect', {
    value: () => ({ top: 230 })
  });

  assert.equal(
    isAtLatestResponseStart(container as unknown as HTMLElement),
    true
  );
});

test('response scroll runway uses only the exact missing space', () => {
  const dom = new Window({ url: 'http://localhost:3000' });
  const container = dom.document.createElement('div');
  const response = dom.document.createElement('div');
  const runway = dom.document.createElement('div');
  response.setAttribute('data-testid', 'structured-assistant-message');
  runway.setAttribute('data-testid', 'response-scroll-runway');
  container.append(response, runway);
  container.scrollTop = 0;
  Object.defineProperty(container, 'scrollHeight', { value: 732 });
  Object.defineProperty(container, 'clientHeight', { value: 663 });
  Object.defineProperty(container, 'getBoundingClientRect', {
    value: () => ({ top: 100 })
  });
  Object.defineProperty(response, 'getBoundingClientRect', {
    value: () => ({ top: 230 })
  });
  Object.defineProperty(runway, 'getBoundingClientRect', {
    value: () => ({ height: 0 })
  });

  assert.equal(
    getRequiredResponseScrollRunwayHeight(container as unknown as HTMLElement),
    61
  );
});

test('workspace backup help explains the exported JSON contents and exclusions', () => {
  const markup = renderToStaticMarkup(
    React.createElement(DatabaseAndSnapshotsSettings, {
      storagePath: '.local-data/llmcp-db.json',
      databaseFilePath: '.local-data/llmcp-db.json',
      onSaveDatabasePath: async () => {},
      onExportWorkspaceJson: () => {},
      onImportWorkspaceJson: () => {}
    })
  );
  assert.ok(markup.includes('portable JSON snapshot'));
  assert.ok(markup.includes('not a raw copy of the workspace file'));
  assert.ok(markup.includes('Model weight files'));
  assert.ok(markup.includes('Import replaces the current workspace'));
});

test('short completed chats can place the composer directly below the response', () => {
  const messages: WorkspaceMessage[] = [
    { id: 'u', role: 'user', content: 'A short question.', createdAt: '2026-01-01' },
    { id: 'a', role: 'assistant', content: 'A short answer.', createdAt: '2026-01-01' }
  ];
  assert.equal(shouldFlowComposerBelowMessages(messages, false), true);
  assert.equal(shouldFlowComposerBelowMessages(messages, true), false);
  assert.equal(
    shouldFlowComposerBelowMessages(
      [
        ...messages,
        { id: 'u2', role: 'user', content: 'Another prompt.', createdAt: '2026-01-01' },
        { id: 'a2', role: 'assistant', content: 'Another answer.', createdAt: '2026-01-01' }
      ],
      false
    ),
    false
  );
});

test('shared UI controls provide readable touch targets and visible keyboard focus', () => {
  const css = fs.readFileSync('src/index.css', 'utf8');
  assert.ok(css.includes('button {'));
  assert.ok(css.includes('min-height: 2rem'));
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('outline: 2px solid var(--ic-accent-light)'));
});

test('mobile app shell follows the browser visual viewport above bottom controls', () => {
  const dom = new Window({ url: 'http://localhost:3000' });
  const root = dom.document.documentElement;
  syncDynamicViewportVariables(root as unknown as HTMLElement, {
    innerHeight: 844,
    visualViewport: {
      height: 612,
      offsetTop: 18
    } as VisualViewport
  });

  assert.equal(root.style.getPropertyValue('--visual-viewport-height'), '612px');
  assert.equal(root.style.getPropertyValue('--visual-viewport-top'), '18px');

  const css = fs.readFileSync('src/index.css', 'utf8');
  assert.ok(css.includes('height: var(--visual-viewport-height, 100dvh)'));
  assert.ok(css.includes('top: var(--visual-viewport-top, 0px)'));
  assert.ok(css.includes('env(safe-area-inset-bottom, 0px)'));
  assert.ok(css.includes('calc(var(--visual-viewport-height, 100dvh) * 0.28)'));
});

test('mobile scaling keeps forms zoom-safe and overlays inside the visual viewport', () => {
  const css = fs.readFileSync('src/index.css', 'utf8');
  assert.ok(css.includes('font-size: 1rem !important'));
  assert.ok(css.includes('.app-modal-backdrop'));
  assert.ok(css.includes('height: var(--visual-viewport-height, 100dvh)'));
  assert.ok(css.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
  assert.ok(css.includes('.chat-header-actions'));
  assert.ok(css.includes('env(safe-area-inset-bottom, 0px)'));
});

test('raw tool transcripts never replace the visible answer', () => {
  const output = 'Result excerpt\n' + 'source data '.repeat(80);
  const content = [
    '**Live Web Search & Reader** (Search: node lifecycle)',
    output,
    '**Calculator** (Expression: date(...))',
    'Unable to evaluate this expression.'
  ].join('\n\n');
  const cleaned = cleanToolEchoedAnswer(content, [{
    pluginId: 'web_search',
    pluginName: 'Live Web Search & Reader',
    inputSummary: 'Search: node lifecycle',
    outputSummary: output,
    durationMs: 100
  }]);
  assert.equal(cleaned, EMPTY_TOOL_ANSWER);
});

test('saved messages with legacy timestamp offsets still render', () => {
  const envelope = orchestrator.chatOrchestrator.buildProgrammaticResponseEnvelope({
    sessionId: 'sess-legacy',
    modelId: 'legacy-model',
    rawContent: 'Older saved answer.',
    timestamp: '2026-12-03T08:00:00-05:00'
  });
  assert.equal(envelope.timestamp, '2026-12-03T13:00:00.000Z');
  assert.equal(envelope.response, 'Older saved answer.');
});
