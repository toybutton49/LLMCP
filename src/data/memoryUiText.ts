// User-facing text for the Memory Probe panel and the /directive chat command.

export const DIRECTIVE_TEXT = {
  command: '/directive',
  turnUserLabel: 'User',
  turnAssistantLabel: 'Assistant',
  tag: 'directive',
  maxFactChars: 2000,
  importance: 4,
  noTurnError: 'There is no completed answer to save yet. Type /directive followed by the instruction you want to save.',
  tooLongError: (max: number) => `Directives are limited to ${max} characters.`,
  composerHint: 'Type /directive followed by an instruction to remember it. Use /directive by itself to save the latest answer.'
} as const;

export const MEMORY_PROBE_TEXT = {
  heading: 'Search Memory',
  description: 'Find saved information by meaning, or search chats, saved instructions, and settings for exact words.',
  modeLabel: 'Search mode',
  modes: [
    { value: 'meaning', label: 'By meaning', hint: 'Find related ideas, even when the wording is different' },
    { value: 'exact', label: 'Exact text', hint: 'Find literal words, IDs, or field values' }
  ],
  queryLabel: 'Memory search',
  queryPlaceholder: 'What are you trying to find?',
  exactPlaceholder: 'Enter words, an ID, or a field value (or leave blank for recent records)',
  collectionLabel: 'Records',
  collections: [
    { value: 'all', label: 'All records' },
    { value: 'sessions', label: 'Chats' },
    { value: 'messages', label: 'Messages' },
    { value: 'memories', label: 'Instructions' },
    { value: 'engineSettings', label: 'Settings' }
  ],
  sortLabel: 'Sort order',
  limitLabel: 'Record limit',
  limitOptions: [10, 25, 50],
  viewLabel: 'Result view',
  querySubmit: 'Search',
  queryRunning: 'Searching...',
  queryFailed: 'Search could not be completed',
  scopeLabel: 'Scope',
  scopes: [
    { value: 'all', label: 'All memory' },
    { value: 'memories', label: 'Instructions' },
    { value: 'conversations', label: 'Conversation turns' }
  ],
  topKLabel: 'Results',
  topKOption: (count: number) => `Top ${count}`,
  submit: 'Search',
  running: 'Searching...',
  saveAsDirective: 'Save as instruction',
  saved: 'Saved',
  resultsListLabel: 'Memory search results',
  noHits: (searched: number, _minScore: number) =>
    `No close matches were found in ${searched} records. Lower the relevance threshold in Settings > Memory if needed.`,
  summary: (searched: number, total: number, hits: number, durationMs: number, _model: string, _dimensions: number) =>
    `Found ${hits} match${hits === 1 ? '' : 'es'} by searching ${searched} of ${total} records in ${durationMs} ms.`,
  recordTypeLabels: {
    memory_directive: 'Instruction',
    conversation_turn: 'Conversation turn'
  } as Record<string, string>,
  cosineLabel: 'cosine',
  hybridLabel: 'hybrid',
  failed: 'Memory search failed'
} as const;

export const DIRECTIVE_SWITCH_TEXT = {
  on: 'On',
  off: 'Off',
  turnOn: (key: string) => `Turn on "${key}" so Octopus can use it`,
  turnOff: (key: string) => `Turn off "${key}" so it is no longer used automatically`
} as const;

export const DUPLICATE_DIRECTIVE_TEXT = {
  title: 'Similar instruction already saved',
  description: 'This looks similar to something you already saved. Update the existing item, or keep both.',
  newLabel: 'New instruction',
  similarity: (score: number) => `${Math.round(score * 100)}% similar`,
  offBadge: 'Off',
  updateExisting: 'Update this one',
  saveAnyway: 'Save anyway',
  cancel: 'Cancel',
  checking: 'Checking for similar directives...',
  updated: (key: string) => `Updated "${key}" instead of saving a duplicate.`,
  checkUnavailable: (error: string) => `Saved, but the duplicate check was unavailable: ${error}`
} as const;

export const REINDEX_TEXT = {
  button: 'Refresh Memory Search',
  running: (done: number, total: number) => `Re-indexing ${done}/${total}`,
  done: (total: number) => `Refreshed search data for ${total} record(s).`,
  failed: (error: string) => `Re-index failed: ${error}`,
  busy: 'A re-index is already running.',
  title: 'Refresh the searchable index for saved directives and conversation turns.'
} as const;
