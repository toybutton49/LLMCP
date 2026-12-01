// User-facing text for the chat window and activity inside each Octopus response.

export const CHAT_ACTIVITY_TEXT = {
  reasoning: 'Octopus reasoning',
  reasoningStreaming: 'Octopus reasoning (streaming...)',
  webSearch: 'Web search',
  webSources: (count: number) => `${count} source${count === 1 ? '' : 's'}`,
  webChipTitle: (queries: string[], count: number) =>
    `Searched the web for ${queries.join(', ')}; ${count} source(s) returned`,
  memoryProbe: 'Memory probe',
  memoryProbeStats: (hits: number, searched: number, total: number, scope: string) =>
    `${hits} hits · ${searched}/${total} records · ${scope}`,
  memoryProbeTitle: (query: string, scope: string, widened: string, hits: number, searched: number, total: number) =>
    `Memory probe "${query}" in ${scope} memory${widened}: ${hits} hits from ${searched} of ${total} indexed records`,
  widenedFrom: (scope: string) => ` (widened from ${scope})`,
  verifyWithWeb: 'Verify with Web',
  verifyWithWebTitle: 'Search the web for this response',
  inspectSources: 'Inspect Sources',
  hideSources: 'Hide Sources',
  toolDetails: 'Tool details',
  hideToolDetails: 'Hide tool details',
  toolDuration: (ms: number) => `${ms}ms`
} as const;

export const CHAT_EMPTY_STATE_TEXT = {
  kicker: 'Your local AI assistant',
  intro: 'Ask Octopus a question, draft something, or explore an idea.',
  logoAlt: 'LLMCP Octopus Logo',
  starters: [
    { id: 'weather', label: 'Check live weather', hint: 'Live web search', prompt: 'What is the current temperature and weather in Chicago right now?' },
    { id: 'research', label: 'Verify a topic online', hint: 'Cited web sources', prompt: 'Search live web sources and summarize the latest verified developments on local GGUF inference.' },
    { id: 'architecture', label: 'Outline an architecture', hint: 'Structured answer', prompt: 'Design a clean, modular TypeScript service architecture with explicit failure boundaries.' },
    { id: 'directive', label: 'Save a directive', hint: 'Standing instruction', prompt: '/directive Always answer with a short summary first, then the details.' }
  ]
} as const;
