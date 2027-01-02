// User-facing text for the chat window and activity inside each Octopus response.

export const CHAT_ACTIVITY_TEXT = {
  reasoning: 'How Octopus reasoned',
  reasoningStreaming: 'Thinking...',
  webSearch: 'Web search',
  webSources: (count: number) => `${count} source${count === 1 ? '' : 's'}`,
  webChipTitle: (queries: string[], count: number) =>
    `Searched the web for ${queries.join(', ')}; ${count} source(s) returned`,
  memoryProbe: 'Memory search',
  memoryProbeStats: (hits: number, searched: number, total: number, scope: string) =>
    `${hits} hits · ${searched}/${total} records · ${scope}`,
  memoryProbeTitle: (query: string, scope: string, widened: string, hits: number, searched: number, total: number) =>
    `Memory search for "${query}" in ${scope}${widened}: ${hits} matches from ${searched} of ${total} indexed records`,
  widenedFrom: (scope: string) => ` (widened from ${scope})`,
  verifyWithWeb: 'Verify with Web',
  verifyWithWebTitle: 'Search the web for this response',
  continueGeneration: 'Continue',
  continueGenerationTitle: 'Continue this interrupted reply',
  toolDuration: (ms: number) => `${ms} ms`
} as const;

export const CHAT_EMPTY_STATE_TEXT = {
  kicker: 'Your local AI assistant',
  intro: 'Ask a question, draft something, or work through an idea.',
  logoAlt: 'LLMCP octopus mark',
  starters: [
    { id: 'weather', label: 'Check live weather', hint: 'Live web search', prompt: 'What is the current temperature and weather in Chicago right now?' },
    { id: 'research', label: 'Verify a topic online', hint: 'Cited web sources', prompt: 'Search live web sources and summarize the latest verified developments on local GGUF inference.' },
    { id: 'architecture', label: 'Plan an architecture', hint: 'Step-by-step plan', prompt: 'Design a clean, modular TypeScript service architecture with clear failure handling.' },
    { id: 'directive', label: 'Save an instruction', hint: 'Remember it in future chats', prompt: '/directive Always answer with a short summary first, then the details.' }
  ]
} as const;
