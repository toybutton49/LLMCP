import { DUPLICATE_DIRECTIVE_TEXT } from '../../data/memoryUiText';

export interface DirectiveDuplicateMatch {
  memoryId: string;
  key: string;
  fact: string;
  isActive: boolean;
  similarity: number;
}

export interface DirectiveDuplicateCheck {
  threshold: number;
  matches: DirectiveDuplicateMatch[];
  /** Set when the Nomic check could not run; saving still proceeds. */
  error?: string;
}

export type DirectiveSaveDecision =
  | { kind: 'save'; warning?: string }
  | { kind: 'duplicate'; matches: DirectiveDuplicateMatch[] };

/** Asks the server's Nomic embedder for stored directives that are near-duplicates of the text. */
export async function requestDirectiveDuplicates(
  text: string,
  excludeId?: string,
  fetchImpl: typeof fetch = fetch,
  title?: string
): Promise<DirectiveDuplicateCheck> {
  try {
    const response = await fetchImpl('/api/memory/similar-directives', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ...(title ? { title } : {}), ...(excludeId ? { excludeId } : {}) })
    });
    const body = await response.json().catch(() => ({})) as Partial<DirectiveDuplicateCheck> & { error?: string };
    if (!response.ok) {
      return { threshold: 0, matches: [], error: body.error || `HTTP ${response.status}` };
    }
    return {
      threshold: Number(body.threshold) || 0,
      matches: Array.isArray(body.matches) ? body.matches : []
    };
  } catch (error) {
    return { threshold: 0, matches: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/** Decides whether a directive can be saved directly or needs the user to confirm a near-duplicate. */
export async function guardDirectiveSave(
  fact: string,
  check: (fact: string) => Promise<DirectiveDuplicateCheck>
): Promise<DirectiveSaveDecision> {
  const result = await check(fact);
  if (result.matches.length > 0) return { kind: 'duplicate', matches: result.matches };
  return result.error ? { kind: 'save', warning: DUPLICATE_DIRECTIVE_TEXT.checkUnavailable(result.error) } : { kind: 'save' };
}
