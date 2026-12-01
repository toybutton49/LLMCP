import type { CallableToolSchema } from './types';

export const MEMORY_PROBE_TOOL_NAME = 'memory_probe';

export const MEMORY_PROBE_TOOL_SCHEMA: CallableToolSchema = {
  name: MEMORY_PROBE_TOOL_NAME,
  description: 'Search saved directives and archived chat turns when recall or missing context requires it. No permission needed.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: {
        type: 'STRING',
        description: 'A focused query describing the saved context needed.'
      },
      scope: {
        type: 'STRING',
        description: '"all" (default), "memories" (saved directives only), or "conversations" (archived turns only). Prefer "all".'
      },
      topK: {
        type: 'NUMBER',
        description: 'Optional maximum number of matching records.'
      }
    },
    required: ['query']
  }
};
