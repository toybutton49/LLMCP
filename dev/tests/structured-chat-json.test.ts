import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatView } from '../../src/components/ChatView';
import { ChatComposer } from '../../src/components/chat/ChatComposer';
import { MarkdownContent } from '../../src/components/chat/MarkdownContent';
import { StructuredJsonMessage } from '../../src/components/chat/StructuredJsonMessage';
import { GlobalGenerationDefaultsSection } from '../../src/components/settings/GlobalGenerationDefaultsSection';
import { GgufAndHardwareSection } from '../../src/components/settings/GgufAndHardwareSection';
import { MemoryEmbeddingSettings } from '../../src/components/settings/MemoryEmbeddingSettings';
import { MEMORY_EMBEDDING_DEFAULTS } from '../../src/data/runtimeDefaults';
import { DatabaseAndSnapshotsSettings } from '../../src/components/settings/DatabaseAndSnapshotsSettings';
import { composeSystemInstruction } from '../../src/utils/promptAndMutations';
import { GENERATION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { DEFAULT_BRANDING, INITIAL_SESSIONS } from '../../src/data/seedData';
import {
  buildProgrammaticPromptEnvelope,
  buildProgrammaticResponseEnvelope,
  parseProgrammaticPromptEnvelope,
  parseProgrammaticResponseEnvelope
} from '../../src/utils/structuredChatEnvelope';
import { orchestrator } from '../../src/orchestrators';
import { parseChatPromptRequest } from '../../server/routes/chatPromptRequest';
import { buildChatStreamRequestBody } from '../../src/hooks/modelLoadCommand';

function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  let current = '';
  for (const char of text.toLowerCase()) {
    const isWordChar = (char >= 'a' && char <= 'z') || (char >= '0' && char <= '9');
    if (isWordChar) {
      current += char;
    } else if (current) {
      words.add(current);
      current = '';
    }
  }
  if (current) words.add(current);
  return words;
}

function removedFeatureMentions(text: string, extraWords: string[] = []): string[] {
  const words = wordsOf(text);
  const lower = text.toLowerCase();
  const hits = ['rag', 'ocr', ...extraWords].filter((word) => words.has(word));
  if (lower.includes('file repo')) hits.push('file repo');
  return hits;
}

describe('Programmatic Prompt & Response Structure (Non-JSON Chat UI)', () => {
  it('sends the selected reasoning mode in both the exact prompt envelope and request fields', () => {
    for (const [thinkingEnabled, reasoningEffort] of [[false, 'low'], [true, 'high'], [true, 'medium']] as const) {
      const session = { ...INITIAL_SESSIONS[0], thinkingEnabled, reasoningEffort };
      const structuredEnvelope = buildProgrammaticPromptEnvelope({
        sessionId: session.id, modelId: 'test-model', prompt: 'Hello',
        thinkingEnabled, reasoningEffort, temperature: session.temperature, enabledTools: []
      });
      const request = buildChatStreamRequestBody({
        sessionId: session.id, structuredEnvelope, session, modelId: 'test-model', prompt: 'Hello',
        contextPayload: { history: [], messages: [{ role: 'user', content: 'Hello' }], preparedSystemPrompt: '' },
        maxTokens: 512, ttlSeconds: 20, enabledPluginIds: [], forceWebGrounding: false
      });
      assert.equal(request.thinkingEnabled, thinkingEnabled);
      assert.equal(request.enableThinking, thinkingEnabled);
      assert.equal(request.reasoningEffort, reasoningEffort);
      assert.equal(request.ttlSeconds, 20);
      assert.doesNotThrow(() => parseChatPromptRequest(request));
    }
  });
  it('renders the composer and streamed message with the connected chat props', () => {
    const props: React.ComponentProps<typeof ChatView> = {
      inputPrompt: '',
      onDraftChange: () => {},
      branding: DEFAULT_BRANDING,
      session: INITIAL_SESSIONS[0],
      messages: [],
      activeProviderId: 'llamacpp',
      activeModelId: 'test-model',
      memories: [],
      isStreaming: true,
      streamingText: '<think>Checking</think>Streaming answer',
      liveToolResults: [{
        pluginId: 'memory_probe',
        pluginName: 'Memory Probe',
        inputSummary: 'Nomic vector probe',
        outputSummary: 'CUID:cuid_memory_test',
        durationMs: 2
      }],
      onSendMessage: async () => {},
      onStopStreaming: () => {},
      onDeleteMessage: () => {},
      onEditMessage: () => {},
      onForkSession: () => {},
      onRegenerateLastResponse: () => {},
      onSaveMemoryCandidate: () => {},
      onUpdateSession: () => {},
      onClearSessionMessages: () => {}
    };
    const markup = renderToStaticMarkup(React.createElement(ChatView, props));
    assert.ok(markup.includes('Prompt input'));
    assert.ok(markup.includes('Streaming answer'));
    assert.ok(markup.includes('Checking'));
    assert.equal(markup.split('data-testid="chat-web-search-toggle"').length - 1, 1);
    assert.equal(markup.split('data-testid="chat-memory-status"').length - 1, 1);
    assert.equal(markup.split('aria-label="Chat reasoning effort"').length - 1, 1);
    assert.ok(!markup.includes('LLMCP Octopus Logo'));

    const emptyChat = renderToStaticMarkup(React.createElement(ChatView, {
      ...props, isStreaming: false, streamingText: ''
    }));
    assert.ok(emptyChat.includes('/assets/logos/llmcp-octopus.jpg'));
    assert.ok(emptyChat.includes('LLMCP octopus mark'));
    assert.ok(emptyChat.indexOf('LLMCP Octopus Logo') < emptyChat.indexOf('Your local AI assistant'));
  });

  it('builds a deterministic programmatic prompt envelope for backend and chat pipeline integrity', () => {
    const env = buildProgrammaticPromptEnvelope({
      sessionId: 'sess_test_1',
      modelId: 'Qwen3-8B-Q4_K_M.gguf',
      prompt: 'Analyze the Octo Heart vector store latency.',
      temperature: 0.25,
      thinkingEnabled: true,
      reasoningEffort: 'high',
      enabledTools: ['precision_calculator']
    });

    assert.equal(env.schemaVersion, '2.0');
    assert.equal(env.role, 'user');
    assert.equal(env.sessionId, 'sess_test_1');
    assert.equal(env.modelId, 'Qwen3-8B-Q4_K_M.gguf');
    assert.equal(env.prompt, 'Analyze the Octo Heart vector store latency.');
    assert.equal(env.temperature, 0.25);
    assert.equal(env.thinkingEnabled, true);
    assert.equal(env.reasoningEffort, 'high');
    assert.deepEqual(env.enabledTools, ['precision_calculator']);
    assert.equal(Object.hasOwn(env, 'contextFlags'), false);
    assert.equal(Reflect.set(env, 'role', 'assistant'), false);
    assert.equal(Reflect.set(env, 'schemaVersion', '3.0'), false);
    assert.equal(Reflect.set(env, 'newField', true), false);
    env.prompt = 'The prompt data can change without altering its structure.';
    assert.equal(parseProgrammaticPromptEnvelope(env).prompt, env.prompt);

    const toolsOff = buildProgrammaticPromptEnvelope({
      sessionId: 'sess_test_1',
      modelId: 'Qwen3-8B-Q4_K_M.gguf',
      prompt: 'A prompt with optional tools disabled.',
      enabledTools: []
    });
    assert.equal(Object.hasOwn(toolsOff, 'enabledTools'), false, 'Disabled tools are omitted from prompt JSON');
  });

  it('validates exact JSON prompt fields while accepting mutable session data', () => {
    const prompt = 'Use the latest saved workspace context.';
    const structuredEnvelope = buildProgrammaticPromptEnvelope({
      sessionId: 'session-mutated-23',
      modelId: 'local-qwen-7b',
      prompt,
      temperature: 0.4,
      enabledTools: ['precision_calculator']
    });
    const request = {
      sessionId: structuredEnvelope.sessionId,
      modelId: structuredEnvelope.modelId,
      prompt,
      structuredEnvelope,
      messages: [{ role: 'user', content: prompt }],
      temperature: structuredEnvelope.temperature,
      thinkingEnabled: structuredEnvelope.thinkingEnabled,
      reasoningEffort: structuredEnvelope.reasoningEffort
    };

    assert.equal(parseChatPromptRequest(request).sessionId, 'session-mutated-23');
    assert.equal(parseChatPromptRequest(request).structuredEnvelope.prompt, prompt);
    assert.throws(() => parseProgrammaticPromptEnvelope({
      ...structuredEnvelope,
      unexpectedField: true
    }), (error) => error instanceof Error && error.message.includes('exact structured JSON envelope'));
    assert.throws(() => parseChatPromptRequest({ ...request, prompt: 'Different content' }),
      (error) => error instanceof Error && error.message.includes('do not match'));
    assert.throws(() => buildProgrammaticPromptEnvelope({
      sessionId: '',
      modelId: 'local-qwen-7b',
      prompt
    }), (error) => error instanceof Error && error.message.includes('requires a session ID'));
  });

  it('demultiplexes thinking traces and builds a deterministic programmatic response envelope without breaking on partial streams or aborted turns', () => {
    const streamingEnv = orchestrator.chatOrchestrator.buildProgrammaticResponseEnvelope({
      sessionId: 'sess_test_1',
      modelId: 'Qwen3-8B-Q4_K_M.gguf',
      rawContent: '<think>Evaluating cosine similarity bounds</think>Sub-10ms vector lookup confirmed.',
      isStreaming: false,
      latencyMs: 500,
      tokenCount: 25
    });

    assert.equal(streamingEnv.schemaVersion, '1.0');
    assert.equal(streamingEnv.role, 'assistant');
    assert.equal(streamingEnv.status, 'completed');
    assert.equal(streamingEnv.reasoning, 'Evaluating cosine similarity bounds');
    assert.equal(streamingEnv.response, 'Sub-10ms vector lookup confirmed.');
    assert.equal(streamingEnv.metrics.tokens, 25);
    assert.equal(streamingEnv.metrics.latencyMs, 500);
    assert.equal(streamingEnv.metrics.tokPerSec, 50);

    const timedEnv = orchestrator.chatOrchestrator.buildProgrammaticResponseEnvelope({
      sessionId: 'sess_test_1',
      modelId: 'Qwen3-8B-Q4_K_M.gguf',
      rawContent: 'Answer after a cold model load.',
      latencyMs: 18000,
      generationMs: 4000,
      tokenCount: 40
    });
    assert.equal(timedEnv.metrics.latencyMs, 18000);
    assert.equal(timedEnv.metrics.tokPerSec, 10, 'tok/s uses generation time, not load-inclusive latency');

    const abortedEnv = orchestrator.chatOrchestrator.buildProgrammaticResponseEnvelope({
      sessionId: 'sess_test_1',
      modelId: 'Qwen3-8B-Q4_K_M.gguf',
      rawContent: 'Partial output\n\n*[Generation stopped by operator]*',
      isStreaming: false
    });
    assert.equal(abortedEnv.status, 'aborted');
  });

  it('StructuredJsonMessage renders human-readable Markdown and never parses message content as JSON in chat', () => {
    const filePath = path.resolve(process.cwd(), 'src/components/chat/StructuredJsonMessage.tsx');
    assert.equal(fs.existsSync(filePath), true, 'StructuredJsonMessage.tsx must exist');

    const content = fs.readFileSync(filePath, 'utf-8');
    assert.ok(content.includes('structured-user-message'), 'Must render user message testid');
    assert.ok(content.includes('structured-assistant-message'), 'Must render assistant message testid');
    assert.ok(content.includes('buildProgrammaticResponseEnvelope'), 'Must use programmatic response envelope');
    assert.ok(!content.includes('JSON.parse('), 'Must never parse chat message text as JSON in UI');
    assert.ok(!content.includes('tryParseJsonObject'), 'Must not attempt JSON parsing on chat content');
    assert.ok(content.includes('MarkdownContent'), 'Must render clean Markdown content');
    assert.ok(content.includes('SourceVerificationDrawer'), 'Must preserve SourceVerificationDrawer');
    assert.ok(content.includes('edit-message-btn'), 'Must support inline message editing');
    assert.ok(content.includes('save-and-resend-btn'), 'Must support Save & Resend on edited user prompts');
    assert.ok(content.includes('save-assistant-edit-btn'), 'Must support saving edited assistant responses');
  });

  it('ChatMessageList delegates message rendering and inline editing to StructuredJsonMessage', () => {
    const listPath = path.resolve(process.cwd(), 'src/components/chat/ChatMessageList.tsx');
    const content = fs.readFileSync(listPath, 'utf-8');
    assert.ok(content.includes('StructuredJsonMessage'), 'ChatMessageList must use StructuredJsonMessage');
    assert.ok(content.includes('onEditMessage'), 'ChatMessageList must wire onEditMessage');
  });

  it('edit and resend warns before discarding later messages', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'chat', 'ChatMessageList.tsx'), 'utf-8');
    assert.ok(source.includes('edit-resend-confirmation'));
    assert.ok(source.includes('Resend edited prompt?'));
    assert.ok(source.includes('removes every later message'));
  });

  it('ChatComposer provides a clean prompt input box without raw JSON key chrome', () => {
    const composerPath = path.resolve(process.cwd(), 'src/components/chat/ChatComposer.tsx');
    const content = fs.readFileSync(composerPath, 'utf-8');
    assert.ok(content.includes('structured-json-composer'), 'ChatComposer must include structured-json-composer testid');
    assert.ok(!content.includes('"prompt":'), 'ChatComposer must not display raw JSON key prefix in UI');
  });

  it('renders composer context meter as a non-clickable status readout rather than a modal button', () => {
    const markup = renderToStaticMarkup(
      React.createElement(ChatComposer, {
        inputPrompt: '',
        onChangePrompt: () => {},
        onSubmitPrompt: () => {},
        isStreaming: false,
        sessionUsedTokens: 512,
        maxContextTokens: 8192
      })
    );
    assert.ok(
      markup.includes('<div role="status" aria-label="Active context usage" data-testid="composer-context-meter"'),
      'Context meter must be a non-clickable status div'
    );
    assert.equal(markup.includes('Click for breakdown'), false, 'Context meter tooltip must not invite clicking');
    assert.equal(markup.includes('Reasoning:'), false, 'reasoning control stays in the chat header only');
    assert.equal(markup.includes('Memory'), false, 'always-on memory indicator stays in the chat header only');
    assert.equal(markup.includes('Web Search'), false, 'web search toggle stays in the chat header only');
    assert.equal(markup.includes('Choose which optional tools'), false, 'system tools have no user toggles');
    assert.equal(markup.includes('calculator'), false);
    assert.equal(markup.includes('system_context'), false);

    const overflow = renderToStaticMarkup(
      React.createElement(ChatComposer, {
        inputPrompt: 'a '.repeat(12000),
        onChangePrompt: () => {},
        onSubmitPrompt: () => {},
        isStreaming: false,
        sessionUsedTokens: 8667,
        maxContextTokens: 8192
      })
    );
    assert.ok(overflow.includes('8,192 / 8,192 (100%)'));
    assert.ok(overflow.includes('too long'));
  });

  it('keeps prompt and response shapes sealed while permitting validated data updates', () => {
    const prompt = buildProgrammaticPromptEnvelope({ sessionId: 's1', modelId: 'm1', prompt: 'First prompt' });
    prompt.prompt = 'Second prompt';
    assert.equal(parseProgrammaticPromptEnvelope(prompt).prompt, 'Second prompt');
    assert.equal(Reflect.set(prompt, 'extraField', true), false);
    assert.equal(Reflect.deleteProperty(prompt, 'prompt'), false);
    assert.throws(() => parseProgrammaticPromptEnvelope({ ...prompt, extraField: true }), (error: Error) => error.message.includes('exact structured'));
    const response = buildProgrammaticResponseEnvelope({
      sessionId: 's1', modelId: 'm1', cleanContent: 'First answer',
      toolInvocations: [{ pluginId: 'system_context', pluginName: 'System context', inputSummary: '{}', outputSummary: 'Clock', durationMs: 1 }]
    });
    response.response = 'Second answer';
    response.metrics.tokens = 25;
    assert.equal(parseProgrammaticResponseEnvelope(response).response, 'Second answer');
    assert.equal(Reflect.set(response, 'role', 'user'), false);
    assert.equal(Reflect.set(response, 'schemaVersion', '2.0'), false);
    assert.equal(Reflect.set(response, 'extraField', true), false);
    assert.equal(Reflect.deleteProperty(response.metrics, 'tokens'), false);
    assert.equal(Reflect.set(response.tools[0], 'extraField', true), false);
    for (const invalid of [
      { ...response, extraField: true },
      { ...response, metrics: { ...response.metrics, extra: 1 } },
      { ...response, metrics: { ...response.metrics, tokens: -1 } },
      { ...response, tools: [{ ...response.tools[0], extra: true }] }
    ]) assert.throws(() => parseProgrammaticResponseEnvelope(invalid), (error: Error) => error.message.includes('Chat response'));
  });

  it('formats structured response sections, tables, callouts, quotes, and inline citations cleanly', () => {
    const sysInstruction = composeSystemInstruction({
      preparedSystemPrompt: '',
      memories: [],
      toolResults: []
    });

    assert.ok(sysInstruction.includes('Standard Response Format & Visual Layout'));
    assert.ok(sysInstruction.includes('# On-Demand Vector Memory Retrieval'));
    assert.equal(sysInstruction.includes('Bottom Line:'), false);
    assert.equal(sysInstruction.includes('e.g. [Source:'), false, 'no placeholder citation format that small models copy without sources');
    assert.ok(sysInstruction.includes('Without returned sources, answer from general knowledge with no citation tags'));

    const sampleMarkdown = [
      '> **Bottom Line:** Nationwide ground stop issued for safety due to ATC outage [Reuters].',
      '',
      '---',
      '',
      '## **The Official Announcement**',
      '',
      '> *"due to extraordinary circumstances and for reasons of safety"* [NBC News]',
      '',
      '1. **Root Cause**: Communications outage across multiple centers.',
      '   - Equipment or network failure under review',
      '',
      '| Claim | Status | Detail |',
      '| :--- | :---: | :--- |',
      '| Nationwide ground stop | Verified | Confirmed across major outlets [Reuters] |',
      '| Cyberattack confirmed | Unconfirmed | No official statement mentions cyber activity |',
      '',
      '### Sources & Verification',
      '',
      '| Source | Date | Finding |',
      '| --- | --- | --- |',
      '| Reuters | Nov 13, 2026 | ATC communications outage reported |'
    ].join('\n');

    const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content: sampleMarkdown }));
    assert.equal(html.includes('Bottom Line'), false, 'The legacy Bottom Line summary is omitted');
    assert.equal(html.includes('data-testid="markdown-summary-callout"'), false);
    assert.ok(html.includes('data-response-section="analysis"'), 'Groups ## sections into distinct areas');
    assert.ok(html.includes('data-response-section="sources"'), 'Renders dedicated Sources & Verification ledger');
    assert.ok(html.includes('data-testid="markdown-structured-table"'), 'Renders structured pipe tables');
    assert.ok(html.includes('<blockquote'), 'Renders editorial blockquote');
    assert.ok(html.includes('<em'), 'Renders single-asterisk italics');
    assert.equal(html.includes('<p>---</p>'), false, 'Horizontal rules must not leak as literal --- paragraphs');
  });

  it('preserves escaped currency and ordinary bracketed text as plain content', () => {
    const html = renderToStaticMarkup(React.createElement(MarkdownContent, {
      content: 'Escaped price: \\$420,000. Math: 17.5 \\text{ m} \\times 24. Inline: $31 - 5 = 26$. Block: $$26 + 30 = 56$$. Currency: $3.40 each. Data shape: [{name: "Ada"}] and [review needed]. Citation: [M12].'
    }));
    assert.ok(html.includes('$</span><span>420,000'));
    assert.equal(html.includes('\\$420,000'), false);
    assert.ok(html.includes('[{name: &quot;Ada&quot;}]'));
    assert.ok(html.includes('[review needed]'));
    assert.ok(html.includes('M12'));
    assert.ok(html.includes('17.5'));
    assert.ok(html.includes('×'));
    assert.ok(html.includes('24'));
    assert.equal(html.includes('\\text{ m}'), false);
    assert.equal(html.includes('\\times'), false);
    assert.equal(html.includes('$$26 + 30 = 56$$'), false);
    assert.equal(html.includes('$31 - 5 = 26$'), false);
    assert.ok(html.includes('$3.40 each'));
  });

  it('omits the response activity footer for plain code-only answers', () => {
    const html = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
      message: {
        id: 'code-only',
        role: 'assistant',
        content: '```ts\nconst value = 42;\n```',
        createdAt: '2026-01-01T00:00:00.000Z'
      },
      onCopy: () => {},
      copiedId: null
    }));
    assert.equal(html.includes('data-testid="response-activity-footer"'), false);
  });

  it('tunes 8GB VRAM limits with layman tooltips, removes tool verifiers/duplicate selectors, and shows only memory embedding settings', () => {
    assert.equal(GENERATION_DEFAULTS.maxThinkingBudget, 8192);
    assert.equal(GENERATION_DEFAULTS.maxMaxTokens, 8192);
    assert.equal(GENERATION_DEFAULTS.thinkingBudget, 1024);
    assert.equal(GENERATION_DEFAULTS.maxTokens, 2048);

    const defaultsHtml = renderToStaticMarkup(
      React.createElement(GlobalGenerationDefaultsSection, {
        settings: {
          activeModelId: 'Qwen3.5-4B-Q4_K_M',
          temperature: 0.7,
          topP: 0.9,
          maxOutputTokens: 2048,
          enableThinking: true,
          thinkingBudget: 2048
        },
        setSettings: () => {}
      })
    );
    assert.ok(defaultsHtml.includes('Default Reply Settings'));
    assert.ok(defaultsHtml.includes('aria-label="Info for Temperature"'));
    assert.ok(defaultsHtml.includes('aria-label="Info for Top P"'));
    assert.ok(defaultsHtml.includes('aria-label="Info for Repeat Penalty"'));

    const modelSelectorHtml = renderToStaticMarkup(
      React.createElement(GgufAndHardwareSection, {
        maxCpuThreads: 8,
        settings: {
          activeModelId: 'Qwen3.5-4B-Q4_K_M',
          temperature: 0.7,
          topP: 0.9,
          enableThinking: true,
          thinkingBudget: 2048
        },
        setSettings: () => {},
        discoveredGgufs: [{ id: 'Qwen3.5-4B-Q4_K_M', name: 'Qwen3.5-4B-Q4_K_M', quantization: 'Q4_K_M', sizeBytes: 2_800_000_000 }],
        scanMessage: null,
        actionLoading: null,
        onScanDirectory: () => {},
        onContextLengthChange: () => {}
      })
    );
    assert.ok(modelSelectorHtml.includes('Active Chat Model'));
    assert.equal(modelSelectorHtml.includes('Set active'), false, 'Duplicate model pills must be removed');

    const memorySettingsHtml = renderToStaticMarkup(
      React.createElement(MemoryEmbeddingSettings, {
        memoryEmbeddingConfig: {
          embeddingModel: '',
          embeddingDimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions,
          embeddingBatchSize: MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize,
          normalizeEmbeddings: MEMORY_EMBEDDING_DEFAULTS.normalizeEmbeddings,
          hybridDenseWeight: MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight,
          minScore: MEMORY_EMBEDDING_DEFAULTS.minScore
        },
        onUpdateMemoryEmbeddingConfig: () => {}
      })
    );
    assert.ok(memorySettingsHtml.includes('Memory Model'), 'Memory settings render');
    assert.deepEqual(removedFeatureMentions(memorySettingsHtml, ['chunk', 'chunks']), [],
      'Memory settings do not mention removed document features');
    assert.equal(memorySettingsHtml.toLowerCase().includes('document'), false,
      'Memory settings do not mention documents');

    const modelSettingsPath = path.join(
      process.cwd(), 'src', 'components', 'settings', 'LlamaCppEngineSettings.tsx'
    );
    const modelSettingsSource = fs.readFileSync(modelSettingsPath, 'utf8');
    assert.equal(modelSettingsSource.includes('Save Global Settings'), false, 'Model settings save automatically');
    assert.ok(modelSettingsSource.includes('Changes save automatically. Adjustments that change hardware use may restart the selected model.'));

    const securityHtml = renderToStaticMarkup(
      React.createElement(DatabaseAndSnapshotsSettings, {
        storagePath: '.local-data/llmcp-db.json',
        databaseFilePath: '.local-data/llmcp-db.json',
        onSaveDatabasePath: async () => {},
        onExportWorkspaceJson: () => {},
        onImportWorkspaceJson: () => {}
      })
    );
    assert.deepEqual(removedFeatureMentions(securityHtml), [], 'Data & Backups has no document library settings');

    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    assert.ok(css.includes("@theme") && css.includes("--font-sans: 'Tenorite'"), 'Tenorite configured as primary sans font in @theme');
  });
});

describe('Octopus bubble status and memory probe transparency', () => {
  it('shows live status inside the streaming Octopus bubble instead of below it', async () => {
    const { ChatMessageList } = await import('../../src/components/chat/ChatMessageList');
    const markup = renderToStaticMarkup(React.createElement(ChatMessageList, {
      messages: [], isStreaming: true, streamingText: '', streamingStatus: 'Waiting for the local model runtime...',
      liveToolResults: [], onDeleteMessage: () => {}, onEditMessage: () => {}, onForkSession: () => {},
      onRegenerateLastResponse: () => {}, onSaveMemoryCandidate: () => {}, onStartEditingMsg: () => {}
    }));
    const bubbleStart = markup.indexOf('data-testid="structured-assistant-message"');
    const bodyStart = markup.indexOf('Generating response...');
    const statusAt = markup.indexOf('Waiting for the local model runtime...');
    assert.ok(bubbleStart >= 0 && statusAt > bubbleStart && statusAt < bodyStart,
      'the status sits in the bubble header area, above the answer body');
    assert.ok(markup.includes('data-testid="assistant-live-status"'));
    assert.ok(!markup.includes('<p role="status">'), 'the loose status paragraph under the bubble is gone');
  });

  it('keeps memory probe details on the finished response', async () => {
    const { StructuredJsonMessage } = await import('../../src/components/chat/StructuredJsonMessage');
    const markup = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
      message: {
        id: 'm-probe', role: 'assistant', content: 'The QSE-5 cell lists 5.6 Ah.', modelId: 'test-model',
        createdAt: new Date(0).toISOString(), memoryProbeCount: 1,
        memoryProbes: [{ query: 'QSE-5 capacity energy', scope: 'all', searchedRecords: 220, totalIndexedRecords: 224, hits: 5 }]
      },
      onCopy: () => {}, copiedId: null
    }));
    assert.ok(markup.includes('data-testid="memory-probe-record"'));
    assert.ok(markup.includes('QSE-5 capacity energy'));
    assert.ok(markup.includes('220') && markup.includes('224') && markup.includes('5'));
  });
});
describe('Tool and memory transparency on finished responses', () => {
  const webInvocation = {
    pluginId: 'web_search', pluginName: 'Live Web Search & Reader',
    inputSummary: 'Chicago temperature', durationMs: 1321,
    outputSummary: 'Sources:\n[1] Chicago Weather - https://weather.example/chicago\nChicago is 41F and sunny.'
  };

  it('shows web search once, as the sources footer, instead of also stacking a tool notice above the answer', async () => {
    const { StructuredJsonMessage } = await import('../../src/components/chat/StructuredJsonMessage');
    const markup = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
      message: {
        id: 'm-web', role: 'assistant', content: 'Chicago is 41F [1].', modelId: 'test-model',
        createdAt: new Date(0).toISOString(), toolInvocations: [webInvocation]
      },
      onCopy: () => {}, copiedId: null
    }));
    assert.equal(markup.includes('Live Web Search &amp; Reader'), false, 'no redundant web search notice');
    assert.equal(markup.includes('Inspect Sources'), false, 'the web pill is the only source disclosure control');
  });

  it('lists which stored records a memory probe handed to the model, by handle and cUID', async () => {
    const { StructuredJsonMessage } = await import('../../src/components/chat/StructuredJsonMessage');
    const markup = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
      message: {
        id: 'm-refs', role: 'assistant', content: 'Your codename is BLUE HERON [M1].', modelId: 'test-model',
        createdAt: new Date(0).toISOString(), memoryProbeCount: 1,
        memoryProbes: [{
          query: 'project codename', scope: 'all', searchedRecords: 10, totalIndexedRecords: 12, hits: 1,
          references: [{ handle: 'M1', cuid: 'cmwtolp4l001171mva77ovr1ch', title: 'QA long-chat test (User)' }]
        }]
      },
      onCopy: () => {}, copiedId: null
    }));
    assert.ok(markup.includes('M1'));
    assert.ok(markup.includes('cmwtolp4l001171mva77ovr1ch'));
    assert.ok(markup.includes('QA long-chat test (User)'));
  });
});
describe('Response budget awareness', () => {
  it('tells the model its total generation limit and thinking cap so it can finish inside them', () => {
    const withThinking = composeSystemInstruction({
      preparedSystemPrompt: '', memories: [], toolResults: [], thinkingEnabled: true, reasoningEffort: 'high',
      responseBudget: { maxGenerationTokens: 2048, reasoningBudgetTokens: 1024 }
    });
    assert.ok(withThinking.includes('# Response Budget'));
    assert.ok(withThinking.includes('2048 tokens') && withThinking.includes('1024 tokens'));
    assert.ok(withThinking.includes('1024 tokens') && withThinking.toLowerCase().includes('finish'));
    const noThinking = composeSystemInstruction({
      preparedSystemPrompt: '', memories: [], toolResults: [], thinkingEnabled: false,
      responseBudget: { maxGenerationTokens: 900, reasoningBudgetTokens: 0 }
    });
    assert.ok(noThinking.includes('900 tokens'));
    assert.ok(!noThinking.toLowerCase().includes('reasoning is capped'), 'no thinking cap is described when thinking is off');
  });
});
describe('Generation settings summary', () => {
  it('reports the values actually sent with each request, not the factory defaults', () => {
    const html = renderToStaticMarkup(React.createElement(GlobalGenerationDefaultsSection, {
      settings: {
        activeModelId: 'Qwen3.5-4B-Q4_K_M', temperature: 0.55, topP: 0.8, maxOutputTokens: 1536,
        enableThinking: true, thinkingBudget: 768, defaultContextLength: 4096
      } as any,
      setSettings: () => {}
    }));
    assert.ok(html.includes('Used for new replies: 4,096 tokens of context, up to 768 thinking tokens, and up to 1,536 reply tokens'), html.slice(0, 600));
  });
});