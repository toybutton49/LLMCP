// Minimal stdio MCP client for the local DDGS metasearch server (`ddgs mcp`)

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from '../config/env';
import { serverLogger } from '../config/logger';
import { WEB_SEARCH_DEFAULTS } from '../../src/data/runtimeDefaults';

export interface DdgsTextResult {
  title: string;
  href: string;
  body: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const PROTOCOL_VERSION = '2025-06-18';

class DdgsToolError extends Error {}

// LLMCP_DDGS_COMMAND may be a JSON array (["node","fake.mjs"]) or a single executable path.
export function resolveDdgsCommand(): { command: string; args: string[] } {
  const custom = process.env.LLMCP_DDGS_COMMAND?.trim();
  if (custom) {
    if (custom.startsWith('[')) {
      const parsed = JSON.parse(custom);
      if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((part) => typeof part === 'string')) {
        throw new Error('LLMCP_DDGS_COMMAND must be a non-empty JSON array of strings.');
      }
      return { command: parsed[0], args: parsed.slice(1) };
    }
    return { command: custom, args: ['mcp'] };
  }
  const venvExe = process.platform === 'win32'
    ? path.join(WORKSPACE_ROOT, '.venv-ddgs', 'Scripts', 'ddgs.exe')
    : path.join(WORKSPACE_ROOT, '.venv-ddgs', 'bin', 'ddgs');
  return { command: fs.existsSync(venvExe) ? venvExe : 'ddgs', args: ['mcp'] };
}

class DdgsMcpClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private stdoutBuffer = '';
  private stderrTail = '';

  private failAll(error: Error) {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(error);
    }
    this.pending.clear();
  }

  private start(): Promise<void> {
    const { command, args } = resolveDdgsCommand();
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    // The idle search server must not keep the host process alive; in-flight request timers still do.
    child.unref();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      (stream as unknown as { unref?: () => void }).unref?.();
    }
    this.stdoutBuffer = '';
    this.stderrTail = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onStdout(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
    });
    const onGone = (reason: string) => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = null;
      const detail = this.stderrTail.trim() ? ` ${this.stderrTail.trim().slice(-400)}` : '';
      this.failAll(new Error(`DDGS MCP server ${reason}.${detail}`));
    };
    child.on('error', (err) => onGone(`could not start (${command}: ${err.message}); install it with "python -m venv .venv-ddgs" and ".venv-ddgs/Scripts/pip install ddgs[mcp]"`));
    child.on('exit', (code, signal) => onGone(`exited (${signal ?? code})`));
    child.stdin.on('error', () => { /* surfaced through the exit/error handlers */ });

    return this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'llmcp', version: '1.0.0' }
    }, WEB_SEARCH_DEFAULTS.ddgsStartupTimeoutMs).then(() => {
      this.notify('notifications/initialized');
      serverLogger.info('tool', 'DDGS MCP server started.', { command });
    });
  }

  private onStdout(chunk: string) {
    this.stdoutBuffer += chunk;
    let newline: number;
    while ((newline = this.stdoutBuffer.indexOf('\n')) !== -1) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof message.id !== 'number') continue;
      const req = this.pending.get(message.id);
      if (!req) continue;
      this.pending.delete(message.id);
      clearTimeout(req.timer);
      if (message.error) req.reject(new Error(`DDGS MCP error: ${message.error.message || 'unknown error'}`));
      else req.resolve(message.result);
    }
  }

  private write(message: object) {
    if (!this.child) throw new Error('DDGS MCP server is not running.');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private notify(method: string) {
    this.write({ jsonrpc: '2.0', method });
  }

  private request(method: string, params: object, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DDGS MCP ${method} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private ensureReady(): Promise<void> {
    if (!this.ready) {
      this.ready = this.start().catch((error) => {
        this.stop();
        throw error;
      });
    }
    return this.ready;
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    await this.ensureReady();
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs) as {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string }>;
      structuredContent?: { result?: unknown };
    };
    if (result?.isError) {
      const text = result.content?.map((part) => part.text || '').join(' ').trim();
      throw new DdgsToolError(`DDGS ${name} failed: ${text || 'unknown error'}`);
    }
    return result?.structuredContent?.result;
  }

  stop() {
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.failAll(new Error('DDGS MCP server stopped.'));
    if (child && child.exitCode === null) child.kill();
  }
}

const client = new DdgsMcpClient();
process.once('exit', () => client.stop());

export function stopDdgsMcpServer() {
  client.stop();
}

export async function searchTextWithDdgs(query: string, maxResults: number): Promise<DdgsTextResult[]> {
  let raw: unknown;
  const backends = WEB_SEARCH_DEFAULTS.ddgsBackendAttempts;
  for (let attempt = 0; ; attempt++) {
    const backend = backends[attempt];
    try {
      raw = await client.callTool('search_text', { query, max_results: maxResults, backend }, WEB_SEARCH_DEFAULTS.ddgsSearchTimeoutMs);
      break;
    } catch (error) {
      if (!(error instanceof DdgsToolError) || attempt + 1 >= backends.length) throw error;
      serverLogger.warn('tool', 'DDGS search attempt failed; retrying.', {
        query,
        backend,
        next: backends[attempt + 1],
        error: error.message
      });
    }
  }
  if (!Array.isArray(raw)) throw new Error('DDGS search_text returned an unexpected payload.');
  return raw
    .map((item) => ({
      title: String(item?.title ?? '').trim(),
      href: String(item?.href ?? '').trim(),
      body: String(item?.body ?? '').trim()
    }))
    .filter((item) => {
      const href = item.href.toLowerCase();
      return item.title && (href.startsWith('https://') || href.startsWith('http://'));
    });
}
