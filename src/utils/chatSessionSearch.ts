import type { WorkspaceMessage, WorkspaceSession } from '../data/seedData';

export function sessionMatchesChatSearch(
  session: Pick<WorkspaceSession, 'title'>,
  messages: Array<Pick<WorkspaceMessage, 'content'>> | undefined,
  query: string
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (session.title.toLowerCase().includes(needle)) return true;
  if (!messages || messages.length === 0) return false;
  for (const message of messages) {
    const content = (message.content || '').toLowerCase();
    if (content.includes(needle)) return true;
  }
  return false;
}

export function sortSessionsPinnedFirst<T extends { pinned?: boolean }>(sessions: T[]): T[] {
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const session of sessions) {
    if (session.pinned === true) pinned.push(session);
    else unpinned.push(session);
  }
  return pinned.concat(unpinned);
}

export function filterAndSortChatSessions(
  sessions: WorkspaceSession[],
  query: string,
  messagesBySession?: Record<string, WorkspaceMessage[]>
): WorkspaceSession[] {
  const matched = sessions.filter((session) =>
    sessionMatchesChatSearch(session, messagesBySession?.[session.id], query)
  );
  return sortSessionsPinnedFirst(matched);
}
