import type { CallableToolSchema } from './types';

export const MEMORY_PROBE_TOOL_NAME = 'memory_probe';

export const MEMORY_PROBE_TOOL_SCHEMA: CallableToolSchema = {
  name: MEMORY_PROBE_TOOL_NAME,
  description: 'Search persistent memory: saved memory rules plus every archived chat turn from this and earlier conversations. Facts the user shared in earlier chats are found here.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: {
        type: 'STRING',
        description: 'A focused query describing the saved context needed.'
      },
      scope: {
        type: 'STRING',
        description: 'Optional. "all" (default) searches everything; "memories" searches only saved memory rules; "conversations" searches only archived chat turns. Use "all" unless one source is specifically needed.'
      },
      topK: {
        type: 'NUMBER',
        description: 'Optional maximum number of matching records.'
      }
    },
    required: ['query']
  }
};
