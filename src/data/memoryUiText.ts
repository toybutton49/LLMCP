// User-facing text for the Memory Probe panel and the /directive chat command.

export const DIRECTIVE_TEXT = {
  command: '/directive',
  turnUserLabel: 'User',
  turnAssistantLabel: 'Assistant',
  tag: 'directive',
  maxFactChars: 2000,
  importance: 4,
  noTurnError: 'There is no completed turn to save yet. Type /directive followed by the text to save instead.',
  tooLongError: (max: number) => `Directives are limited to ${max} characters.`,
  composerHint: 'Type /directive <text> to save a directive, or /directive alone to save the latest turn.'
} as const;

export const MEMORY_PROBE_TEXT = {
  heading: 'Probe',
  description: 'Search the memory database the same way the model does: Nomic embeddings ranked by similarity.',
  queryLabel: 'Probe query',
  queryPlaceholder: 'What do you want to find in memory?',
  scopeLabel: 'Scope',
  scopes: [
    { value: 'all', label: 'All memory' },
    { value: 'memories', label: 'Directives' },
    { value: 'conversations', label: 'Conversation turns' }
  ],
  topKLabel: 'Results',
  submit: 'Probe',
  running: 'Probing...',
  saveAsDirective: 'Save as directive',
  saved: 'Saved',
  noHits: (searched: number, minScore: number) =>
    `No records met the retrieval threshold (${minScore}) among ${searched} searched record(s).`,
  summary: (searched: number, total: number, hits: number, durationMs: number, model: string, dimensions: number) =>
    `Searched ${searched} of ${total} records with ${model} (${dimensions} dimensions) in ${durationMs} ms. ${hits} hit(s).`,
  recordTypeLabels: {
    memory_directive: 'Directive',
    conversation_turn: 'Conversation turn'
  } as Record<string, string>,
  cosineLabel: 'cosine',
  hybridLabel: 'hybrid',
  failed: 'Memory probe failed'
} as const;
