// Deterministic Streaming Filter & Cleaner for Inline XML/JSON Tool Calls (Zero Regex)
import {
  detectRawJsonToolCalls,
  extractJsonSpans,
  isTopLevelJsonComplete,
  stripRawJsonToolCalls
} from './chatToolDetector';

function isToolTagPrefix(text: string): boolean {
  const lower = text.toLowerCase();
  return '<tool_call>'.startsWith(lower) || '<function='.startsWith(lower);
}

function isClosingTagPrefix(text: string, closeTag: string): boolean {
  const lower = text.toLowerCase();
  return lower.length > 0 && closeTag.startsWith(lower);
}

function findFirstJsonCandidateIndex(text: string): number {
  const lower = text.toLowerCase();
  const candidates = [
    lower.indexOf('```json'),
    text.indexOf('[{'),
    text.indexOf('{')
  ].filter((idx) => idx !== -1);
  return candidates.length > 0 ? Math.min(...candidates) : -1;
}

function hasPartialJsonFencePrefix(tail: string): boolean {
  const lower = tail.toLowerCase();
  return '```json'.startsWith(lower) || '[{'.startsWith(lower);
}

function isRawJsonToolCandidate(
  text: string,
  allowedToolNames: Set<string>
): { isCandidate: boolean; shouldFlush: boolean } {
  const trimmed = text.trimStart();
  if (!trimmed) return { isCandidate: false, shouldFlush: false };
  if (!trimmed.startsWith('{') && !trimmed.startsWith('```json') && !trimmed.startsWith('[{')) {
    return { isCandidate: false, shouldFlush: true };
  }
  const sample = trimmed.slice(0, 140).toLowerCase();
  if (sample.length < 35) return { isCandidate: true, shouldFlush: false };
  const hasKey = sample.includes('"name"') || sample.includes('"function"') || sample.includes('"tool"');
  if (!hasKey) return { isCandidate: false, shouldFlush: true };
  if (allowedToolNames.size > 0) {
    let match = false;
    for (const toolName of allowedToolNames) {
      if (sample.includes(`"${toolName}"`) || sample.includes(`'${toolName}'`)) {
        match = true;
        break;
      }
    }
    if (!match && (sample.includes('",') || sample.includes('"}') || sample.includes('\n'))) {
      return { isCandidate: false, shouldFlush: true };
    }
  }
  return { isCandidate: true, shouldFlush: false };
}

export class InlineToolStreamFilter {
  private pendingBuffer = '';
  private mode: 'prose' | 'xml_tool' = 'prose';
  private xmlCloseTag = '';

  constructor(
    private readonly allowTools: boolean,
    private readonly allowedToolNames: Set<string>,
    private readonly onChunk: (text: string) => void
  ) {}

  public isInXmlToolBlock(): boolean {
    return this.mode === 'xml_tool';
  }

  public push(delta: string): void {
    if (!delta) return;
    if (!this.allowTools) {
      this.onChunk(delta);
      return;
    }
    this.pendingBuffer += delta;
    this.drain(false);
  }

  public flush(finalToolCount: number): void {
    if (!this.pendingBuffer) return;
    if (this.mode === 'xml_tool') {
      this.pendingBuffer = '';
      return;
    }
    if (this.allowTools && finalToolCount > 0) {
      const safe = stripRawJsonToolCalls(this.pendingBuffer, this.allowedToolNames);
      if (safe) this.onChunk(safe);
    } else {
      this.onChunk(this.pendingBuffer);
    }
    this.pendingBuffer = '';
  }

  private emitProseSegment(text: string): void {
    if (!text) return;
    if (detectRawJsonToolCalls(text, this.allowedToolNames).length > 0) {
      const safe = stripRawJsonToolCalls(text, this.allowedToolNames);
      if (safe) this.onChunk(safe);
      return;
    }
    this.onChunk(text);
  }

  private drain(endOfStream: boolean): void {
    while (this.pendingBuffer.length > 0) {
      if (this.mode === 'xml_tool') {
        const lower = this.pendingBuffer.toLowerCase();
        const closeIdx = lower.indexOf(this.xmlCloseTag);
        if (closeIdx !== -1) {
          this.pendingBuffer = this.pendingBuffer.slice(closeIdx + this.xmlCloseTag.length);
          this.mode = 'prose';
          this.xmlCloseTag = '';
          continue;
        }
        const lastBracket = this.pendingBuffer.lastIndexOf('<');
        if (lastBracket !== -1 && isClosingTagPrefix(this.pendingBuffer.slice(lastBracket), this.xmlCloseTag)) {
          this.pendingBuffer = this.pendingBuffer.slice(lastBracket);
        } else {
          this.pendingBuffer = '';
        }
        break;
      }

      const lower = this.pendingBuffer.toLowerCase();
      const toolCallPos = lower.indexOf('<tool_call>');
      const funcCallPos = lower.indexOf('<function=');
      const firstXmlPos =
        toolCallPos !== -1 && funcCallPos !== -1
          ? Math.min(toolCallPos, funcCallPos)
          : toolCallPos !== -1
            ? toolCallPos
            : funcCallPos;

      if (firstXmlPos !== -1) {
        const leading = this.pendingBuffer.slice(0, firstXmlPos);
        this.emitProseSegment(leading);
        if (toolCallPos === firstXmlPos) {
          this.xmlCloseTag = '</tool_call>';
          this.pendingBuffer = this.pendingBuffer.slice(firstXmlPos + '<tool_call>'.length);
        } else {
          this.xmlCloseTag = '</function>';
          this.pendingBuffer = this.pendingBuffer.slice(firstXmlPos + '<function='.length);
        }
        this.mode = 'xml_tool';
        continue;
      }

      const lastBracket = this.pendingBuffer.lastIndexOf('<');
      if (!endOfStream && lastBracket !== -1 && isToolTagPrefix(this.pendingBuffer.slice(lastBracket))) {
        this.emitProseSegment(this.pendingBuffer.slice(0, lastBracket));
        this.pendingBuffer = this.pendingBuffer.slice(lastBracket);
        break;
      }

      const rawCalls = detectRawJsonToolCalls(this.pendingBuffer, this.allowedToolNames);
      if (rawCalls.length > 0) {
        const trimmedStart = this.pendingBuffer.trimStart();
        const isFenced = trimmedStart.toLowerCase().startsWith('```');
        const spans = extractJsonSpans(this.pendingBuffer);
        const lastSpanEnd = spans.length > 0 ? spans[spans.length - 1].end : this.pendingBuffer.length;
        const trailing = this.pendingBuffer.slice(lastSpanEnd);
        const hasClosingFence = trailing.includes('```');
        if (!endOfStream && isFenced && !hasClosingFence && trailing.trim() === '') {
          // Wait for the closing markdown fence right after a fenced JSON tool call.
          break;
        }
        const safe = stripRawJsonToolCalls(this.pendingBuffer, this.allowedToolNames);
        if (safe) this.onChunk(safe);
        this.pendingBuffer = '';
        break;
      }

      const candidateIdx = findFirstJsonCandidateIndex(this.pendingBuffer);
      if (candidateIdx > 0) {
        this.onChunk(this.pendingBuffer.slice(0, candidateIdx));
        this.pendingBuffer = this.pendingBuffer.slice(candidateIdx);
        continue;
      }

      if (candidateIdx === -1) {
        const tailIdx = Math.max(
          this.pendingBuffer.lastIndexOf('`'),
          this.pendingBuffer.lastIndexOf('[')
        );
        if (!endOfStream && tailIdx !== -1 && hasPartialJsonFencePrefix(this.pendingBuffer.slice(tailIdx))) {
          if (tailIdx > 0) this.onChunk(this.pendingBuffer.slice(0, tailIdx));
          this.pendingBuffer = this.pendingBuffer.slice(tailIdx);
          break;
        }
        this.onChunk(this.pendingBuffer);
        this.pendingBuffer = '';
        break;
      }

      const candidate = isRawJsonToolCandidate(this.pendingBuffer, this.allowedToolNames);
      if (candidate.shouldFlush || !candidate.isCandidate || endOfStream) {
        this.onChunk(this.pendingBuffer);
        this.pendingBuffer = '';
        break;
      }

      const jsonPortion = this.pendingBuffer.trimStart().toLowerCase().startsWith('```json')
        ? this.pendingBuffer.slice(this.pendingBuffer.indexOf('{'))
        : this.pendingBuffer;
      if (jsonPortion && isTopLevelJsonComplete(jsonPortion)) {
        this.onChunk(this.pendingBuffer);
        this.pendingBuffer = '';
        break;
      }
      break;
    }
  }
}

export function stripInlineXmlToolBlocks(text: string): string {
  let clean = text;
  const tagPairs = [
    { open: '<tool_call>', close: '</tool_call>' },
    { open: '<function=', close: '</function>' }
  ];
  for (const tag of tagPairs) {
    let guard = 0;
    while (clean.length > 0 && guard < 100) {
      guard++;
      const lower = clean.toLowerCase();
      const openIdx = lower.indexOf(tag.open);
      if (openIdx === -1) break;
      const closeIdx = lower.indexOf(tag.close, openIdx + tag.open.length);
      if (closeIdx !== -1) {
        clean = clean.slice(0, openIdx) + clean.slice(closeIdx + tag.close.length);
      } else {
        clean = clean.slice(0, openIdx);
        break;
      }
    }
  }
  return clean;
}
