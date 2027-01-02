import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StructuredJsonMessage } from '../../src/components/chat/StructuredJsonMessage';
import {
  GENERATION_CONNECTION_CLOSED_NOTE,
  GENERATION_ENDED_EARLY_NOTE,
  GENERATION_STOPPED_NOTE,
  isInterruptedAssistantMessage,
  stripInterruptionNote
} from '../../src/utils/chatInterrupted';

const ROOT_DIR = process.cwd();

function visibleText(markup: string): string {
  let out = '';
  let inTag = false;
  for (let i = 0; i < markup.length; i++) {
    const ch = markup[i];
    if (ch === '<') {
      inTag = true;
      continue;
    }
    if (ch === '>') {
      inTag = false;
      continue;
    }
    if (!inTag) out += ch;
  }
  return out;
}

test('interrupted assistant detection recognizes both operator stop notes', () => {
  assert.equal(
    isInterruptedAssistantMessage({
      role: 'assistant',
      content: `Partial answer\n\n${GENERATION_STOPPED_NOTE}`
    }),
    true
  );
  assert.equal(
    isInterruptedAssistantMessage({
      role: 'assistant',
      content: `Partial answer\n\n${GENERATION_ENDED_EARLY_NOTE}`
    }),
    true
  );
  assert.equal(
    isInterruptedAssistantMessage({
      role: 'assistant',
      content: `Partial answer\n\n${GENERATION_CONNECTION_CLOSED_NOTE}`
    }),
    true
  );
  assert.equal(
    isInterruptedAssistantMessage({
      role: 'assistant',
      content: 'A finished reply.'
    }),
    false
  );
  assert.equal(
    isInterruptedAssistantMessage({
      role: 'user',
      content: GENERATION_STOPPED_NOTE
    }),
    false
  );
  assert.equal(isInterruptedAssistantMessage(null), false);
});

test('stripInterruptionNote removes stop notes with string scans only', () => {
  assert.equal(
    stripInterruptionNote(`Partial answer\n\n${GENERATION_STOPPED_NOTE}`),
    'Partial answer'
  );
  assert.equal(
    stripInterruptionNote(`${GENERATION_ENDED_EARLY_NOTE}\nKept text`),
    'Kept text'
  );
  assert.equal(
    stripInterruptionNote(`Lead ${GENERATION_STOPPED_NOTE} trail ${GENERATION_ENDED_EARLY_NOTE}`),
    'Lead  trail'
  );
  assert.equal(stripInterruptionNote('No interruption here.'), 'No interruption here.');
  assert.equal(stripInterruptionNote(''), '');
});

test('SourceVerificationDrawer source wires the verify with web button', () => {
  const drawerPath = path.join(ROOT_DIR, 'src', 'components', 'chat', 'SourceVerificationDrawer.tsx');
  const source = fs.readFileSync(drawerPath, 'utf-8');
  assert.ok(source.includes('onVerifyWithWeb'), 'drawer must destructure and use onVerifyWithWeb');
  assert.ok(source.includes('verify-with-web-btn'), 'drawer must expose verify-with-web-btn');
  assert.ok(source.includes('CHAT_ACTIVITY_TEXT.verifyWithWeb'), 'drawer must label the button from chat UI text');
});

test('StructuredJsonMessage renders verify, continue, timestamp, and markdown user prompts', () => {
  const completed = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: {
      id: 'asst-complete',
      role: 'assistant',
      content: 'Chicago is 41F and sunny.',
      createdAt: '2026-01-01T15:04:00.000Z',
      modelId: 'test-model'
    },
    onCopy: () => {},
    copiedId: null,
    onVerifyWithWeb: () => {}
  }));
  assert.ok(completed.includes('data-testid="verify-with-web-btn"'));
  assert.ok(completed.includes('Verify with Web'));
  assert.ok(completed.includes('data-testid="message-timestamp"'));

  const interrupted = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: {
      id: 'asst-stopped',
      role: 'assistant',
      content: `Partial reply\n\n${GENERATION_STOPPED_NOTE}`,
      createdAt: '2026-01-01T15:04:00.000Z',
      modelId: 'test-model'
    },
    onCopy: () => {},
    copiedId: null,
    onContinueGeneration: () => {}
  }));
  assert.ok(interrupted.includes('data-testid="continue-generation-btn"'));
  assert.ok(interrupted.includes('Partial reply'));
  assert.equal(interrupted.includes(GENERATION_STOPPED_NOTE), false);

  const streamingInterrupted = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: {
      id: 'asst-live',
      role: 'assistant',
      content: `Partial reply\n\n${GENERATION_STOPPED_NOTE}`,
      modelId: 'test-model'
    },
    isStreaming: true,
    onCopy: () => {},
    copiedId: null,
    onContinueGeneration: () => {}
  }));
  assert.equal(streamingInterrupted.includes('data-testid="continue-generation-btn"'), false);

  const userMarkup = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: {
      id: 'user-md',
      role: 'user',
      content: 'Please keep **this** bold.',
      createdAt: '2026-01-01T15:04:00.000Z'
    },
    onCopy: () => {},
    copiedId: null
  }));
  assert.ok(userMarkup.includes('data-testid="literal-user-prompt"'));
  assert.ok(userMarkup.includes('<strong'));
  assert.ok(userMarkup.includes('this'));

  const arithmeticMarkup = renderToStaticMarkup(React.createElement(StructuredJsonMessage, {
    message: {
      id: 'user-arith',
      role: 'user',
      content: 'Verify 180*6*1.10 and 33264+1080+2100+576 exactly.'
    },
    onCopy: () => {},
    copiedId: null
  }));
  assert.ok(visibleText(arithmeticMarkup).includes('180*6*1.10'));
  assert.equal(arithmeticMarkup.includes('<em>'), false);
});

test('ChatMessageList source accepts onContinueGeneration for the last interrupted reply', () => {
  const listPath = path.join(ROOT_DIR, 'src', 'components', 'chat', 'ChatMessageList.tsx');
  const source = fs.readFileSync(listPath, 'utf-8');
  assert.ok(source.includes('onContinueGeneration'));
  assert.ok(source.includes('isInterruptedAssistantMessage'));
});
