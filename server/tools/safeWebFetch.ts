// SSRF-Guarded External HTTP Fetch with DNS-Rebinding Guard, Manual Redirect Validation & Byte-Capped Stream Reader (Zero Regex)
import dns from 'node:dns/promises';
import net from 'node:net';
import { validateSafeWebUrl } from '../../src/utils/webTools';
import { isPublicIpAddress, stripIpBracketsAndZone } from '../../src/utils/parsers/ipAndUrlGuards';

export interface SafeFetchResult {
  response: Response;
  finalUrl: string;
}

export type DnsLookupAllFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export interface SafeFetchDeps {
  fetchFn?: typeof fetch;
  lookupFn?: DnsLookupAllFn;
}

export const DEFAULT_MAX_REMOTE_RESPONSE_BYTES = 2_000_000;

const defaultLookupAll: DnsLookupAllFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return Array.isArray(results) ? results : [results];
};

export async function assertPublicDnsResolution(
  rawHostname: string,
  lookupFn: DnsLookupAllFn = defaultLookupAll
): Promise<void> {
  const cleanHost = stripIpBracketsAndZone(rawHostname).toLowerCase();
  if (!cleanHost) {
    throw new Error('Blocked empty hostname in SSRF DNS guard.');
  }
  if (net.isIP(cleanHost) !== 0) {
    if (!isPublicIpAddress(cleanHost)) {
      throw new Error(`Blocked non-public IP address "${cleanHost}" in SSRF guard.`);
    }
    return;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(cleanHost);
  } catch (error) {
    throw new Error(
      `DNS lookup failed for "${cleanHost}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`DNS lookup returned no addresses for "${cleanHost}".`);
  }

  for (const record of records) {
    const addr = String(record?.address || '').trim();
    if (!addr || !isPublicIpAddress(addr)) {
      throw new Error(
        `DNS resolution SSRF block: "${cleanHost}" resolved to non-public address "${addr || 'unknown'}".`
      );
    }
  }
}

export async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number = DEFAULT_MAX_REMOTE_RESPONSE_BYTES
): Promise<string> {
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Remote response exceeds ${Math.round(maxBytes / 1_000_000)}MB safety ceiling.`);
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`Remote response exceeds ${Math.round(maxBytes / 1_000_000)}MB safety ceiling.`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const chunks: string[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`Remote response exceeds ${Math.round(maxBytes / 1_000_000)}MB safety ceiling.`);
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

/**
 * Executes a fetch with `redirect: 'manual'`, strictly validating the initial URL,
 * its resolved DNS A/AAAA addresses, and any subsequent 301/302/303/307/308 redirect Location
 * headers (including DNS re-resolution on every hop) before dispatching network requests.
 */
export async function safeFetchWithManualRedirects(
  targetUrl: string,
  init: RequestInit = {},
  maxRedirects: number = 5,
  deps: SafeFetchDeps = {}
): Promise<SafeFetchResult> {
  const fetchImpl = deps.fetchFn ?? fetch;
  const lookupImpl = deps.lookupFn ?? defaultLookupAll;

  let currentUrl = targetUrl;
  let currentInit: RequestInit = { ...init };

  const initialCheck = validateSafeWebUrl(currentUrl);
  if (!initialCheck.valid) {
    throw new Error(initialCheck.reason || 'Blocked unsafe initial URL in SSRF guard.');
  }
  currentUrl = initialCheck.normalizedUrl;
  await assertPublicDnsResolution(new URL(currentUrl).hostname, lookupImpl);

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
    const resp = await fetchImpl(currentUrl, {
      ...currentInit,
      redirect: 'manual'
    });

    const isRedirect =
      resp.status === 301 ||
      resp.status === 302 ||
      resp.status === 303 ||
      resp.status === 307 ||
      resp.status === 308;

    if (isRedirect) {
      await resp.body?.cancel().catch(() => undefined);
      if (redirectCount >= maxRedirects) {
        throw new Error(`Exceeded maximum redirect limit of ${maxRedirects}.`);
      }
      const rawLocation = resp.headers.get('location');
      if (!rawLocation) {
        throw new Error(`HTTP ${resp.status} redirect received without Location header.`);
      }

      let nextUrlObj: URL;
      try {
        nextUrlObj = new URL(rawLocation, currentUrl);
      } catch {
        throw new Error(`Invalid redirect Location header: "${rawLocation}".`);
      }

      if (nextUrlObj.protocol !== 'http:' && nextUrlObj.protocol !== 'https:') {
        throw new Error(`Blocked redirect to non-HTTP/HTTPS protocol: "${nextUrlObj.protocol}".`);
      }

      const nextUrlStr = nextUrlObj.toString();
      const redirectCheck = validateSafeWebUrl(nextUrlStr);
      if (!redirectCheck.valid) {
        throw new Error(
          `Redirect target blocked by SSRF guard: ${redirectCheck.reason || 'Blocked unsafe redirect URL'}`
        );
      }
      await assertPublicDnsResolution(new URL(redirectCheck.normalizedUrl).hostname, lookupImpl);

      // RFC 7231 / Fetch standard: 303 or 301/302 for POST converts to GET without body
      const methodUpper = String(currentInit.method || 'GET').toUpperCase();
      if (
        resp.status === 303 ||
        ((resp.status === 301 || resp.status === 302) && methodUpper === 'POST')
      ) {
        currentInit = {
          ...currentInit,
          method: 'GET',
          body: undefined
        };
      }

      // Prevent sensitive header leakage across origins
      const currentOrigin = new URL(currentUrl).origin;
      if (nextUrlObj.origin !== currentOrigin && currentInit.headers) {
        const cleanedHeaders: Record<string, string> = {};
        if (currentInit.headers instanceof Headers) {
          currentInit.headers.forEach((val, key) => {
            const lk = key.toLowerCase();
            if (lk !== 'authorization' && lk !== 'cookie' && lk !== 'proxy-authorization') {
              cleanedHeaders[key] = val;
            }
          });
        } else if (Array.isArray(currentInit.headers)) {
          for (const [key, val] of currentInit.headers) {
            const lk = key.toLowerCase();
            if (lk !== 'authorization' && lk !== 'cookie' && lk !== 'proxy-authorization') {
              cleanedHeaders[key] = val;
            }
          }
        } else if (typeof currentInit.headers === 'object') {
          for (const [key, val] of Object.entries(currentInit.headers)) {
            const lk = key.toLowerCase();
            if (lk !== 'authorization' && lk !== 'cookie' && lk !== 'proxy-authorization') {
              cleanedHeaders[key] = String(val);
            }
          }
        }
        currentInit.headers = cleanedHeaders;
      }

      currentUrl = redirectCheck.normalizedUrl;
      continue;
    }

    return { response: resp, finalUrl: currentUrl };
  }

  throw new Error(`Exceeded maximum redirect limit of ${maxRedirects}.`);
}
