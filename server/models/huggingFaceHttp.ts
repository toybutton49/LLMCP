// Hugging Face HTTP access with an allowlist and manual redirects.
import { HUGGINGFACE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { APP_ENV } from '../config/env';

export type HuggingFaceFetch = (url: string, init?: RequestInit) => Promise<Response>;

export function isAllowedHuggingFaceHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host || host.includes(':')) return false;
  if (host === 'huggingface.co' || host === 'hf.co') return true;
  return host.endsWith('.huggingface.co') || host.endsWith('.hf.co');
}

export function assertAllowedHuggingFaceUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Hugging Face returned an invalid download address.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Hugging Face requests must use HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Hugging Face addresses cannot include credentials.');
  }
  if (!isAllowedHuggingFaceHost(parsed.hostname)) {
    throw new Error(`Blocked Hugging Face redirect to "${parsed.hostname}".`);
  }
  return parsed;
}

function isHuggingFaceApiHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return host === 'huggingface.co' || host.endsWith('.huggingface.co');
}

export async function huggingFaceFetch(
  rawUrl: string,
  init: RequestInit = {},
  fetchImpl: HuggingFaceFetch = fetch
): Promise<Response> {
  let current = rawUrl;
  const token = APP_ENV.huggingFaceToken;
  for (let hop = 0; hop <= HUGGINGFACE_DEFAULTS.maxRedirects; hop++) {
    const parsed = assertAllowedHuggingFaceUrl(current);
    const headers = new Headers(init.headers);
    if (token && isHuggingFaceApiHost(parsed.hostname) && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (!isHuggingFaceApiHost(parsed.hostname)) {
      headers.delete('Authorization');
    }
    const response = await fetchImpl(parsed.toString(), {
      ...init,
      headers,
      redirect: 'manual'
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Hugging Face redirected without a destination.');
      current = new URL(location, parsed).toString();
      continue;
    }
    return response;
  }
  throw new Error('Hugging Face redirected too many times.');
}

export async function readHuggingFaceJson(response: Response, label: string): Promise<unknown> {
  if (response.status === 401 || response.status === 403) {
    throw new Error(`${label} requires a Hugging Face token. Set LLMCP_HF_TOKEN for gated models.`);
  }
  if (response.status === 404) {
    throw new Error(`${label} was not found on Hugging Face.`);
  }
  if (!response.ok) {
    throw new Error(`${label} failed with HTTP ${response.status}.`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} returned invalid JSON.`);
  }
}
