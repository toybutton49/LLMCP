import test from 'node:test';
import assert from 'node:assert/strict';
import { submitChatDraft, type DraftSender } from '../../src/components/chat/submitChatDraft';

test('draft clears on preparation, not on failure or before preparation', async () => {
  let cleared = false;
  const fail: DraftSender = async () => { throw new Error('preparation failed'); };
  await assert.rejects(submitChatDraft('draft', fail, () => { cleared = true; }));
  assert.equal(cleared, false);
  await submitChatDraft('draft', async () => {}, () => { cleared = true; });
  assert.equal(cleared, false);
  let prepare: (() => void) | undefined;
  let finish: (() => void) | undefined;
  const send: DraftSender = async (_prompt, _truncate, options) => {
    prepare = options?.onPrepared;
    await new Promise<void>((resolve) => { finish = resolve; });
  };
  const pending = submitChatDraft('draft', send, () => { cleared = true; });
  assert.equal(cleared, false);
  prepare!();
  assert.equal(cleared, true);
  finish!();
  await pending;
});

test('/directive saves to memory without starting a model turn', async () => {
  const saved: Array<Record<string, unknown>> = [];
  const sent: string[] = [];
  const send: DraftSender = async (prompt) => { sent.push(prompt); };
  const messages = [
    { id: 'u1', role: 'user' as const, content: 'Which port does the dev server use?' },
    { id: 'a1', role: 'assistant' as const, content: 'It listens on port 3000.' }
  ];
  const sink = { sessionId: 's1', messages, save: (d: Record<string, unknown>) => { saved.push(d); } };
  let cleared = 0;

  assert.equal(await submitChatDraft('/directive  Always answer in metric units. ', send, () => { cleared++; }, sink), 'directive');
  assert.equal(saved[0].fact, 'Always answer in metric units.');
  assert.equal(saved[0].category, 'system_directive');
  assert.equal(saved[0].isActive, true);
  assert.equal(saved[0].sourceSessionId, 's1');

  assert.equal(await submitChatDraft('/DIRECTIVE', send, () => { cleared++; }, sink), 'directive');
  assert.equal(saved[1].fact, 'User: Which port does the dev server use?\nAssistant: It listens on port 3000.');
  const turnKey = String(saved[1].key).toLowerCase();
  assert.ok(!turnKey.startsWith('user'), `saved turn key should describe the prompt, not the role label: ${saved[1].key}`);
  assert.ok(turnKey.includes('port') || turnKey.includes('dev') || turnKey.includes('server'), `saved turn key: ${saved[1].key}`);
  assert.equal(cleared, 2);
  assert.deepEqual(sent, [], 'directives are never sent to the model');

  assert.equal(await submitChatDraft('/directives are great', send, () => {}, sink), 'sent');
  assert.deepEqual(sent, ['/directives are great']);
});

test('/directive without a completed turn or with oversized text is rejected, not saved', async () => {
  const saved: unknown[] = [];
  const sink = (messages: Array<{ id: string; role: 'user' | 'assistant'; content: string }>) =>
    ({ sessionId: 's1', messages, save: (d: unknown) => { saved.push(d); } });
  let cleared = false;
  await assert.rejects(submitChatDraft('/directive', async () => {}, () => { cleared = true; }, sink([])));
  await assert.rejects(submitChatDraft('/directive', async () => {}, () => { cleared = true; },
    sink([{ id: 'u', role: 'user', content: 'pending question' }])));
  await assert.rejects(submitChatDraft(`/directive ${'x'.repeat(2001)}`, async () => {}, () => { cleared = true; }, sink([])));
  assert.equal(cleared, false, 'a rejected directive keeps the draft');
  assert.deepEqual(saved, []);
});
