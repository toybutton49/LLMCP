// Keys written by older workspaces before retrieval was limited to Nomic memory; dropped on load and restore.
const LEGACY_WORKSPACE_KEYS = [
  'ragConfig', 'ragDocuments', 'vaultFiles', 'vaultMatrixColumns', 'fileRepoMigrationCompleted'
] as const;

/** Returns the stored memory embedding settings, falling back to the legacy key older workspaces used. */
export function readMemoryEmbeddingConfigSource(raw: Record<string, unknown>): unknown {
  return raw.memoryEmbeddingConfig ?? raw.ragConfig;
}

const LEGACY_ENGINE_SETTING_KEYS = ['ragStorageDirectory'] as const;

export function stripLegacyWorkspaceFields<T extends Record<string, unknown>>(raw: T): T {
  const next: Record<string, unknown> = { ...raw };
  for (const key of LEGACY_WORKSPACE_KEYS) delete next[key];
  const engineSettings = next.engineSettings;
  if (engineSettings && typeof engineSettings === 'object' && !Array.isArray(engineSettings)) {
    const cleanEngineSettings: Record<string, unknown> = { ...engineSettings };
    for (const key of LEGACY_ENGINE_SETTING_KEYS) delete cleanEngineSettings[key];
    next.engineSettings = cleanEngineSettings;
  }
  return next as T;
}
