// Conservative, tokenizer-free token estimate used for context budgeting and usage meters.
export const TOKENS_PER_WORD_ESTIMATE = 1.33;

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const punctChars = ',;:{}[]"()-_/<>=+*|\\';
  let digits = 0;
  let punct = 0;
  let otherAscii = 0;
  let nonAscii = 0;
  let words = 0;
  let inWord = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    const code = trimmed.charCodeAt(i);
    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      words++;
    }
    if (code > 127) nonAscii++;
    else if (ch >= '0' && ch <= '9') digits++;
    else if (punctChars.includes(ch)) punct++;
    else otherAscii++;
  }
  const wordEstimate = words * TOKENS_PER_WORD_ESTIMATE + nonAscii * 0.5;
  const charDensityEstimate = otherAscii / 4 + digits / 2 + punct * 0.85 + nonAscii * 1.5;
  return Math.max(
    1,
    Math.ceil(trimmed.length / 4),
    Math.ceil(wordEstimate),
    Math.ceil(charDensityEstimate)
  );
}
