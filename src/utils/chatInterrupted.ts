import type { WorkspaceMessage } from '../data/seedData';

export const GENERATION_STOPPED_NOTE = '*[Generation stopped by operator]*';
export const GENERATION_ENDED_EARLY_NOTE =
  '*[Generation ended early. The partial reply was preserved. Retry or continue to finish it.]*';
export const GENERATION_CONNECTION_CLOSED_NOTE =
  '*[Reply was preserved after the connection closed. Continue or regenerate to finish it.]*';

export const INTERRUPTION_NOTES = [
  GENERATION_STOPPED_NOTE,
  GENERATION_ENDED_EARLY_NOTE,
  GENERATION_CONNECTION_CLOSED_NOTE
] as const;

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t';
}

function trimEdges(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isWhitespaceChar(value[start])) start += 1;
  while (end > start && isWhitespaceChar(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

function removeAllOccurrences(source: string, needle: string): string {
  if (!needle) return source;
  let result = source;
  let idx = result.indexOf(needle);
  while (idx !== -1) {
    result = result.slice(0, idx) + result.slice(idx + needle.length);
    idx = result.indexOf(needle);
  }
  return result;
}

export function isInterruptedAssistantMessage(
  message: Pick<WorkspaceMessage, 'role' | 'content'> | null | undefined
): boolean {
  if (!message || message.role !== 'assistant') return false;
  const content = String(message.content || '');
  for (const note of INTERRUPTION_NOTES) {
    if (content.includes(note)) return true;
  }
  return false;
}

export function stripInterruptionNote(content: string): string {
  let result = String(content || '');
  for (const note of INTERRUPTION_NOTES) {
    result = removeAllOccurrences(result, note);
  }
  return trimEdges(result);
}
