import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceMessage } from '../../src/data/seedData';
import {
  CONTINUE_GENERATION_PROMPT,
  continueInterruptedTurn,
  historyWithoutMessage,
  mergeContinueReply
} from '../../src/hooks/chatContinueGeneration';
import {
  resolveChatSessionModelId,
  resolveChatSessionTemperature
} from '../../src/hooks/chatSessionParams';
import { selectSendHistory } from '../../src/hooks/chatTurnSend';
import {
  GENERATION_ENDED_EARLY_NOTE,
  GENERATION_STOPPED_NOTE
} from '../../src/utils/chatInterrupted';

function message(
  id: string,
  role: WorkspaceMessage['role'],
  content: string
): WorkspaceMessage {
  return { id, role, content };
}

test('chat send prefers the session model and falls back to the global model when the session model is empty', () => {
  assert.equal(resolveChatSessionModelId('session-gguf', 'global-gguf'), 'session-gguf');
  assert.equal(resolveChatSessionModelId('', 'global-gguf'), 'global-gguf');
  assert.equal(resolveChatSessionModelId(undefined, 'global-gguf'), 'global-gguf');
});

test('chat send prefers a numeric session temperature and otherwise uses the global default', () => {
  assert.equal(resolveChatSessionTemperature(0.2, 0.7), 0.2);
  assert.equal(resolveChatSessionTemperature(0, 0.7), 0);
  assert.equal(resolveChatSessionTemperature(undefined, 0.7), 0.7);
  assert.equal(resolveChatSessionTemperature('hot', 0.7), 0.7);
});

test('continueInterruptedTurn keeps the last user message, strips the interruption note, and asks the model to continue', () => {
  const stopped = continueInterruptedTurn([
    message('u1', 'user', 'Write a long answer.'),
    message('a1', 'assistant', `Partial answer text.\n\n${GENERATION_STOPPED_NOTE}`)
  ]);
  assert.ok(stopped);
  assert.equal(stopped.prompt, CONTINUE_GENERATION_PROMPT);
  assert.equal(stopped.history.length, 2);
  assert.equal(stopped.history[0].id, 'u1');
  assert.equal(stopped.history[0].content, 'Write a long answer.');
  assert.equal(stopped.history[1].id, 'a1');
  assert.equal(stopped.history[1].role, 'assistant');
  assert.equal(stopped.history[1].content, 'Partial answer text.');
  assert.equal(stopped.history[1].content.includes(GENERATION_STOPPED_NOTE), false);
  assert.equal(stopped.assistantId, 'a1');
  assert.equal(stopped.partialText, 'Partial answer text.');

  const endedEarly = continueInterruptedTurn([
    message('u2', 'user', 'Keep going.'),
    message('a2', 'assistant', `More partial text.\n\n${GENERATION_ENDED_EARLY_NOTE}`)
  ]);
  assert.ok(endedEarly);
  assert.equal(endedEarly.history[1].content, 'More partial text.');
  assert.equal(endedEarly.prompt, 'Continue the previous reply from where it stopped. Do not repeat text already written.');
});

test('continueInterruptedTurn is a no-op when there is nothing interrupted to continue', () => {
  assert.equal(continueInterruptedTurn([]), null);
  assert.equal(continueInterruptedTurn([message('u1', 'user', 'Hello')]), null);
  assert.equal(
    continueInterruptedTurn([
      message('u1', 'user', 'Hello'),
      message('a1', 'assistant', 'A finished reply.')
    ]),
    null
  );
});

test('mergeContinueReply keeps the interrupted prefix and does not duplicate a repeated continuation', () => {
  assert.equal(mergeContinueReply('Partial answer.', 'Next sentence.'), 'Partial answer.\nNext sentence.');
  assert.equal(mergeContinueReply('Partial answer.', 'Partial answer. Next sentence.'), 'Partial answer. Next sentence.');
  assert.deepEqual(
    historyWithoutMessage(
      [message('u1', 'user', 'Hi'), message('a1', 'assistant', 'Partial')],
      'a1'
    ).map((item) => item.id),
    ['u1']
  );
});

test('selectSendHistory uses a continue history override and still supports regenerate truncation', () => {
  const messages = [
    message('u1', 'user', 'First'),
    message('a1', 'assistant', 'Reply'),
    message('u2', 'user', 'Second')
  ];
  const override = [
    message('u1', 'user', 'First'),
    message('a1', 'assistant', 'Partial')
  ];
  assert.deepEqual(selectSendHistory(messages, undefined, override), override);
  assert.deepEqual(selectSendHistory(messages, 'u2'), messages.slice(0, 2));
  assert.deepEqual(selectSendHistory(messages), messages);
});

test('useChatController source prefers session model and temperature and exports continue generation', () => {
  const controller = fs.readFileSync(
    path.join(process.cwd(), 'src', 'hooks', 'useChatController.ts'),
    'utf-8'
  );
  const actions = fs.readFileSync(
    path.join(process.cwd(), 'src', 'hooks', 'chatSessionActions.ts'),
    'utf-8'
  );
  assert.ok(controller.includes('resolveChatSessionModelId(activeSession.modelId, activeModelId)'));
  assert.ok(controller.includes('resolveChatSessionTemperature(activeSession.temperature, defaultTemperature)'));
  assert.equal(controller.includes('activeModelId || activeSession.modelId'), false);
  assert.equal(controller.includes('defaultTemperature ?? activeSession.temperature'), false);
  assert.ok(controller.includes('handleContinueGeneration'));
  assert.ok(actions.includes('continueInterruptedTurn(activeMessages)'));
  assert.ok(actions.includes('historyOverride: continued.history'));
  assert.ok(actions.includes('continueAssistantId: continued.assistantId'));
  assert.ok(controller.includes('continueAssistantId'));
  assert.equal(controller.includes('[...baseHistory, userMessage]'), true);
  assert.ok(controller.includes('handleStopStreaming'));
  assert.ok(controller.includes('handleRegenerateLastResponse'));
  assert.ok(controller.includes('handleEditMessage'));
});
