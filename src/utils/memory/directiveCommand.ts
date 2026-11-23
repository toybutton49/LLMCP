import type { MemoryFactInput } from '../workspaceTypes';
import type { WorkspaceMessage } from '../../data/seedData';
import { DIRECTIVE_TEXT } from '../../data/memoryUiText';
import { synthesizeMemoryKey } from './memoryScanner';

export type DirectiveCommand =
  | { kind: 'none' }
  | { kind: 'text'; text: string }
  | { kind: 'latest_turn' };

export function parseDirectiveCommand(input: string): DirectiveCommand {
  const trimmed = (input || '').trim();
  const command = DIRECTIVE_TEXT.command;
  if (!trimmed.toLowerCase().startsWith(command)) return { kind: 'none' };
  const rest = trimmed.slice(command.length);
  // "/directives" or "/directive-x" are ordinary prompts, not the command.
  if (rest && rest[0] !== ' ' && rest[0] !== '\n' && rest[0] !== '\t' && rest[0] !== '\r') return { kind: 'none' };
  const text = rest.trim();
  return text ? { kind: 'text', text } : { kind: 'latest_turn' };
}

function findLatestTurn(messages: WorkspaceMessage[]): { prompt: string; answer: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const answer = messages[i];
    if (answer.role !== 'assistant' || !answer.content.trim()) continue;
    for (let j = i - 1; j >= 0; j--) {
      const question = messages[j];
      if (question.role !== 'user') continue;
      if (!question.content.trim() || parseDirectiveCommand(question.content).kind !== 'none') break;
      return { prompt: question.content.trim(), answer: answer.content.trim() };
    }
    return null;
  }
  return null;
}

/** Formats the most recent completed exchange (user prompt and its answer) as directive text. */
export function formatLatestTurn(messages: WorkspaceMessage[]): string | null {
  const turn = findLatestTurn(messages);
  return turn
    ? `${DIRECTIVE_TEXT.turnUserLabel}: ${turn.prompt}\n${DIRECTIVE_TEXT.turnAssistantLabel}: ${turn.answer}`
    : null;
}

export function buildDirectiveMemory(text: string, sourceSessionId?: string, keySource?: string): Omit<MemoryFactInput, 'id'> {
  const fact = text.trim();
  if (!fact) throw new Error(DIRECTIVE_TEXT.noTurnError);
  if (fact.length > DIRECTIVE_TEXT.maxFactChars) throw new Error(DIRECTIVE_TEXT.tooLongError(DIRECTIVE_TEXT.maxFactChars));
  const now = new Date().toISOString();
  return {
    key: synthesizeMemoryKey(keySource?.trim() || fact, 'system_directive'),
    fact,
    category: 'system_directive',
    promptType: 'system',
    isActive: true,
    pinned: false,
    importance: DIRECTIVE_TEXT.importance,
    tags: [DIRECTIVE_TEXT.tag],
    source: 'manual',
    sourceSessionId,
    createdAt: now,
    updatedAt: now
  };
}

/** Resolves a /directive command into the memory to save, or null when the input is a normal prompt. */
export function resolveDirectiveCommand(
  input: string,
  messages: WorkspaceMessage[],
  sourceSessionId?: string
): Omit<MemoryFactInput, 'id'> | null {
  const command = parseDirectiveCommand(input);
  if (command.kind === 'none') return null;
  if (command.kind === 'text') return buildDirectiveMemory(command.text, sourceSessionId);
  const turn = findLatestTurn(messages);
  const formatted = formatLatestTurn(messages);
  if (!turn || !formatted) throw new Error(DIRECTIVE_TEXT.noTurnError);
  return buildDirectiveMemory(formatted.slice(0, DIRECTIVE_TEXT.maxFactChars), sourceSessionId, turn.prompt);
}
