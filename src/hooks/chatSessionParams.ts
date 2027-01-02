/** Per-chat model wins when the session has one; an empty session model falls back to the global model. */
export function resolveChatSessionModelId(
  sessionModelId: string | undefined,
  activeModelId: string
): string {
  return sessionModelId || activeModelId;
}

/** Per-chat temperature wins when the session stores a number; otherwise the global default is used. */
export function resolveChatSessionTemperature(
  sessionTemperature: unknown,
  defaultTemperature: number | undefined
): number | undefined {
  if (typeof sessionTemperature === 'number') return sessionTemperature;
  return defaultTemperature;
}
