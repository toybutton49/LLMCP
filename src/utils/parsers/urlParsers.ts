// Deterministic URL and IPv4/IPv6 address scanners and SSRF/loopback guards
import { sanitizeLoopbackEndpoint } from '../endpointSecurity';
import { isWhitespaceChar, hasControlCharacters } from './textScanners';
import {
  isBlockedWebHostname,
  isPublicIpAddress,
  parseIpv4Octets
} from './ipAndUrlGuards';

export { isPublicIpAddress, parseIpv4Octets };

export function validateLoopbackUrl(
  rawUrl: string,
  fallback = 'http://127.0.0.1:1234'
): { valid: boolean; sanitizedUrl: string; error?: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, sanitizedUrl: fallback, error: 'Endpoint URL cannot be empty.' };
  }
  if (hasControlCharacters(trimmed) || trimmed.includes('\\') || trimmed.includes('@') || trimmed.includes('..')) {
    return { valid: false, sanitizedUrl: fallback, error: 'Endpoint contains invalid control or path characters.' };
  }

  let candidate = trimmed;
  if (!candidate.startsWith('http://') && !candidate.startsWith('https://')) {
    if (candidate.includes('://')) {
      return { valid: false, sanitizedUrl: fallback, error: 'Only http:// or https:// protocols are permitted.' };
    }
    candidate = `http://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, sanitizedUrl: fallback, error: 'Only HTTP/HTTPS protocols are allowed.' };
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return { valid: false, sanitizedUrl: fallback, error: 'Credentials, query strings, and fragments are not permitted in endpoints.' };
    }
    const host = parsed.hostname.toLowerCase();
    const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
    if (!allowedHosts.has(host)) {
      return {
        valid: false,
        sanitizedUrl: fallback,
        error: `Blocked non-local host "${host}". Strict local-only policy requires localhost or 127.0.0.1.`
      };
    }
    const canonical = sanitizeLoopbackEndpoint(candidate, '');
    if (!canonical) {
      return {
        valid: false,
        sanitizedUrl: fallback,
        error: 'Endpoint uses a disallowed port or malformed loopback path.'
      };
    }
    return { valid: true, sanitizedUrl: canonical };
  } catch {
    return { valid: false, sanitizedUrl: fallback, error: 'Malformed URL syntax.' };
  }
}

export function validatePublicWebUrl(rawUrl: string): { valid: boolean; normalizedUrl: string; error?: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', error: 'URL cannot be empty.' };
  }
  if (hasControlCharacters(trimmed)) {
    return { valid: false, normalizedUrl: '', error: 'URL contains invalid control characters.' };
  }

  let candidate = trimmed;
  if (!candidate.startsWith('http://') && !candidate.startsWith('https://')) {
    if (candidate.includes('://')) {
      return { valid: false, normalizedUrl: '', error: 'Only http:// and https:// URLs are supported.' };
    }
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, normalizedUrl: '', error: 'Only HTTP and HTTPS protocols are permitted.' };
    }
    if (parsed.username || parsed.password) {
      return { valid: false, normalizedUrl: '', error: 'URLs with embedded credentials are blocked.' };
    }

    const host = parsed.hostname.toLowerCase();
    if (isBlockedWebHostname(host)) {
      return {
        valid: false,
        normalizedUrl: '',
        error: `Blocked private, loopback, or reserved host "${host}" to prevent SSRF.`
      };
    }

    return { valid: true, normalizedUrl: parsed.toString() };
  } catch {
    return { valid: false, normalizedUrl: '', error: 'Malformed URL syntax.' };
  }
}

export function extractHttpUrlsFromText(text: string): string[] {
  if (!text) return [];
  const results: string[] = [];
  const seen = new Set<string>();
  const prefixes = ['https://', 'http://'];

  for (const prefix of prefixes) {
    let idx = 0;
    while (idx < text.length) {
      const found = text.indexOf(prefix, idx);
      if (found === -1) break;
      let end = found + prefix.length;
      while (end < text.length) {
        const ch = text[end];
        if (
          isWhitespaceChar(ch) ||
          ch === '"' ||
          ch === "'" ||
          ch === '<' ||
          ch === '>' ||
          ch === ')' ||
          ch === ']' ||
          ch === '}'
        ) {
          break;
        }
        end++;
      }
      let candidate = text.slice(found, end);
      while (
        candidate.length > prefix.length &&
        (candidate.endsWith('.') ||
          candidate.endsWith(',') ||
          candidate.endsWith(';') ||
          candidate.endsWith(':') ||
          candidate.endsWith('!') ||
          candidate.endsWith('?'))
      ) {
        candidate = candidate.slice(0, -1);
      }
      if (candidate.length > prefix.length && !seen.has(candidate)) {
        seen.add(candidate);
        results.push(candidate);
      }
      idx = end;
    }
  }
  return results;
}
