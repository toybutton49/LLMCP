import type { WorkspaceMessage } from '../data/seedData';

export interface ChatMarkdownExportInput {
  title: string;
  modelId: string;
  messages: WorkspaceMessage[];
}

function appendBlock(lines: string[], heading: string, body: string): void {
  const trimmed = body.trim();
  if (!trimmed) return;
  lines.push(heading);
  lines.push('');
  lines.push(trimmed);
  lines.push('');
}

export function buildChatMarkdown(input: ChatMarkdownExportInput): string {
  const title = input.title.trim() || 'Untitled chat';
  const modelId = input.modelId.trim() || 'unknown';
  const lines: string[] = [
    `# ${title}`,
    '',
    `Model: ${modelId}`,
    ''
  ];

  for (const message of input.messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      appendBlock(lines, '## User', message.content || '');
      continue;
    }
    if (message.role === 'assistant') {
      const reasoning = (message.reasoningContent || '').trim();
      if (reasoning) {
        appendBlock(lines, '### Reasoning', reasoning);
      }
      appendBlock(lines, '## Assistant', message.content || '');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

function sanitizeDownloadFilename(filename: string): string {
  const invalid = '<>:"/\\|?*';
  let cleaned = '';
  for (const ch of filename) {
    const code = ch.charCodeAt(0);
    if (code < 32 || invalid.includes(ch)) {
      cleaned += '-';
    } else {
      cleaned += ch;
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return 'chat.md';
  if (trimmed.toLowerCase().endsWith('.md')) return trimmed;
  return `${trimmed}.md`;
}

export function downloadChatMarkdown(filename: string, markdown: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = sanitizeDownloadFilename(filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
