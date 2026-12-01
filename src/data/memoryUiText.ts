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
  heading: 'Probe & Query',
  description: 'Search memory by meaning, the same way the model does with Nomic embeddings, or by exact text across saved chats, directives, and settings.',
  modeLabel: 'Search mode',
  modes: [
    { value: 'meaning', label: 'By meaning', hint: 'Nomic embeddings ranked by similarity' },
    { value: 'exact', label: 'Exact text', hint: 'Literal match on saved records, no model needed' }
  ],
  queryLabel: 'Probe query',
  queryPlaceholder: 'What do you want to find in memory?',
  exactPlaceholder: 'Text, ID, or field value (leave empty to list newest records)',
  collectionLabel: 'Records',
  collections: [
    { value: 'all', label: 'All records' },
    { value: 'sessions', label: 'Chats' },
    { value: 'messages', label: 'Messages' },
    { value: 'memories', label: 'Directives' },
    { value: 'engineSettings', label: 'Settings' }
  ],
  sortLabel: 'Sort order',
  limitLabel: 'Record limit',
  limitOptions: [10, 25, 50],
  viewLabel: 'Result view',
  querySubmit: 'Query',
  queryRunning: 'Querying...',
  queryFailed: 'Database query failed',
  scopeLabel: 'Scope',
  scopes: [
    { value: 'all', label: 'All memory' },
    { value: 'memories', label: 'Directives' },
    { value: 'conversations', label: 'Conversation turns' }
  ],
  topKLabel: 'Results',
  topKOption: (count: number) => `Top ${count}`,
  submit: 'Probe',
  running: 'Probing...',
  saveAsDirective: 'Save as directive',
  saved: 'Saved',
  resultsListLabel: 'Probe results',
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

export const DIRECTIVE_SWITCH_TEXT = {
  on: 'On',
  off: 'Off',
  turnOn: (key: string) => `Turn on directive "${key}" so it is added to the system prompt`,
  turnOff: (key: string) => `Turn off directive "${key}" so it is no longer added to the system prompt`
} as const;

export const DUPLICATE_DIRECTIVE_TEXT = {
  title: 'Similar directive already saved',
  description: 'Nomic found saved directives that say nearly the same thing. Update one of them, or save this as a new directive anyway.',
  newLabel: 'New directive',
  similarity: (score: number) => `${Math.round(score * 100)}% similar`,
  offBadge: 'Off',
  updateExisting: 'Update this one',
  saveAnyway: 'Save anyway',
  cancel: 'Cancel',
  checking: 'Checking for similar directives...',
  updated: (key: string) => `Updated directive "${key}" instead of saving a duplicate.`,
  checkUnavailable: (error: string) => `Saved without a duplicate check: ${error}`
} as const;

export const REINDEX_TEXT = {
  button: 'Re-index everything',
  running: (done: number, total: number) => `Re-indexing ${done}/${total}`,
  done: (total: number) => `Re-indexed ${total} record(s) with Nomic.`,
  failed: (error: string) => `Re-index failed: ${error}`,
  busy: 'A re-index is already running.',
  title: 'Send every directive and conversation turn back through the Nomic embedder and refresh their stored vectors.'
} as const;
