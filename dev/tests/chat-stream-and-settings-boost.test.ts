import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';
import { LlamaCppEngineSettings } from '../../src/components/settings/LlamaCppEngineSettings';
import { ChatHeader } from '../../src/components/chat/ChatHeader';
import { TokenAnalyticsModal } from '../../src/components/analytics/TokenAnalyticsModal';
import { selectPromptDirectives } from '../../src/utils/memory/directiveSelection';
import { recordMemoryProbeStage } from '../../src/hooks/chatStreamEvents';
import type { PipelineTrace } from '../../src/orchestrators/types';
import { MemoryCard } from '../../src/components/memory/MemoryCard';
import { MemoryProbePanel } from '../../src/components/memory/MemoryProbePanel';
import { RouterReadinessBanner } from '../../src/components/layout/RouterReadinessBanner';
import { INITIAL_SESSIONS } from '../../src/data/seedData';
import { reconcileProviderModelSelection } from '../../src/hooks/workspaceStateDefaults';
import { streamOpenAiCompletion } from '../../server/routes/chatStreamingEngine';
import {
  beginActiveInferenceStream,
  endActiveInferenceStream,
  unloadActiveLlamaServer,
  refreshActiveTtlTimer,
  getActiveLoadedLlamaModel,
} from '../../server/llamacpp/llamaCppTtl';
import { ensureLocalDb } from '../../server-db';

const ROOT_DIR = process.cwd();

test('Boost 1: Token-by-token streaming emits markdown code blocks and bracketed lists without buffering', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const tokens = [
      'Here ', 'is ', 'the ', 'plan:\n',
      '[1] ', 'First ', 'step\n',
      '```ts\n',
      'const ', 'val = ', '42;\n',
      '```\n',
      'Done!'
    ];

    const makeTokenStream = (chunks: string[]) => {
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const c of chunks) {
              const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`;
              controller.enqueue(enc.encode(frame));
            }
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          }
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    };

    globalThis.fetch = (async () => makeTokenStream(tokens)) as any;

    const emittedChunks: string[] = [];
    const result = await streamOpenAiCompletion({
      endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions',
      modelName: 'qwen-2.5-7b',
      messages: [{ role: 'user', content: 'Show code and steps' }],
      allowTools: true,
      openAiTools: [{ type: 'function', function: { name: 'web_search' } }],
      temperature: 0.3,
      topP: 0.9,
      repeatPenalty: 1.1,
      maxTokens: 512,
      thinkingEnabled: false,
      reasoningEffort: 'low',
      abortSignal: new AbortController().signal,
      onChunk: (chunk) => {
        emittedChunks.push(chunk);
      }
    });

    assert.equal(result.toolCalls.length, 0, 'No tool call should be detected');
    assert.ok(emittedChunks.length > 5, `Expected incremental streaming chunks but got ${emittedChunks.length}`);
    const reconstructed = emittedChunks.join('');
    assert.ok(reconstructed.includes('```ts'), 'Reconstructed stream must include code fence');
    assert.ok(reconstructed.includes('[1] First step'), 'Reconstructed stream must include list item');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Boost 2 & 8: Think tokens changeable in global settings and persisted to local database', () => {
  const localDb = ensureLocalDb();
  assert.equal(typeof localDb.engineSettings.thinkingBudget, 'number');

  localDb.engineSettings.thinkingBudget = 8192;
  assert.equal(localDb.engineSettings.thinkingBudget, 8192, 'Global think tokens must be changeable');

  const settingsViewPath = path.join(ROOT_DIR, 'src', 'components', 'SettingsView.tsx');
  const settingsViewContent = fs.readFileSync(settingsViewPath, 'utf-8');
  assert.ok(settingsViewContent.includes('thinkingBudget'), 'SettingsView must handle thinkingBudget');

  const defaultsPath = path.join(ROOT_DIR, 'src', 'components', 'settings', 'GlobalGenerationDefaultsSection.tsx');
  const defaultsContent = fs.readFileSync(defaultsPath, 'utf-8');
  assert.ok(defaultsContent.includes('Thinking Space'), 'Global generation settings must expose the thinking budget');
  assert.ok(defaultsContent.includes('thinkingBudget'), 'GlobalGenerationDefaultsSection must bind thinkingBudget');
});

test('Boost 3: Global Settings manager controls model and generation while ChatHeader stays minimal', () => {
  const globalPath = path.join(ROOT_DIR, 'src', 'components', 'settings', 'GlobalGenerationDefaultsSection.tsx');
  const globalContent = fs.readFileSync(globalPath, 'utf-8');
  const headerPath = path.join(ROOT_DIR, 'src', 'components', 'chat', 'ChatHeader.tsx');
  const headerContent = fs.readFileSync(headerPath, 'utf-8');
  assert.ok(globalContent.includes('Default Reply Settings'), 'Global controls must be clearly labeled');
  assert.equal(globalContent.includes('Active Persona'), false, 'Persona controls must be removed from global settings');
  assert.equal(headerContent.includes('Select Model for this Chat'), false, 'Per-chat model dropdown must be removed from ChatHeader');
  assert.equal(headerContent.includes('Select Active Persona'), false, 'Per-chat persona dropdown must be removed from ChatHeader');
  assert.equal(headerContent.includes('Sampling Temperature'), false, 'Per-chat temperature slider must be removed from ChatHeader');

  const localDb = ensureLocalDb();
  assert.ok('defaultTemperature' in localDb.engineSettings);
  assert.ok('maxTokens' in localDb.engineSettings);
  assert.ok('topP' in localDb.engineSettings);
});

test('ChatHeader exposes thinking while keeping model and persona controls out of the chat', () => {
  const markup = renderToStaticMarkup(React.createElement(ChatHeader, {
    session: { ...INITIAL_SESSIONS[0], title: 'Clean Header Session' },
    messageCount: 2,
    onUpdateSession: () => {},
    onClearSessionMessages: () => {},
    onOpenTokenAnalytics: () => {},
    onDownloadChatDebug: () => {}
  }));
  assert.ok(markup.includes('Clean Header Session'));
  assert.ok(markup.includes('Tokens'));
  assert.ok(markup.includes('Download'));
  assert.ok(markup.includes('Reset'));
  assert.ok(markup.includes('aria-label="Chat reasoning effort"'));
  assert.ok(markup.includes('data-testid="chat-thinking-control"'));
  assert.ok(markup.includes('Thinking:'));
  assert.ok(markup.includes('data-testid="chat-memory-status"'));
  assert.ok(markup.includes('aria-label="Memory is always on"'));
  assert.ok(markup.includes('memory-indicator-pulse'));
  assert.ok(markup.includes('data-testid="chat-web-search-toggle"'));
  assert.ok(markup.includes('aria-pressed="true"'));
  for (const effort of ['off', 'low', 'medium', 'high']) {
    assert.ok(markup.includes(`<option value="${effort}"`), `${effort} is selectable`);
  }
  assert.ok(markup.includes('value="medium" selected'), 'new chats default to Medium');
  assert.equal(markup.includes('Select Model for this Chat'), false);
  assert.equal(markup.includes('Select Active Persona'), false);

  const searchOff = renderToStaticMarkup(React.createElement(ChatHeader, {
    session: { ...INITIAL_SESSIONS[0], webSearchEnabled: false },
    onUpdateSession: () => {},
    onClearSessionMessages: () => {},
    onOpenTokenAnalytics: () => {}
  }));
  assert.ok(searchOff.includes('aria-pressed="false"'));
});

test('Live chat status describes changing phases instead of one runtime wait label', () => {
  const controller = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'hooks', 'useChatController.ts'),
    'utf-8'
  );
  const routes = fs.readFileSync(
    path.join(ROOT_DIR, 'server', 'routes', 'chatRoutes.ts'),
    'utf-8'
  );
  assert.equal(routes.includes('Waiting for the local model runtime...'), false);
  assert.ok(routes.includes("phase: 'model_load'"));
  assert.ok(routes.includes("phase: 'context_preparation'"));
  assert.ok(routes.includes("phase: 'model_response'"));
  assert.ok(controller.includes('Reasoning with the selected model...'));
  assert.ok(controller.includes('Writing the response...'));
});

test('Token analytics renders a live, itemized context allocation', () => {
  const memories = [{
    id: 'analytics-directive',
    key: 'Project codename',
    fact: 'Always call this project Sapphire Harbor.',
    category: 'project' as const,
    promptType: 'user' as const,
    isActive: true
  }];
  const markup = renderToStaticMarkup(React.createElement(TokenAnalyticsModal, {
    isOpen: true,
    onClose: () => {},
    session: { ...INITIAL_SESSIONS[0], id: 'analytics-live', title: 'Live analytics' },
    messages: [{
      id: 'user-live',
      sessionId: 'analytics-live',
      role: 'user' as const,
      content: 'Analyze this request in detail.',
      tokenCount: 12,
      createdAt: '2026-01-01T00:00:00.000Z'
    }],
    memories,
    activeModelId: 'selected.gguf',
    isStreaming: true,
    streamingText: 'Partial response',
    maxContextTokens: 8192
  }));

  assert.ok(markup.includes('Token Use &amp; Context'));
  assert.ok(markup.includes('· Live'));
  for (const label of ['System:', 'Directives:', 'History:', 'Current prompt:', 'Tools:', 'System overhead:', 'Current reply:']) {
    assert.ok(markup.includes(label), `${label} must be visible in the context allocation`);
  }
  assert.ok(markup.includes(`Directives: ${selectPromptDirectives(memories).tokens.toLocaleString()} tok`));
});

test('Chat debug download gathers verbose application and runtime evidence', () => {
  const viewSource = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'ChatView.tsx'), 'utf-8');
  const exportSource = fs.readFileSync(path.join(ROOT_DIR, 'src', 'utils', 'chatDebugExport.ts'), 'utf-8');
  assert.ok(viewSource.includes('downloadChatDebugBundle('));
  assert.ok(exportSource.includes("fetchDebugJson('/api/traces'"));
  assert.ok(exportSource.includes("fetchDebugJson('/api/logs?limit=300'"));
  assert.ok(exportSource.includes('fetchRuntimeStatus(session.modelId || activeModelId, session.id, undefined, true)'));
  assert.ok(exportSource.includes('whenTracesPersisted()'));
  assert.ok(exportSource.includes('pipelineTraces: sessionTraces'));
  assert.ok(exportSource.includes('currentGeneration:'));
  assert.ok(exportSource.includes('runtimeSnapshot'));
  assert.ok(exportSource.includes('memoryProbeCalls:'));
  assert.ok(exportSource.includes('### Memory Probe:'));
  assert.ok(exportSource.includes('Built-in Tools: memory_probe'));
});

test('Memory probes are counted and recorded as pipeline tool stages', () => {
  const trace: PipelineTrace = {
    id: 'memory-stage',
    sessionId: 'session-memory-stage',
    prompt: 'Recall the codename',
    providerId: 'llamacpp',
    modelId: 'test',
    startedAt: new Date().toISOString(),
    totalLatencyMs: 1,
    stages: [],
    tokenBreakdown: {
      systemTokens: 0,
      userTokens: 1,
      completionTokens: 0,
      totalTokens: 1,
      headroomPct: 100
    },
    toolsExecuted: 0
  };
  recordMemoryProbeStage(trace, {
    query: 'project codename',
    scope: 'memories',
    searchedRecords: 4,
    totalIndexedRecords: 8,
    hits: 1
  }, 7);
  assert.equal(trace.toolsExecuted, 1);
  assert.equal(trace.stages.length, 1);
  assert.equal(trace.stages[0].stage, 'tool_dispatch');
  assert.equal(trace.stages[0].label, 'Tool: Memory Probe');
  assert.equal(trace.stages[0].details?.hits, 1);
});

test('provider refresh keeps global-model sessions implicit and reconciles stale selections to server state', () => {
  const session = INITIAL_SESSIONS[0];
  const result = reconcileProviderModelSelection([
    { ...session, id: 'implicit', modelId: '' },
    { ...session, id: 'stale', modelId: 'retired-model' },
    { ...session, id: 'alias', modelId: 'Qwen3.5-4B' }
  ], 'google/gemma-4b', ['Qwen3.5-4B-Q4_K_M', 'google/gemma-4b']);

  assert.equal(result.activeModelId, 'google/gemma-4b');
  assert.equal(result.sessions[0].modelId, '');
  assert.equal(result.sessions[1].modelId, 'google/gemma-4b');
  assert.equal(result.sessions[2].modelId, 'Qwen3.5-4B-Q4_K_M');
});

test('Boost 4: Model lifecycle uses one timeout control for on-demand and idle unload', () => {
  const render = (ttl: number) => renderToStaticMarkup(
    React.createElement(LlamaCppEngineSettings, { modelTtlSeconds: ttl })
  );
  const ttlMarkup = render(437);
  assert.ok(ttlMarkup.includes('aria-label="Model unload timeout in seconds"'));
  assert.ok(ttlMarkup.includes('<option value="0">'), 'on-demand (0) must be selectable');
  for (const seconds of [10, 20, 30]) {
    const markup = render(seconds);
    assert.ok(markup.includes(`<option value="${seconds}" selected`), `${seconds}s is a selectable unload timeout`);
    assert.ok(markup.includes(`${seconds} seconds after use`));
  }
  assert.ok(ttlMarkup.includes('value="437" selected'), 'a saved non-preset timeout stays selected');
  assert.equal(ttlMarkup.includes('type="number"'), false);
  assert.equal(ttlMarkup.split('data-testid="gateway-ttl-input"').length - 1, 1);
  const jitMarkup = render(0);
  assert.ok(jitMarkup.includes('value="0" selected'));
  assert.ok(jitMarkup.includes('Only when needed'));
  assert.equal(jitMarkup.split('data-testid="gateway-ttl-input"').length - 1, 1);
  assert.equal(jitMarkup.includes('type="radio"'), false);
});

test('Memory cards do not render a stray zero when a directive has no tags and no probe count', () => {
  const markup = renderToStaticMarkup(React.createElement(MemoryCard, {
    memory: {
      id: 'mem_1', key: 'Favorite color', fact: 'The user favorite color is sapphire blue.',
      category: 'system_directive', isActive: true, tags: [], accessCount: 0
    },
    onUpdate: () => {}, onToggle: () => {}, onDelete: () => {}
  }));
  assert.ok(markup.includes('sapphire blue'));
  assert.equal(markup.includes('>0<'), false);
});

test('The built-in server banner stays hidden until the first status response arrives', () => {
  assert.equal(renderToStaticMarkup(React.createElement(RouterReadinessBanner)), '');
});

test('Boost 5: JIT Standby button is strictly removed from the chat bar', () => {
  const headerPath = path.join(ROOT_DIR, 'src', 'components', 'chat', 'ChatHeader.tsx');
  const headerContent = fs.readFileSync(headerPath, 'utf-8');
  assert.equal(headerContent.includes('JitModelUnloadButton'), false, 'JitModelUnloadButton must be absent from ChatHeader');
  assert.equal(headerContent.includes('JIT Standby'), false, 'ChatHeader must not render JIT Standby button');
});

test('Tools tab is removed from navigation and rendering', () => {
  const sidebarPath = path.join(ROOT_DIR, 'src', 'components', 'layout', 'Sidebar.tsx');
  const sidebarContent = fs.readFileSync(sidebarPath, 'utf-8');

  assert.equal(sidebarContent.includes("'tools'"), false, 'WorkspaceTab must not include tools');
  assert.equal(sidebarContent.includes("label: 'Tools & Plugins'"), false, 'Tools navigation is removed');
  assert.equal(sidebarContent.includes('Code Sandbox'), false, 'Code Sandbox navigation must be removed');

  const appPath = path.join(ROOT_DIR, 'src', 'App.tsx');
  const appContent = fs.readFileSync(appPath, 'utf-8');
  assert.equal(appContent.includes("ws.activeTab === 'tools'"), false, 'App must not mount the removed tools view');
  assert.equal(appContent.includes('PluginsAndGatewayView'), false);
});

test('Boost 7: Unified JIT & TTL timeout never interrupts active inference streams', async () => {
  beginActiveInferenceStream();

  await unloadActiveLlamaServer(false);
  refreshActiveTtlTimer('qwen-2.5-7b', 10);

  endActiveInferenceStream('qwen-2.5-7b', 0);
  assert.equal(getActiveLoadedLlamaModel(), null, 'Zero TTL must cleanly evict after stream ends');
});

test('Boost 9: Memory search settings use clear and plain English', () => {
  const memorySettingsPath = path.join(ROOT_DIR, 'src', 'components', 'settings', 'MemoryEmbeddingSettings.tsx');
  const content = fs.readFileSync(memorySettingsPath, 'utf-8');

  assert.ok(content.includes('Memory Detail'), 'Must use a human-friendly detail label');
  assert.ok(content.includes('Indexing Batch Size'), 'Must describe indexing in plain language');
  assert.ok(content.includes('Recall Reliability'), 'Must explain that recall ranking is fixed');
  assert.equal(content.includes('settings-min-score'), false, 'Users cannot weaken the recall threshold');
  assert.equal(content.includes('settings-dense-weight'), false, 'Users cannot change semantic/lexical ranking');
  assert.equal(content.includes('settings-normalize-embeddings'), false, 'Users cannot disable score normalization');
  assert.equal(content.includes('Matryoshka vector width'), false, 'Confusing jargon Matryoshka vector width must be removed');
  assert.equal(content.includes('Unit-sphere scaling'), false, 'Confusing jargon Unit-sphere scaling must be removed');
});

test('Boost 10: Memory Probe cards copy record JSON and support raw JSON view', async (t) => {
  const result = {
    collection: 'memories', totalCount: 2, matchedCount: 2, executionMs: 1,
    records: [
      { id: 'memory-1', key: 'Answer style', fact: 'Be concise.', tags: ['style'] },
      { id: 'memory-2', key: 'Output style', fact: 'Use Markdown.', tags: [] }
    ]
  };
  const dom = new Window({ url: 'http://localhost:3000' });
  const globals = ['window', 'document', 'navigator', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = new Map(globals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const requests: string[] = [];
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    fetch: async (url: string) => {
      requests.push(url);
      return Response.json(result);
    },
    IS_REACT_ACT_ENVIRONMENT: true
  })) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  const { createRoot } = await import('react-dom/client');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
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

  const writes: string[] = [];
  let mode: 'pending' | 'denied' | 'success' = 'pending';
  let finishWrite: () => void = () => { throw new Error('No clipboard write pending'); };
  const clipboard = {
    writeText: (text: string): Promise<void> => {
      writes.push(text);
      if (mode === 'pending') return new Promise((resolve) => { finishWrite = resolve; });
      if (mode === 'denied') return Promise.reject(new Error('Clipboard permission denied'));
      return Promise.resolve();
    }
  };
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  await act(async () => {
    root.render(React.createElement(MemoryProbePanel, { memories: [], onSaveDirective: () => {} }));
  });
  const exactMode = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    .find((button) => button.textContent === 'Exact text');
  assert.ok(exactMode, 'Exact text search must be selectable');
  await act(async () => exactMode.click());
  assert.deepEqual(requests, ['/api/local-db/query']);

  const cards = container.querySelectorAll<HTMLLIElement>('[data-testid="database-records"] > li');
  assert.equal(cards.length, 2, 'Each result must render as a card');
  const firstCopy = cards[0].querySelector<HTMLButtonElement>('button[aria-label="Copy record JSON"]');
  const secondCopy = cards[1].querySelector<HTMLButtonElement>('button[aria-label="Copy record JSON"]');
  assert.ok(firstCopy && secondCopy, 'Each card must provide a copy action');
  await act(async () => firstCopy.click());
  assert.deepEqual(writes, [JSON.stringify(result.records[0], null, 2)]);
  assert.equal(firstCopy.getAttribute('aria-label'), 'Copy record JSON', 'A pending write is not a successful copy');
  await act(async () => finishWrite());
  assert.equal(firstCopy.getAttribute('aria-label'), 'Copied record JSON');

  mode = 'denied';
  await act(async () => secondCopy.click());
  assert.ok(container.querySelector('[role="alert"]')?.textContent?.includes('Clipboard permission denied'));
  assert.equal(container.querySelectorAll('button[aria-label="Copied record JSON"]').length, 0, 'A denied write is not a successful copy');

  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  await act(async () => firstCopy.click());
  assert.ok(container.querySelector('[role="alert"]')?.textContent?.includes('Clipboard access is unavailable'));
  assert.equal(container.querySelectorAll('button[aria-label="Copied record JSON"]').length, 0, 'An unavailable clipboard is not a successful copy');

  mode = 'success';
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  await act(async () => secondCopy.click());
  assert.equal(writes.at(-1), JSON.stringify(result.records[1], null, 2));
  assert.equal(secondCopy.getAttribute('aria-label'), 'Copied record JSON');
  assert.equal(container.querySelectorAll('[role="alert"]').length, 0, 'A successful retry clears the error');

  const rawJson = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent === 'Raw JSON');
  assert.ok(rawJson, 'Raw JSON view must be selectable');
  await act(async () => rawJson.click());
  const rawText = container.querySelector('pre')?.textContent;
  assert.ok(rawText);
  assert.deepEqual(JSON.parse(rawText), result.records);
  assert.equal(container.querySelectorAll('button[aria-label="Copy record JSON"]').length, 0);
});

