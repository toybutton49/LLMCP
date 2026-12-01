import assert from 'node:assert/strict';
import test from 'node:test';
import { streamOpenAiCompletion } from '../../server/routes/chatStreamingEngine';

test('inference rejects incomplete, malformed and error streams without silently retrying', async (t) => {
  let response = new Response();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; return response; });
  const run = () => streamOpenAiCompletion({
    endpointUrl: 'http://127.0.0.1:8080/v1/chat/completions',
    modelName: 'test', messages: [{ role: 'user', content: 'hello' }],
    allowTools: false, openAiTools: [], temperature: 0.3, topP: 0.9, repeatPenalty: 1.1, maxTokens: 50,
    thinkingEnabled: false, reasoningEffort: 'medium', abortSignal: new AbortController().signal,
    onChunk: () => {}
  });
  const partial = 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n';
  for (const [body, expected] of [
    [partial, 'before the completion marker'],
    [partial + 'data: {bad json}\n\n', 'malformed streaming frame'],
    [partial + 'data: {"error":{"message":"out of memory"}}\n\n', 'out of memory'],
    [partial + 'data: {"choices":[{"finish_reason":"content_filter"}]}\n\ndata: [DONE]\n\n', 'content_filter'],
    ['data: {"choices":[{"delta":{"reasoning_content":"thinking only"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n', 'before producing an answer']
  ]) {
    response = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    await assert.rejects(run(), (error: Error) => error.message.includes(expected));
  }
  response = new Response(partial + 'data: {"choices":[{"delta":{"content":" answer"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  const capped = await run();
  assert.equal(capped.contentText, 'partial answer');
  assert.equal(capped.truncated, true);
  response = new Response(partial + 'data: [DONE]', { headers: { 'content-type': 'text/event-stream' } });
  const complete = await run();
  assert.equal(complete.contentText, 'partial');
  assert.equal(complete.truncated, false);
  const encoder = new TextEncoder();
  response = new Response(new ReadableStream({
    start(controller) {
      for (const chunk of [partial, 'data: [DO', 'NE]\n\n']) controller.enqueue(encoder.encode(chunk));
    }
  }), { headers: { 'content-type': 'text/event-stream' } });
  assert.equal((await run()).contentText, 'partial');
  response = Response.json({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }] });
  const cappedJson = await run();
  assert.equal(cappedJson.contentText, 'partial');
  assert.equal(cappedJson.truncated, true);
  response = Response.json({ choices: [{ finish_reason: 'length', message: { reasoning_content: 'thinking only' } }] });
  await assert.rejects(run(), (error: Error) => error.message.includes('before producing an answer'));
  response = Response.json({ choices: [{ finish_reason: 'length', message: { tool_calls: [{ id: 'c1', function: { name: 'web_search', arguments: '{"q' } }] } }] });
  await assert.rejects(run(), (error: Error) => error.message.includes('while writing a tool call'));
  response = new Response('bad request', { status: 400 });
  const previousRequests = requests;
  await assert.rejects(run(), (error: Error) => error.message.includes('HTTP 400'));
  assert.equal(requests, previousRequests + 1);
});
