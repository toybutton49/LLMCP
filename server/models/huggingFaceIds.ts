// Deterministic Hugging Face identifier checks. No regular expressions.
import { HUGGINGFACE_DEFAULTS } from '../../src/data/runtimeDefaults';

function isAsciiLetterOrDigit(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isSafeToken(value: string, extra: string): boolean {
  if (!value) return false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (isAsciiLetterOrDigit(value.charCodeAt(i))) continue;
    if (extra.includes(ch)) continue;
    return false;
  }
  return true;
}

export function normalizeSearchQuery(raw: unknown): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.length > HUGGINGFACE_DEFAULTS.maxSearchQueryChars) {
    throw new Error(`Search text must be ${HUGGINGFACE_DEFAULTS.maxSearchQueryChars} characters or fewer.`);
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 32 || code === 127) {
      throw new Error('Search text contains invalid characters.');
    }
  }
  return text;
}

export function normalizeRepoId(raw: unknown): string {
  const repoId = String(raw || '').trim();
  if (!repoId || repoId.length > HUGGINGFACE_DEFAULTS.maxRepoIdChars) {
    throw new Error('A Hugging Face repository id is required.');
  }
  if (repoId.includes('..') || repoId.includes('\\') || repoId.startsWith('/') || repoId.endsWith('/')) {
    throw new Error('The Hugging Face repository id is invalid.');
  }
  const slash = repoId.indexOf('/');
  if (slash <= 0 || slash !== repoId.lastIndexOf('/') || slash === repoId.length - 1) {
    throw new Error('Use a Hugging Face repository id such as owner/model-name.');
  }
  const owner = repoId.slice(0, slash);
  const name = repoId.slice(slash + 1);
  if (!isSafeToken(owner, '-_.') || !isSafeToken(name, '-_.')) {
    throw new Error('The Hugging Face repository id is invalid.');
  }
  return repoId;
}

export function normalizeRevision(raw: unknown): string {
  const revision = String(raw || HUGGINGFACE_DEFAULTS.recommendedMemoryRevision).trim()
    || HUGGINGFACE_DEFAULTS.recommendedMemoryRevision;
  if (revision.length > HUGGINGFACE_DEFAULTS.maxRevisionChars || !isSafeToken(revision, '-_.')) {
    throw new Error('The Hugging Face revision is invalid.');
  }
  return revision;
}

export function normalizeGgufFilePath(raw: unknown): string {
  const filePath = String(raw || '').trim().split('\\').join('/');
  if (!filePath || filePath.length > HUGGINGFACE_DEFAULTS.maxFilePathChars) {
    throw new Error('A GGUF file path is required.');
  }
  if (filePath.includes('..') || filePath.startsWith('/') || filePath.endsWith('/')) {
    throw new Error('The GGUF file path is invalid.');
  }
  if (!filePath.toLowerCase().endsWith('.gguf')) {
    throw new Error('Only .gguf model files can be downloaded.');
  }
  const segments = filePath.split('/');
  if (segments.length > 3) {
    throw new Error('The GGUF file path is nested too deeply for local discovery.');
  }
  for (const segment of segments) {
    if (!isSafeToken(segment, '-_.')) {
      throw new Error('The GGUF file path is invalid.');
    }
  }
  return filePath;
}

export function encodePathSegments(value: string): string {
  return value.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

export function localDownloadFolderName(repoId: string): string {
  return repoId.split('/').join('--');
}

export function localDownloadFileName(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  return slash >= 0 ? filePath.slice(slash + 1) : filePath;
}
