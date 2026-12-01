import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BRANDING, INITIAL_SESSIONS } from '../../src/data/seedData';
import { orchestrator } from '../../src/orchestrators';
import { DEFAULT_MEMORY_EMBEDDING_CONFIG, normalizeLoadedSessions } from '../../src/hooks/workspaceStateDefaults';
import { buildChatStreamRequestBody } from '../../src/hooks/modelLoadCommand';
import { buildProgrammaticPromptEnvelope } from '../../src/utils/structuredChatEnvelope';
import { normalizeChatGenerationParams } from '../../server/routes/chatRequestHelpers';
import { parseChatPromptRequest } from '../../server/routes/chatPromptRequest';
import { normalizeUiState, type LocalDatabaseSchema } from '../../server/db/localDatabase';

test('new chats default web search on and restore preserves on/off prompt gating', async () => {
  const fresh = orchestrator.chatOrchestrator.createFreshDefaultSession('test-model');
  const created = orchestrator.chatOrchestrator.createNewSession({
    existingCount: 1, modelId: 'test-model', temperature: 0.3
  });
  for (const session of [INITIAL_SESSIONS[0], fresh, created]) {
    assert.equal(session.webSearchEnabled, true);
  }
  const legacy = { ...fresh };
  delete legacy.webSearchEnabled;
  assert.equal(normalizeLoadedSessions([legacy])[0].webSearchEnabled, true);

  let session = fresh;
  for (const enabled of [true, false, true]) {
    [session] = normalizeLoadedSessions(JSON.parse(JSON.stringify(
      orchestrator.chatOrchestrator.updateSessionInList([session], session.id, { webSearchEnabled: enabled })
    )));
    assert.equal(session.webSearchEnabled, enabled, 'restoring must preserve the user choice');
    const turn = await orchestrator.orchestrateTurn({
      rawPrompt: 'Hello', session, messages: [], memories: [],
      activeProviderId: 'llamacpp', activeModelId: 'test-model'
    });
    assert.equal(turn.assembledContext.callableToolSchemas.some((tool) => tool.name === 'web_search'), enabled);
    assert.equal(JSON.stringify(turn.inferencePayload).includes('web_search'), enabled,
      'disabled web search must not reach the model prompt or tool definitions');
    const enabledTools = turn.assembledContext.callableToolSchemas
      .filter((tool) => tool.name === 'web_search').map((tool) => tool.name);
    const structuredEnvelope = buildProgrammaticPromptEnvelope({
      sessionId: session.id, modelId: 'test-model', prompt: 'Hello',
      temperature: session.temperature, enabledTools
    });
    const request = buildChatStreamRequestBody({
      sessionId: session.id, structuredEnvelope, session, modelId: 'test-model', prompt: 'Hello',
      contextPayload: { history: [], messages: [{ role: 'user', content: 'Hello' }],
        preparedSystemPrompt: turn.assembledContext.composedSystemPrompt },
      maxTokens: 512, ttlSeconds: 20, enabledPluginIds: enabledTools, forceWebGrounding: false
    });
    assert.equal(request.webSearchEnabled, enabled);
    assert.deepEqual(parseChatPromptRequest(request).enabledPluginIds, enabled ? ['web_search'] : []);
    assert.equal(JSON.stringify(request).includes('"web_search"'), enabled);
    assert.equal(Object.hasOwn(structuredEnvelope, 'enabledTools'), enabled);
  }
});

test('server web permission honors request, saved choice, then default', () => {
  const session = orchestrator.chatOrchestrator.createFreshDefaultSession('test-model');
  const db: LocalDatabaseSchema = {
    schemaVersion: 9, vaultMasterHash: null, vaultLocked: false,
    uiState: normalizeUiState(null), memories: [], messagesBySession: {},
    memoryEmbeddingConfig: DEFAULT_MEMORY_EMBEDDING_CONFIG,
    sessions: [session],
    engineSettings: {
      activeProviderId: 'llamacpp', activeModelId: 'test-model', llamaCppBaseUrl: 'http://127.0.0.1:8080',
      defaultTemperature: 0.3, topP: 0.9, maxTokens: 512, repeatPenalty: 1.1,
      customGgufModels: [], preferredLocalPort: 3000,
      accentTheme: 'copper', uiDensity: 'comfortable', branding: DEFAULT_BRANDING
    }
  };
  const normalize = (body: Record<string, unknown>) =>
    normalizeChatGenerationParams(body, db, session.id).allowWebSearch;
  assert.equal(normalize({}), true);
  assert.equal(normalize({ webSearchEnabled: false }), false);
  session.webSearchEnabled = false;
  assert.equal(normalize({}), false);
  assert.equal(normalize({ webSearchEnabled: true }), true);
  delete session.webSearchEnabled;
  assert.equal(normalize({}), true);
});
