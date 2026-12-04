export interface ChatStreamResponse {
  readonly writableEnded: boolean;
  statusCode?: number;
  setHeader(name: string, value: string): unknown;
  flushHeaders?(): void;
  write(chunk: string): unknown;
  end(chunk?: string): unknown;
  on(event: 'close', listener: () => void): unknown;
}

export interface ChatToolInvocation {
  pluginId: string;
  pluginName: string;
  inputSummary: string;
  query?: string;
  outputSummary: string;
  durationMs: number;
}
