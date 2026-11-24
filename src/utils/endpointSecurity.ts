// Loopback endpoint validation and prototype-pollution guards shared by client and server.
import { hasControlCharacters } from './parsers/textScanners';

const BLOCKED_SYSTEM_PORTS = new Set([
  20, 21, 22, 23, 25, 53, 67, 68, 69, 110, 111, 123, 135, 137, 138, 139,
  143, 161, 389, 445, 465, 514, 587, 636, 993, 995, 1433, 1521, 2049,
  3306, 3389, 5432, 5900, 6379, 27017
]);

/**
 * Default loopback endpoint of the built-in llama.cpp runtime. Client and server defaults share this value.
 */
export const DEFAULT_LLAMA_CPP_BASE_URL = 'http://127.0.0.1:8080';

/**
 * Loopback & Inference Endpoint Security Guard targeting built-in llama.cpp (127.0.0.1:8080).
 */
export function sanitizeLoopbackEndpoint(
  rawUrl: string,
  fallbackUrl: string = DEFAULT_LLAMA_CPP_BASE_URL
): string {
  try {
    if (!rawUrl || typeof rawUrl !== 'string') return fallbackUrl;
    const trimmed = rawUrl.trim();
    if (
      hasControlCharacters(trimmed) ||
      trimmed.includes('\t') ||
      trimmed.includes('\\') ||
      trimmed.includes('@') ||
      trimmed.includes('..')
    ) {
      return fallbackUrl;
    }

    if (trimmed.includes('://') && !trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      return fallbackUrl;
    }

    const candidate =
      trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `http://${trimmed}`;

    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallbackUrl;
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return fallbackUrl;
    }

    const host = parsed.hostname.toLowerCase();
    const isLoopback =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]';
    if (!isLoopback) {
      return fallbackUrl;
    }

    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (
        !Number.isInteger(portNum) ||
        portNum < 80 ||
        portNum > 65535 ||
        BLOCKED_SYSTEM_PORTS.has(portNum)
      ) {
        return fallbackUrl;
      }
    }

    let cleanPath = parsed.pathname;
    while (cleanPath.endsWith('/')) {
      cleanPath = cleanPath.slice(0, -1);
    }
    if (cleanPath.includes('..')) {
      cleanPath = '';
    }

    const cleanHost = host === 'localhost' ? '127.0.0.1' : parsed.hostname;
    const cleanPort = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${cleanHost}${cleanPort}${cleanPath}`;
  } catch {
    return fallbackUrl;
  }
}

/**
 * Recursively strips prototype pollution keys (__proto__, constructor, prototype) from parsed objects.
 */
export function sanitizeJsonObject<T>(input: T): T {
  if (input === null || typeof input !== 'object') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeJsonObject(item)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    clean[key] = sanitizeJsonObject(value);
  }
  Object.defineProperty(clean, '__proto__', {
    value: undefined,
    writable: true,
    enumerable: false,
    configurable: true
  });
  return clean as T;
}
