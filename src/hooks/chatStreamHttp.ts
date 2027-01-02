export async function readChatStreamFailure(response: Response): Promise<string> {
  const fallback = `Built-in server responded with status ${response.status}`;
  try {
    const body = await response.json() as { error?: unknown };
    if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
  } catch {
    return fallback;
  }
  return fallback;
}
