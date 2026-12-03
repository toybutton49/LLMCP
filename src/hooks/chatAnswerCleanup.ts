import type { ToolInvocationResult } from '../utils/workspaceTypes';

const EMPTY_TOOL_ANSWER =
  'Octopus completed the tool work but did not have enough response space left to write a readable answer. The results are available in the tool details above. Retry with a shorter request or raise Maximum Reply Size.';

export function cleanToolEchoedAnswer(
  content: string,
  tools: ToolInvocationResult[]
): string {
  const original = content.trim();
  if (!original || tools.length === 0) return original;

  let echoedCharacters = 0;
  let firstEchoAt = original.length;
  for (const tool of tools) {
    const output = tool.outputSummary.trim();
    if (output.length < 60) continue;
    const index = original.indexOf(output);
    if (index < 0) continue;
    echoedCharacters += output.length;
    firstEchoAt = Math.min(firstEchoAt, index);
  }
  if (firstEchoAt === original.length || echoedCharacters / original.length < 0.35) {
    return original;
  }

  const prefix = original.slice(0, firstEchoAt).trim();
  const hasUsefulPrefix =
    prefix.length >= 120 &&
    !['[Tool ', '**System Context', '**Live Web Search', '**Calculator']
      .some((marker) => prefix.includes(marker));
  return hasUsefulPrefix ? prefix : EMPTY_TOOL_ANSWER;
}

export { EMPTY_TOOL_ANSWER };
