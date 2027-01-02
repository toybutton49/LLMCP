// Search Hugging Face for GGUF repositories and list downloadable files with sizes.
import { HUGGINGFACE_DEFAULTS } from '../../src/data/runtimeDefaults';
import {
  encodePathSegments,
  normalizeGgufFilePath,
  normalizeRepoId,
  normalizeRevision,
  normalizeSearchQuery
} from './huggingFaceIds';
import { huggingFaceFetch, readHuggingFaceJson, type HuggingFaceFetch } from './huggingFaceHttp';

export interface HuggingFaceSearchHit {
  repoId: string;
  downloads: number;
  likes: number;
  pipelineTag: string;
}

export interface HuggingFaceGgufFile {
  path: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export async function searchHuggingFaceGgufModels(
  rawQuery: unknown,
  fetchImpl?: HuggingFaceFetch
): Promise<HuggingFaceSearchHit[]> {
  const query = normalizeSearchQuery(rawQuery);
  if (!query) throw new Error('Enter a model name or publisher to search Hugging Face.');
  const url = new URL('/api/models', HUGGINGFACE_DEFAULTS.apiOrigin);
  url.searchParams.set('search', query);
  url.searchParams.set('filter', 'gguf');
  url.searchParams.set('sort', 'downloads');
  url.searchParams.set('direction', '-1');
  url.searchParams.set('limit', String(HUGGINGFACE_DEFAULTS.searchLimit));
  const response = await huggingFaceFetch(url.toString(), {
    method: 'GET',
    signal: AbortSignal.timeout(HUGGINGFACE_DEFAULTS.catalogTimeoutMs)
  }, fetchImpl);
  const payload = await readHuggingFaceJson(response, 'Hugging Face search');
  if (!Array.isArray(payload)) throw new Error('Hugging Face search returned an unexpected payload.');
  const hits: HuggingFaceSearchHit[] = [];
  for (const entry of payload) {
    const record = asRecord(entry);
    const repoId = typeof record?.id === 'string' ? record.id : typeof record?.modelId === 'string' ? record.modelId : '';
    try {
      hits.push({
        repoId: normalizeRepoId(repoId),
        downloads: asFiniteNumber(record?.downloads),
        likes: asFiniteNumber(record?.likes),
        pipelineTag: typeof record?.pipeline_tag === 'string' ? record.pipeline_tag : ''
      });
    } catch {
      // Skip malformed repository ids from the public catalog.
    }
  }
  return hits;
}

export async function listHuggingFaceGgufFiles(
  rawRepoId: unknown,
  rawRevision: unknown = HUGGINGFACE_DEFAULTS.recommendedMemoryRevision,
  fetchImpl?: HuggingFaceFetch
): Promise<HuggingFaceGgufFile[]> {
  const repoId = normalizeRepoId(rawRepoId);
  const revision = normalizeRevision(rawRevision);
  const url = `${HUGGINGFACE_DEFAULTS.apiOrigin}/api/models/${encodePathSegments(repoId)}/tree/${encodeURIComponent(revision)}?recursive=true`;
  const response = await huggingFaceFetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(HUGGINGFACE_DEFAULTS.catalogTimeoutMs)
  }, fetchImpl);
  const payload = await readHuggingFaceJson(response, 'Hugging Face file list');
  if (!Array.isArray(payload)) throw new Error('Hugging Face file list returned an unexpected payload.');
  const files: HuggingFaceGgufFile[] = [];
  for (const entry of payload) {
    const record = asRecord(entry);
    if (!record || record.type !== 'file' || typeof record.path !== 'string') continue;
    let filePath = '';
    try {
      filePath = normalizeGgufFilePath(record.path);
    } catch {
      continue;
    }
    const lfs = asRecord(record.lfs);
    const sizeBytes = asFiniteNumber(lfs?.size) || asFiniteNumber(record.size);
    const sha256 = typeof lfs?.oid === 'string' ? lfs.oid.toLowerCase() : '';
    files.push({
      path: filePath,
      fileName: filePath.includes('/') ? filePath.slice(filePath.lastIndexOf('/') + 1) : filePath,
      sizeBytes,
      sha256: sha256.length === 64 ? sha256 : ''
    });
  }
  files.sort((left, right) => left.sizeBytes - right.sizeBytes || left.path.localeCompare(right.path));
  return files;
}

export function huggingFaceResolveUrl(repoId: string, revision: string, filePath: string): string {
  return `${HUGGINGFACE_DEFAULTS.apiOrigin}/${encodePathSegments(repoId)}/resolve/${encodeURIComponent(revision)}/${encodePathSegments(filePath)}`;
}
