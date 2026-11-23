// Unified Web Search, Fetch & Context Grounding Tool Plugin
import type { RegisteredToolPlugin } from '../types';

export const webSearchPlugin: RegisteredToolPlugin = {
  definition: {
    id: 'web_search',
    name: 'Web Search, Fetch & Context',
    category: 'Web & Research',
    description:
      'Unified web tool that searches live documentation, fetches HTTP/HTTPS URLs into clean Markdown, and grounds context passages.',
    parameterSummary: 'query?: string, url?: string, mode?: "search" | "fetch" | "context", maxResults?: number',
    version: '3.0.0'
  },
  aliases: ['web_fetch', 'web_context', 'web_tool', 'web_ops', 'web_research', 'web'],
  schema: {
    name: 'web_search',
    description:
    'Use this tool whenever the user explicitly requests online search or provides a URL, and before answering questions requiring current, latest, recent, or time-sensitive external information. Supports live search, HTTP/HTTPS page fetch, and context retrieval.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Search query or topic to research and ground.'
        },
        url: {
          type: 'STRING',
          description: 'Optional target HTTP/HTTPS URL to fetch and extract readable Markdown from.'
        },
        mode: {
          type: 'STRING',
          description: 'Optional operation mode: "search" (default), "fetch", or "context".'
        },
        action: {
          type: 'STRING',
          description: 'Optional alias for mode: "search", "fetch", or "context".'
        },
        maxResults: {
          type: 'NUMBER',
          description: 'Maximum number of results or passages to return (default 5).'
        }
      },
      required: []
    }
  },
  invokeDirect: () => {
    throw new Error('web_search must be executed by the server web-tool routes.');
  }
};

// Backwards-compatible exports pointing to the unified web tool plugin
export const webFetchPlugin: RegisteredToolPlugin = webSearchPlugin;
export const webContextPlugin: RegisteredToolPlugin = webSearchPlugin;
