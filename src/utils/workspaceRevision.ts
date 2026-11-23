/**
 * In-memory copy of the server workspace revision this page last synchronized with.
 * Never persisted: a reloaded page always re-reads the revision from the server.
 */
let currentRevision: number | null = null;
export const workspaceWriteQueue = { current: Promise.resolve() };

export function queueWorkspaceWrite<T>(work: () => Promise<T>): Promise<T> {
  const result = workspaceWriteQueue.current.then(work, work);
  // The caller receives the failure; a rejected write must not permanently block later writes.
  workspaceWriteQueue.current = result.then(() => undefined, () => undefined);
  return result;
}

export function saveWorkspaceSettings<T extends object = object>(
  payload: object,
  onSaved?: (result: T) => void
): Promise<T> {
  return queueWorkspaceWrite(async () => {
    const response = await fetch('/api/settings/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(withBaseRevision(payload))
    });
    const result = await response.json() as T & { revision?: number; error?: string };
    if (!response.ok) throw new Error(result.error || `Settings could not be saved (${response.status}).`);
    setKnownWorkspaceRevision(result.revision);
    onSaved?.(result);
    return result;
  });
}

export function setKnownWorkspaceRevision(revision: unknown): void {
  if (typeof revision === 'number' && Number.isFinite(revision)) currentRevision = revision;
}

export function withBaseRevision<T extends object>(payload: T): T & { baseRevision?: number } {
  return currentRevision === null ? payload : { ...payload, baseRevision: currentRevision };
}
