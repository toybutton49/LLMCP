import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express, { type Express } from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { executeModelToolCallOnServer, performBuiltInWebGrounding } from '../../server/routes/chatToolEnricher';
import { registerWebAndAgentToolRoutes } from '../../server/tools/mcpAndAgentRoutes';
import { registerWorkspaceRoutes } from '../../server/routes/workspaceRoutes';
import { ensureLocalDb, type LocalDatabaseSchema } from '../../server/db/localDatabase';
import { getContextBudgetForUsage } from '../../server/llamacpp/runtimeTelemetry';
import { extractDiamondMemoryCandidate } from '../../src/utils/memory/memoryScanner';
import { StructuredJsonMessage } from '../../src/components/chat/StructuredJsonMessage';
import { analyzeMessageFactGrounding } from '../../src/utils/sourceVerification';
import { ChatOrchestrator } from '../../src/orchestrators/chatOrchestrator';
import { CHAT_NOTICES, MEMORY_PROBE_DEFAULTS } from '../../src/data/runtimeDefaults';

type Handler = (req: { body?: unknown }, res: {
  statusCode: number;
  body?: unknown;
  status(code: number): unknown;
  json(value: unknown): unknown;
}) => unknown;

function createRouteHarness(getLocalDb: () => any = () => {
  throw new Error('Database should not be accessed');
}) {
  const handlers = new Map<string, Handler>();
  const app = {
    get: (path: string, handler: Handler) => handlers.set(`GET ${path}`, handler),
    post: (path: string, handler: Handler) => handlers.set(`POST ${path}`, handler)
  };
  registerWebAndAgentToolRoutes(app as unknown as Express, getLocalDb);
  return async (path: string, body?: unknown, method = 'POST') => {
    const handler = handlers.get(`${method} ${path}`);
    assert.ok(handler, `route registered: ${method} ${path}`);
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(value: unknown) {
        this.body = value;
        return this;
      }
    };
    await handler({ body }, response);
    return response;
  };
}

test('active tool endpoints validate payloads', async () => {
  const callRoute = createRouteHarness();
  for (const [path, body] of [
    ['/api/tools/web-search', null],
    ['/api/tools/web-fetch', []],
    ['/api/tools/web-context', null],
    ['/api/tools/call', null]
  ] as const) {
    const response = await callRoute(path, body);
    assert.equal(response.statusCode, 400, path);
  }

  for (const [path, body] of [
    ['/api/tools/web-search', { query: 42 }],
    ['/api/tools/web-fetch', { url: 42 }],
    ['/api/tools/web-context', { query: 42 }],
    ['/api/tools/call', { toolName: 42 }]
  ] as const) {
    const response = await callRoute(path, body);
    assert.equal(response.statusCode, 400, path);
  }
});

test('web-context validates list fields and the removed agent pipeline route is not registered', async () => {
  const callRoute = createRouteHarness();
  const webContext = await callRoute('/api/tools/web-context', { query: 'example', urls: 'https://example.com' });
  assert.equal(webContext.statusCode, 400);
  assert.deepEqual(webContext.body, { error: 'urls must be an array of strings.' });

  await assert.rejects(callRoute('/api/agent/execute', { objective: 'inspect' }),
    (error: Error) => error.message.includes('route registered: POST /api/agent/execute'));

  const toolCall = await callRoute('/api/tools/call', { toolName: 'system_context', arguments: [] });
  assert.equal(toolCall.statusCode, 400);
  assert.deepEqual(toolCall.body, { ok: false, error: 'arguments must be a JSON object.' });
});

test('web-fetch rejects negative maxChars and caps oversized response content', async (t) => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = (async () => {
    fetchCount++;
    return new Response(JSON.stringify('x'.repeat(60000)), {
      headers: { 'content-type': 'application/json' }
    });
  }) as typeof fetch;

  const callRoute = createRouteHarness();
  for (const maxChars of [-1, null]) {
    const rejected = await callRoute('/api/tools/web-fetch', {
      url: 'https://example.com/',
      maxChars
    });
    assert.equal(rejected.statusCode, 400);
  }
  assert.equal(fetchCount, 0, 'invalid maxChars must not make an upstream request');

  const capped = await callRoute('/api/tools/web-fetch', {
    url: 'https://example.com/',
    maxChars: 100000
  });
  assert.equal(capped.statusCode, 200);
  assert.equal(fetchCount, 1);
  assert.equal((capped.body as { result: { content: string } }).result.content.length, 50000);
});

test('web endpoints report upstream failures instead of substituting local content or another search', async (t) => {
  const requestedUrls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    requestedUrls.push(String(input));
    return new Response('unavailable', { status: 503 });
  });
  const callRoute = createRouteHarness();
  const search = await callRoute('/api/tools/web-search', { query: 'provider-down' });
  assert.equal(search.statusCode, 500);
  assert.ok(String((search.body as { error: string }).error).includes('No results found.'));
  assert.equal(requestedUrls.length, 0, 'a failed DDGS search must not fall back to scraping another provider');

  requestedUrls.length = 0;
  const context = await callRoute('/api/tools/web-context', {
    query: 'example', urls: ['https://example.com/']
  });
  assert.equal(context.statusCode, 500);
  assert.ok(String((context.body as { error: string }).error).includes('503'));
  assert.deepEqual(requestedUrls, ['https://example.com/']);
});

test('web search permits a successful provider with no results', async () => {
  const response = await createRouteHarness()('/api/tools/web-search', { query: 'example' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual((response.body as { results: unknown[] }).results, []);
  await assert.rejects(performBuiltInWebGrounding('example'), (error: Error) =>
    error.message.includes('No web passages were available for verification.'));
});

test('web endpoints return provider results and explicitly requested page content', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'https://example.com/article') {
      return Response.json({ content: 'Example finding details are available on this page.' });
    }
    return new Response('unavailable', { status: 503 });
  });
  const callRoute = createRouteHarness();
  const search = await callRoute('/api/tools/web-search', { query: 'example finding' });
  assert.equal(search.statusCode, 200);
  const results = (search.body as { results: Array<{ url: string; source: string }> }).results;
  assert.equal(results.length, 1);
  assert.equal(results[0].url, 'https://example.com/article');
  assert.equal(results[0].source, 'ddgs');

  const context = await callRoute('/api/tools/web-context', {
    query: 'example finding', urls: ['https://example.com/article']
  });
  assert.equal(context.statusCode, 200);
  const passages = (context.body as { context: { passages: Array<{ url: string }> } }).context.passages;
  assert.ok(passages.some((passage) => passage.url === 'https://example.com/article'));
});

test('workspace routes preserve embedding selection, do not register removed document routes, and reject memory probing', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const sandbox = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'route-isolation-'));
  const prevDb = process.env.LOCAL_DB_PATH;
  const relDb = path.relative(process.cwd(), path.join(sandbox, 'db.json')).split('\\').join('/');
  process.env.LOCAL_DB_PATH = relDb;

  let db = ensureLocalDb();
  db.memoryEmbeddingConfig.embeddingModel = 'missing-nomic-custom.gguf';
  const beforeMtime = fs.statSync(path.join(sandbox, 'db.json')).mtimeMs;

  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, () => db, (next) => { db = next; }, 3000);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    if (prevDb === undefined) delete process.env.LOCAL_DB_PATH; else process.env.LOCAL_DB_PATH = prevDb;
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = `http://127.0.0.1:${addr.port}`;

  await new Promise((r) => setTimeout(r, 25));
  const providersRes = await fetch(`${base}/api/providers`);
  assert.equal(providersRes.status, 200);
  assert.equal(db.memoryEmbeddingConfig.embeddingModel, 'missing-nomic-custom.gguf');
  assert.equal(fs.statSync(path.join(sandbox, 'db.json')).mtimeMs, beforeMtime);

  const scanRes = await fetch(`${base}/api/filerepo/scan`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal(scanRes.status, 404, 'removed document routes are not registered');

  for (const endpoint of [
    '/api/settings/keys',
    '/api/engine/ttl',
    '/api/local-db/query',
    '/api/native/load',
    '/api/native/model-configs'
  ]) {
    const res = await fetch(`${base}${endpoint}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]'
    });
    assert.equal(res.status, 400, `Expected 400 for array body on ${endpoint}`);
  }
  const probe = (body: unknown) => fetch(`${base}/api/memory/probe`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  for (const invalid of [[], { query: '' }, { query: '   ' }, { query: 'x', scope: 'files' },
    { query: 'x', topK: 0 }, { query: 'x', topK: 2.5 }, { query: 'x'.repeat(2001) }]) {
    const res = await probe(invalid);
    assert.equal(res.status, 400, `Expected 400 for probe body ${JSON.stringify(invalid).slice(0, 60)}`);
    assert.equal(typeof (await res.json()).error, 'string');
  }
  const unavailable = await probe({ query: 'old context' });
  assert.equal(unavailable.status, 503, 'a probe without the selected Nomic model reports the outage');
  assert.ok(String((await unavailable.json()).error).includes('missing-nomic-custom.gguf'));
});

test('user memory probe route enforces application retrieval settings and returns ranked CUID hits', async (t) => {
  const { registerMemoryProbeRoute } = await import('../../server/routes/memoryProbeRoute');
  const db = {
    memoryEmbeddingConfig: { minScore: 0.37, hybridDenseWeight: 0.6 },
    memories: [], messagesBySession: {}, sessions: []
  } as unknown as LocalDatabaseSchema;
  const calls: Array<Record<string, unknown>> = [];
  const app = express();
  app.use(express.json());
  registerMemoryProbeRoute(app, () => db, async (_db, options) => {
    calls.push({ ...options });
    return {
      query: options.query, queryCuid: 'cq1', model: 'nomic-embed-text-v1.5.Q8_0.gguf', dimensions: 768,
      totalIndexedRecords: 9, searchedRecords: 4, formattedContext: '', references: [], estimatedTokens: 0, durationMs: 12,
      hits: [{
        cuid: 'c1abc', sourceKey: 'turn:s1:m1', recordType: 'conversation_turn', originRole: 'user',
        title: 'Trip', text: 'The trip is to Lisbon.', cosineScore: 0.81, hybridScore: 0.74, createdAt: '2026-01-01T00:00:00.000Z'
      }]
    };
  });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const res = await fetch(`http://127.0.0.1:${addr.port}/api/memory/probe`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '  where is the trip  ', scope: 'conversations', topK: 3 })
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(calls[0], {
    query: 'where is the trip',
    scope: 'conversations',
    topK: 3,
    minCosineScore: MEMORY_PROBE_DEFAULTS.minCosineScore,
    hybridDenseWeight: MEMORY_PROBE_DEFAULTS.hybridDenseWeight
  });
  assert.equal(body.searchedRecords, 4);
  assert.equal(body.totalIndexedRecords, 9);
  assert.equal(body.dimensions, 768);
  assert.equal(body.hits[0].cuid, 'c1abc');
  assert.equal(body.hits[0].text, 'The trip is to Lisbon.');
  assert.equal(body.hits[0].cosineScore, 0.81);
  const all = await fetch(`http://127.0.0.1:${addr.port}/api/memory/probe`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'trip' })
  });
  assert.equal(all.status, 200);
  assert.equal(calls[1].scope, 'memory_context', 'scope "all" searches directives and archived turns');
});

test('runtime telemetry, memory scanner, streaming reasoning toggle, and multi-tool web citations handle edge cases cleanly', () => {
  const budget = getContextBudgetForUsage(Number.NaN, 0);
  assert.equal(budget.configuredTokens, 8192);
  assert.equal(budget.effectiveTokens, 8192);

  assert.equal(
    extractDiamondMemoryCandidate('Using my saved File Repo and Memory, state the amount due on invoice 9842.'),
    null
  );
  assert.equal(
    extractDiamondMemoryCandidate('According to my Sapphire Labs invoice #9842 and memory directive, state the project codename and calculate 1250 * 1.08.'),
    null
  );
  assert.equal(
    extractDiamondMemoryCandidate('Recall the CEDAR BASKET standing directive and verified scope, but do not web-search.'),
    null,
    'recalling an existing directive is not a new directive'
  );
  assert.equal(
    extractDiamondMemoryCandidate('Use memory_probe to reconcile the CEDAR BASKET project across chats. Do not web-search.'),
    null,
    'asking for a memory probe is not a memory rule'
  );
  assert.ok(extractDiamondMemoryCandidate('Remember that this repo uses strict TypeScript without regular expressions.'));
  for (const question of [
    'Search your memory: what project codename and launch city did I give you at the very start of this chat? Cite the memory records you used.',
    'What is the current temperature in Chicago right now? One short sentence.',
    'Which cell capacity in Ah did the QSE-5 answer give?'
  ]) {
    assert.equal(extractDiamondMemoryCandidate(question), null, `a question is not a rule to remember: ${question}`);
  }
  assert.ok(extractDiamondMemoryCandidate('Always give temperatures in Celsius. What is it like in Oslo?'),
    'a stated rule is still captured when a question follows it');

  const noThinkStream = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: { id: 'm1', role: 'assistant', content: '' },
    isStreaming: true,
    thinkingEnabled: false,
    onCopy: () => {},
    copiedId: null
  }));
  assert.equal(noThinkStream.includes('Octopus reasoning'), false);

  const grounding = analyzeMessageFactGrounding({
    id: 'm2',
    role: 'assistant',
    content: 'Verified.',
    toolInvocations: [
      { pluginId: 'web_search', pluginName: 'Web Search', inputSummary: 'first', outputSummary: '[News] First\nhttps://example.com/1', durationMs: 10 },
      { pluginId: 'web_fetch', pluginName: 'Web Fetch', inputSummary: 'https://example.com/2', outputSummary: '   ', durationMs: 10 }
    ]
  });

  test('memory extraction recognizes durable language and rejects ordinary task requests', () => {
    const durable = extractDiamondMemoryCandidate('From now on, use metric units in every answer.');
    assert.ok(durable);
    assert.equal(durable.candidate.promptType, 'user');
    assert.ok(durable.candidate.fact.toLowerCase().includes('metric'));
    for (const prompt of [
      'Write the full SQL schema for this application.',
      'Can you explain the database architecture?',
      'Create a project plan for the repository.'
    ]) {
      assert.equal(extractDiamondMemoryCandidate(prompt), null, prompt);
    }
  });
  assert.equal(grounding.sources.length, 2);
});

test('a reply cut off by the response-token limit stays visibly marked after the turn completes', () => {
  const chat = new ChatOrchestrator();
  const render = (truncated: boolean) => renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: chat.createMessage({
      sessionId: 's1', role: 'assistant', content: 'The printing press spread across', modelId: 'm', truncated
    }),
    isStreaming: false,
    thinkingEnabled: true,
    onCopy: () => {},
    copiedId: null
  }));

  assert.ok(render(true).includes(CHAT_NOTICES.responseTokenLimitReached));
  assert.equal(render(false).includes(CHAT_NOTICES.responseTokenLimitReached), false);
});
test('a memory probe tells the model that turns still in the live conversation were skipped because it can already see them', async () => {
  const db = { sessions: [], messagesBySession: {}, memories: [], memoryEmbeddingConfig: {} } as unknown as LocalDatabaseSchema;
  const emptyProbe: NonNullable<Parameters<typeof executeModelToolCallOnServer>[3]> = async (_db, options) => ({
    query: options.query, queryCuid: 'cq', model: 'nomic-embed-text-v1.5.Q8_0.gguf', dimensions: 768,
    totalIndexedRecords: 40, searchedRecords: 30, hits: [], formattedContext: '', references: [], estimatedTokens: 0, durationMs: 1
  });
  const live = await executeModelToolCallOnServer('memory_probe', { query: 'project codename' }, db, emptyProbe,
    { currentSessionId: 'sess-live', activeMessageIds: ['m1', 'm2', 'm3'] });
  assert.ok(live.outputSummary.includes('3 turn(s) from the current conversation'),
    'the model learns how many live turns were left out of the search');
  assert.ok(live.outputSummary.toLowerCase().includes('already in your context'),
    'and that those turns are answerable from the conversation itself');
  const archiveOnly = await executeModelToolCallOnServer('memory_probe', { query: 'project codename' }, db, emptyProbe);
  assert.equal(archiveOnly.outputSummary.includes('current conversation'), false, 'no note when nothing was skipped');
});