export const CHAT_DRAFTS_STORAGE_KEY = 'llmcp-chat-drafts-v1';

function getLocalStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function normalizeChatDrafts(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const drafts: Record<string, string> = {};
  for (const [sessionId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!sessionId || typeof value !== 'string') continue;
    drafts[sessionId] = value;
  }
  return drafts;
}

export function loadChatDrafts(): Record<string, string> {
  try {
    const storage = getLocalStorage();
    if (!storage) return {};
    const raw = storage.getItem(CHAT_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    return normalizeChatDrafts(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveChatDrafts(drafts: Record<string, string>): void {
  try {
    const storage = getLocalStorage();
    if (!storage) return;
    storage.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(normalizeChatDrafts(drafts)));
  } catch {
    // Draft persistence must never throw into the UI.
  }
}

export function pruneChatDrafts(
  drafts: Record<string, string>,
  sessionIds: Iterable<string>
): Record<string, string> {
  const allowed = new Set<string>();
  for (const sessionId of sessionIds) {
    if (sessionId) allowed.add(sessionId);
  }
  const next: Record<string, string> = {};
  for (const [sessionId, value] of Object.entries(normalizeChatDrafts(drafts))) {
    if (allowed.has(sessionId)) next[sessionId] = value;
  }
  return next;
}

export function pruneStoredChatDrafts(sessionIds: Iterable<string>): Record<string, string> {
  const pruned = pruneChatDrafts(loadChatDrafts(), sessionIds);
  saveChatDrafts(pruned);
  return pruned;
}
