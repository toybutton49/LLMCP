import { CHAT_TITLE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { stripThinkingTags } from '../../src/utils/promptAndMutations';

export interface SessionTitleRequest {
  endpointUrl: string;
  modelName: string;
  userPrompt: string;
  assistantReply: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
}

const MARKDOWN_CHARS = new Set(['*', '_', '`', '#']);
const EDGE_CHARS = new Set(['"', '\'', '\u201c', '\u201d', '\u2018', '\u2019', '.', '!', '?', ':', ';', ',', '-', ' ']);
const TITLE_LABEL = 'title:';

/** Reduces a model reply to one clean sidebar title, or null when nothing usable remains. */
export function cleanSessionTitle(raw: string): string | null {
  const firstLine = stripThinkingTags(raw).split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  let text = [...firstLine].filter((ch) => !MARKDOWN_CHARS.has(ch)).join('').trim();
  if (text.toLowerCase().startsWith(TITLE_LABEL)) text = text.slice(TITLE_LABEL.length);
  let start = 0;
  let end = text.length;
  while (start < end && EDGE_CHARS.has(text[start])) start++;
  while (end > start && EDGE_CHARS.has(text[end - 1])) end--;
  const words = text.slice(start, end).split(' ').filter(Boolean).slice(0, CHAT_TITLE_DEFAULTS.maxWords);
  while (words.length > 1 && words.join(' ').length > CHAT_TITLE_DEFAULTS.maxChars) words.pop();
  const title = words.join(' ').slice(0, CHAT_TITLE_DEFAULTS.maxChars).trim();
  return title || null;
}

/** Asks the already-loaded chat model to name a chat from its first exchange; never throws. */
export async function generateSessionTitle(request: SessionTitleRequest): Promise<string | null> {
  const limit = CHAT_TITLE_DEFAULTS.maxInputChars;
  const exchange = `User: ${request.userPrompt.trim().slice(0, limit)}\n\n` +
    `Assistant: ${stripThinkingTags(request.assistantReply).trim().slice(0, limit)}`;
  try {
    const response = await (request.fetchImpl ?? fetch)(request.endpointUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(CHAT_TITLE_DEFAULTS.timeoutMs)]),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: request.modelName,
        messages: [
          { role: 'system', content: CHAT_TITLE_DEFAULTS.instruction },
          { role: 'user', content: exchange }
        ],
        temperature: CHAT_TITLE_DEFAULTS.temperature,
        max_tokens: CHAT_TITLE_DEFAULTS.maxTokens,
        stream: false,
        chat_template_kwargs: { enable_thinking: false }
      })
    });
    if (!response.ok) return null;
    const body = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = body.choices?.[0]?.message?.content;
    return typeof content === 'string' ? cleanSessionTitle(content) : null;
  } catch {
    return null;
  }
}
