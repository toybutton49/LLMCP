import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSessionTitle } from '../../server/llamacpp/sessionTitleGenerator';
import { CHAT_TITLE_DEFAULTS } from '../../src/data/runtimeDefaults';

test('First-turn chat titles come from the chat model with thinking off and are cleaned for the sidebar', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const reply = (content: string) => async (_url: string | URL | globalThis.Request, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Response.json({ choices: [{ message: { content } }] });
  };
  const base = {
    endpointUrl: 'http://127.0.0.1:1/v1/chat/completions', modelName: 'chat-model',
    userPrompt: 'Hi! My name is Nate, I live in Michigan and my favorite tea is lapsang souchong.',
    assistantReply: 'Hello Nate! Lapsang souchong is a smoky tea.', signal: new AbortController().signal
  };
  const title = await generateSessionTitle({ ...base, fetchImpl: reply('Title: "**Nate\'s Michigan Tea Intro.**"\nThis chat covers an intro.') });
  assert.equal(title, "Nate's Michigan Tea Intro");
  assert.equal(calls[0].stream, false);
  assert.deepEqual(calls[0].chat_template_kwargs, { enable_thinking: false });
  assert.equal(calls[0].max_tokens, CHAT_TITLE_DEFAULTS.maxTokens);
  assert.equal(Object.hasOwn(calls[0], 'tools'), false, 'a title request never offers tools');
  const sent = JSON.stringify(calls[0].messages);
  assert.ok(sent.includes('lapsang souchong') && sent.includes('smoky tea'), 'the title sees both sides of the first exchange');

  const long = await generateSessionTitle({ ...base, fetchImpl: reply('one two three four five six seven eight nine ten eleven twelve') });
  assert.ok(long && long.split(' ').length <= CHAT_TITLE_DEFAULTS.maxWords && long.length <= CHAT_TITLE_DEFAULTS.maxChars);
  assert.equal(await generateSessionTitle({ ...base, fetchImpl: async () => new Response('busy', { status: 503 }) }), null);
  assert.equal(await generateSessionTitle({ ...base, fetchImpl: reply('  ') }), null);
});
