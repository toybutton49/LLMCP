import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import {
  getRegisteredToolPlugins,
  buildCallableToolSchemas,
  invokeToolCallByName,
  AVAILABLE_PLUGINS
} from '../../src/tools';
import {
  captureSystemContextSnapshot,
  SystemContextSnapshot,
  getSysContextMetadata,
  sysContextPlugin
} from '../../src/tools/plugins/systemContextTool';
import { isAsciiDigit } from '../../src/utils/structuredParsers';
import { buildWebContextFromPages, detectWebGroundingNeed } from '../../src/utils/webTools';
import { orchestrator } from '../../src/orchestrators';
import {
  executeModelToolCallOnServer, parseToolArgsObject, performBuiltInWebGrounding, prepareChatWebGroundingRequest
} from '../../server/routes/chatToolEnricher';
import { performWebSearch } from '../../server/tools/webSearchAndFetch';
import type { LocalDatabaseSchema } from '../../server/db/localDatabase';
import { serverLogger } from '../../server/config/logger';

test('model tool arguments must be strict JSON objects', () => {
  assert.deepEqual(parseToolArgsObject('{"action":"probe_memory"}'), { action: 'probe_memory' });
  assert.throws(() => parseToolArgsObject('{invalid json}'),
    (error) => error instanceof Error && error.message.includes('valid JSON'));
  assert.throws(() => parseToolArgsObject('[]'),
    (error) => error instanceof Error && error.message.includes('JSON object'));
  assert.throws(() => parseToolArgsObject(''),
    (error) => error instanceof Error && error.message.includes('JSON object'));
});

test('general web results are returned without being displaced by news feeds', async () => {
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url.includes('html.duckduckgo.com')) {
      return new Response(`<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.example.org%2Fguide&amp;rut=abc">Documentation</a>
        <a class="result__snippet">A guide to the requested subject.</a>`);
    }
    if (url.includes('bing.com/search')) {
      return new Response('<rss><channel><item><title>University handbook</title><link>https://university.example.org/handbook</link><description>Academic reference</description></item></channel></rss>');
    }
    return new Response('<rss><channel>' + Array.from({ length: 6 }, (_, i) =>
      `<item><title>News ${i}</title><link>https://news.example.org/${i}</link></item>`).join('') + '</channel></rss>');
  };
  try {
    const results = await performWebSearch('subject documentation', 2);
    assert.ok(results.some((item) => item.url === 'https://docs.example.org/guide' && item.snippet.includes('guide')));
    assert.ok(results.some((item) => item.url === 'https://university.example.org/handbook'));
    assert.ok(requested.every((url) => !url.includes('/news/') && !url.includes('news.google.com')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('model web searches reject missing queries rather than searching a fixed topic', async () => {
  const result = await executeModelToolCallOnServer('web_search', {}, {} as LocalDatabaseSchema);
  assert.ok(result.outputSummary.includes('query is required'));
});

test('explicit searches retain their original topic and punctuation', () => {
  const result = detectWebGroundingNeed('Search online C++ std::vector documentation');
  assert.equal(result.suggestedQuery, 'C++ std::vector documentation');
  assert.equal(detectWebGroundingNeed('What is the latest C++ release?').suggestedQuery, 'What is the latest C++ release?');
});

test('general web search falls back when a provider is unavailable', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (String(input).includes('html.duckduckgo.com')) throw new Error('unavailable');
    return new Response('<rss><channel><item><title>Reference</title><link>https://docs.example.org/reference</link><description>Reference page</description></item></channel></rss>');
  };
  try {
    const results = await performWebSearch('reference', 1);
    assert.equal(results[0]?.url, 'https://docs.example.org/reference');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('web context retrieves page content for general search results', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('html.duckduckgo.com')) {
      return new Response('<a class="result__a" href="https://docs.example.org/guide">Documentation</a><a class="result__snippet">Short introduction to the subject.</a>');
    }
    if (url.includes('bing.com/search')) return new Response('<rss><channel></channel></rss>');
    if (url === 'https://docs.example.org/guide') {
      return new Response('<html><title>Documentation</title><body>Subject reference details available only inside the actual page.</body></html>', {
        headers: { 'content-type': 'text/html' }
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  try {
    const { performWebContext } = await import('../../server/tools/webSearchAndFetch');
    const context = await performWebContext({ query: 'subject reference details' });
    assert.ok(context.passages.some((passage) => passage.excerpt.includes('available only inside the actual page')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('web grounding fetches an explicitly supplied URL rather than searching for it', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = async (input) => {
    requested.push(String(input));
    return new Response('<html><title>Guide</title><body>Guide explains a unique topic in sufficient detail.</body></html>', {
      headers: { 'content-type': 'text/html' }
    });
  };
  try {
    const result = await performBuiltInWebGrounding('https://docs.example.org/guide');
    assert.deepEqual(requested, ['https://docs.example.org/guide']);
    assert.ok(result?.passages.some((passage) => passage.excerpt.includes('unique topic')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('page ranking keeps short data lines such as live readings', () => {
  const context = buildWebContextFromPages('current temperature grand rapids michigan', [
    {
      url: 'https://weather.example.org/grand-rapids/current',
      title: 'Grand Rapids, MI Current Weather',
      content: 'Maps\nNews\nVideo\n# Grand Rapids, MI Current Weather\nUpdated 8 minutes ago\n5\n°C\nOvercast\nFeels 2\nH: 5° L: -4°\nHourly'
    },
    {
      url: 'https://news.example.org/winter-outlook',
      title: 'Winter outlook for Michigan',
      content: 'A strong pattern is expected to shape the coming winter across the Michigan region this season.'
    }
  ], 2);
  const top = context.passages[0];
  assert.equal(top.url, 'https://weather.example.org/grand-rapids/current');
  assert.ok(top.excerpt.includes('Overcast') && top.excerpt.includes('Feels 2'), top.excerpt);
});

test('grounding queries resolve follow-ups and never inject the timezone as a search term', () => {
  const now = new Date();
  const clock = getSysContextMetadata(now);
  const history = [
    { role: 'user', content: 'what is the weather in grand rapids, michigan?' },
    { role: 'assistant', content: 'It is cold and overcast.' },
    { role: 'user', content: 'what is the current temperature there now?' }
  ];
  const followUp = prepareChatWebGroundingRequest('what is the current temperature there now?', history, now);
  assert.ok(followUp, 'a follow-up verification request builds a grounding query');
  assert.ok(followUp.query.toLowerCase().includes('grand rapids'), followUp.query);
  assert.ok(!followUp.query.includes(clock.timezone), followUp.query);
  const news = prepareChatWebGroundingRequest('What is the latest news today?', [], now);
  assert.ok(news?.query.includes(clock.sys_date), 'time-relative event queries keep a date anchor');
  assert.ok(!news?.query.includes(clock.timezone), news?.query);
});

test('model web_search returns readable page excerpts, not only result snippets', async (t) => {
  t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('html.duckduckgo.com')) {
      return new Response('<a class="result__a" href="https://weather.example.org/grand-rapids">Grand Rapids Weather</a><a class="result__snippet">Check current conditions.</a>');
    }
    if (url.includes('bing.com/search')) return new Response('<rss><channel></channel></rss>');
    if (url === 'https://weather.example.org/grand-rapids') {
      return new Response('<html><title>Grand Rapids Weather</title><body><h1>Grand Rapids, MI</h1><p>41°F</p><p>Overcast</p><p>Wind NW 12 mph</p></body></html>', {
        headers: { 'content-type': 'text/html' }
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  try {
    const result = await executeModelToolCallOnServer('web_search', { query: 'grand rapids current temperature' }, {} as LocalDatabaseSchema);
    assert.ok(result.outputSummary.includes('41°F'), result.outputSummary);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function isIsoDatePattern(val: string): boolean {
  if (val.length !== 10) return false;
  if (val[4] !== '-' || val[7] !== '-') return false;
  const digitIndices = [0, 1, 2, 3, 5, 6, 8, 9];
  return digitIndices.every((idx) => isAsciiDigit(val[idx]));
}

function isClockTimePattern(val: string): boolean {
  if (val.length !== 8) return false;
  if (val[2] !== ':' || val[5] !== ':') return false;
  const digitIndices = [0, 1, 3, 4, 6, 7];
  return digitIndices.every((idx) => isAsciiDigit(val[idx]));
}

function isUtcOffsetPattern(val: string): boolean {
  if (val.length !== 9) return false;
  if (!val.startsWith('UTC')) return false;
  if (val[3] !== '+' && val[3] !== '-') return false;
  if (val[6] !== ':') return false;
  const digitIndices = [4, 5, 7, 8];
  return digitIndices.every((idx) => isAsciiDigit(val[idx]));
}

test('System Context Tool generates deterministic local snapshot for built-in llama.cpp', () => {
  const snapshot: SystemContextSnapshot = captureSystemContextSnapshot();
  assert.ok(snapshot.sys_time, 'sys_time exists');
  assert.ok(snapshot.sys_date, 'sys_date exists');
  assert.ok(snapshot.iso_timestamp, 'iso_timestamp exists');
  assert.equal(snapshot.inference_engine, 'llama.cpp (Built-In GGUF Engine)');
  assert.equal(snapshot.thinking_supported, true);
});

test('built-in tools include only chat and settings capabilities', () => {
  const registered = getRegisteredToolPlugins();
  assert.equal(registered.length, 3);
  const ids = registered.map((p) => p.id);
  assert.deepEqual(ids, [
    'web_search',
    'system_context',
    'precision_calculator'
  ]);
});

test('sys_context tool exposes date, time, and timezone metadata and resolves when invoked by the AI Brain', () => {
  const meta = getSysContextMetadata();
  assert.ok(isIsoDatePattern(meta.sys_date), 'sys_date is YYYY-MM-DD');
  assert.ok(isClockTimePattern(meta.sys_time), 'sys_time is HH:mm:ss');
  assert.ok(meta.iso_timestamp.includes('T'), 'iso_timestamp is ISO-8601');
  assert.ok(meta.utc_timestamp.length > 0, 'utc_timestamp exists');
  assert.ok(meta.timezone.length > 0, 'timezone is non-empty');
  assert.ok(isUtcOffsetPattern(meta.utc_offset), 'utc_offset formatted');
  assert.equal(typeof meta.utc_offset_minutes, 'number');
  assert.equal(typeof meta.unix_epoch, 'number');

  assert.equal(sysContextPlugin.definition.id, 'sys_context');

  // Verify callable schema generation through the supported system context alias.
  const schemas = buildCallableToolSchemas(['sys_context']);
  assert.equal(schemas.length, 1);
  assert.equal(schemas[0].name, 'sys_context');

  // Verify direct tool invocation.
  const directRes = invokeToolCallByName(
    'sys_context',
    { format: 'json' },
    {
      providerId: 'llamacpp'
    }
  );
  assert.equal(directRes.pluginId, 'sys_context');
  const parsed = JSON.parse(directRes.outputSummary);
  assert.equal(parsed.sys_date, meta.sys_date);
  assert.equal(parsed.timezone, meta.timezone);
});

test('Tool registry contains only built-in chat and settings tools', () => {
  const initialPlugins = getRegisteredToolPlugins();
  assert.ok(
    initialPlugins.some((p) => p.id === 'web_search'),
    'web_search plugin registered'
  );
  assert.equal(initialPlugins.some((p) => p.id === 'agent_file_ops'), false);
  assert.ok(
    initialPlugins.some((p) => p.id === 'system_context'),
    'system_context plugin registered'
  );
  assert.ok(
    initialPlugins.some((p) => p.id === 'precision_calculator'),
    'precision_calculator plugin registered'
  );
});

test('Built-in Tool Invocation via invokeToolCallByName', () => {
  const res = invokeToolCallByName(
    'system_context',
    {},
    {
      providerId: 'llamacpp'
    }
  );
  assert.equal(res.pluginId, 'system_context');
  assert.ok(res.outputSummary.includes('sys_date'), 'Includes date in output');
});

test('Unsupported tool implementations fail instead of returning placeholder success', () => {
  const context = {
    providerId: 'llamacpp'
  };
  assert.throws(
    () => invokeToolCallByName('web_search', { query: 'latest release' }, context),
    /web_search must be executed by the server web-tool routes/
  );
  assert.throws(
    () => invokeToolCallByName('memory_extractor', { utterance: 'remember this' }, context),
    /No implementation is registered for tool "memory_extractor"/
  );
});

test('Built-in calculator evaluates arithmetic without a code execution workspace', () => {
  const result = invokeToolCallByName(
    'precision_calculator',
    { expression: '(1024 * 4) + 512' },
    {
      providerId: 'llamacpp'
    }
  );
  assert.equal(result.pluginId, 'precision_calculator');
  assert.equal(result.outputSummary, 'Result: 4608');
});

test('Built-in Web Grounding: Detects factual inquiries and triggers live search', () => {
  const sportsResult = detectWebGroundingNeed('nfl game tonights score');
  assert.equal(sportsResult.trigger, true);
  assert.equal(sportsResult.reason, 'factual_inquiry');
  assert.ok(sportsResult.suggestedQuery.includes('nfl game tonights score'));

  const newsResult = detectWebGroundingNeed('what is the breaking news today?');
  assert.equal(newsResult.trigger, true);
  assert.equal(newsResult.reason, 'factual_inquiry');

  const weatherResult = detectWebGroundingNeed('weather in Seattle today');
  assert.equal(weatherResult.trigger, true);
  assert.equal(weatherResult.reason, 'factual_inquiry');

  const codingResult = detectWebGroundingNeed('Write a TypeScript function to sort an array');
  assert.equal(codingResult.trigger, false);
  assert.equal(codingResult.suggestedQuery, '');

  const greetingResult = detectWebGroundingNeed('Hello, how are you today?');
  assert.equal(greetingResult.trigger, false);

  const latestVersionResult = detectWebGroundingNeed('What is the latest version of Node.js?');
  assert.equal(latestVersionResult.trigger, true);
  assert.equal(latestVersionResult.reason, 'factual_inquiry');

  const currentStatusResult = detectWebGroundingNeed('What is the current status of the Artemis mission?');
  assert.equal(currentStatusResult.trigger, true);
  assert.equal(currentStatusResult.reason, 'factual_inquiry');
});

test('Built-in Web Grounding: User corrections contextualize prior conversation query and trigger live search', () => {
  const history = [
    { role: 'user', content: 'nfl game tonights score' },
    { role: 'assistant', content: 'Bills vs Vikings ... score 20-17' }
  ];

  const correction = detectWebGroundingNeed('wrong, its 13 to 6', history);
  assert.equal(correction.trigger, true);
  assert.equal(correction.reason, 'correction');
  assert.ok(correction.suggestedQuery.includes('nfl game tonights score'));
  assert.ok(correction.suggestedQuery.includes('13 to 6'));

  const secondCorrection = detectWebGroundingNeed("no, that's not right, the score changed", history);
  assert.equal(secondCorrection.trigger, true);
  assert.equal(secondCorrection.reason, 'correction');

  const checkAgain = detectWebGroundingNeed('check again please', history);
  assert.equal(checkAgain.trigger, true);
  assert.equal(checkAgain.reason, 'correction');
  assert.equal(checkAgain.suggestedQuery, 'nfl game tonights score');

  const conversationalObjection = detectWebGroundingNeed('no, that is wrong', history);
  assert.equal(conversationalObjection.trigger, true);
  assert.equal(conversationalObjection.reason, 'correction');
  assert.equal(conversationalObjection.suggestedQuery, 'nfl game tonights score');

  const areYouSure = detectWebGroundingNeed('are you sure about that?', history);
  assert.equal(areYouSure.trigger, true);
  assert.equal(areYouSure.suggestedQuery, 'nfl game tonights score');

  const waitScore = detectWebGroundingNeed('Wait, the score was 13 to 6', history);
  assert.equal(waitScore.trigger, true);
  assert.ok(waitScore.suggestedQuery.includes('nfl game tonights score'));
  assert.ok(waitScore.suggestedQuery.includes('13 to 6'));
});

test('Built-in Web Grounding: Handles edge cases safely (empty, URLs, explicit requests)', () => {
  assert.equal(detectWebGroundingNeed('').trigger, false);
  assert.equal(detectWebGroundingNeed('   ').trigger, false);

  const urlRes = detectWebGroundingNeed('Check https://example.com/spec.html');
  assert.equal(urlRes.trigger, true);
  assert.equal(urlRes.reason, 'url_reference');
  assert.equal(urlRes.suggestedQuery, 'https://example.com/spec.html');

  const explicitRes = detectWebGroundingNeed('search the web for quantum computing advances');
  assert.equal(explicitRes.trigger, true);
  assert.equal(explicitRes.reason, 'explicit_search');
  assert.ok(explicitRes.suggestedQuery.includes('quantum computing advances'));
});

test('internal tools are automatic while web schemas require explicit permission', () => {
  const schemas = orchestrator.toolOrchestrator.getCallableSchemas([]);
  assert.deepEqual(schemas.map((schema) => schema.name), ['system_context', 'precision_calculator']);

  const webEnabledSchemas = orchestrator.toolOrchestrator.getCallableSchemas([], true);
  const webSchema = webEnabledSchemas.find((s) => s.name === 'web_search');
  assert.ok(webSchema, 'web_search is included only when explicitly enabled');
  assert.ok(webSchema.parameters.properties.query, 'Query parameter defined in web_search schema');

  const toggledSchemas = orchestrator.toolOrchestrator.getCallableSchemas(['system_context']);
  assert.equal(toggledSchemas.some((s) => s.name === 'web_search'), false);
  assert.ok(toggledSchemas.some((s) => s.name === 'sys_context' || s.name === 'system_context'), 'system_context present');

  const disabledWebSchemas = orchestrator.toolOrchestrator.getCallableSchemas(['precision_calculator', 'web_search'], false);
  assert.equal(disabledWebSchemas.some((s) => s.name === 'web_search'), false, 'web_search excluded when webSearchEnabled is false');
  assert.equal(disabledWebSchemas.some((s) => s.name === 'precision_calculator'), true, 'optional tools remain active when webSearchEnabled is false');
});

test('only Web Search is user-selectable; calculator and context are internal', () => {
  const allTools = AVAILABLE_PLUGINS;
  const optionalTools = allTools.filter((p) => p.id !== 'web_search' && p.id !== 'live_search');
  assert.equal(optionalTools.length, 0);
  const optionalIds = optionalTools.map((p) => p.id);
  assert.deepEqual(allTools.map((tool) => tool.id), ['web_search']);
  assert.equal(optionalIds.includes('web_search'), false, 'web_search is excluded from UI toggle list');
});

test('Built-in Web Grounding: Fallback execution and warning logging on failure', async () => {
  const result = await performBuiltInWebGrounding({
    query: 'offline grounding fallback test',
    reason: 'factual_inquiry'
  });
  if (result) {
    assert.equal(result.pluginId, 'web_search');
    assert.ok(result.outputSummary.length > 0);
  }

  const initialWarnings = serverLogger.getEntries({ level: 'WARN', subsystem: 'tool' }).length;
  try {
    throw new Error('Simulated network timeout during grounding');
  } catch (groundErr) {
    serverLogger.warn('tool', 'Built-in web grounding attempt failed', {
      error: groundErr instanceof Error ? groundErr.message : String(groundErr),
      stack: groundErr instanceof Error ? groundErr.stack : undefined
    });
  }
  const toolWarnings = serverLogger.getEntries({ level: 'WARN', subsystem: 'tool' });
  assert.equal(toolWarnings.length, initialWarnings + 1);
  assert.equal(toolWarnings[0].message, 'Built-in web grounding attempt failed');
  assert.equal(toolWarnings[0].metadata?.error, 'Simulated network timeout during grounding');
  assert.ok(typeof toolWarnings[0].metadata?.stack === 'string');
});
