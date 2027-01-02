// One-at-a-time Hugging Face GGUF downloads into the primary models folder.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureModelsDirectory } from '../config/env';
import { readGgufMetadata } from '../db/ggufMetadata';
import { scanLocalFilesystemModels } from '../db/modelScanner';
import { huggingFaceResolveUrl, listHuggingFaceGgufFiles } from './huggingFaceCatalog';
import { huggingFaceFetch, type HuggingFaceFetch } from './huggingFaceHttp';
import {
  localDownloadFileName,
  localDownloadFolderName,
  normalizeGgufFilePath,
  normalizeRepoId,
  normalizeRevision
} from './huggingFaceIds';

export type DownloadJobState = 'queued' | 'downloading' | 'verifying' | 'completed' | 'failed' | 'cancelled';

export interface DownloadJob {
  id: string;
  repoId: string;
  filePath: string;
  fileName: string;
  revision: string;
  state: DownloadJobState;
  receivedBytes: number;
  totalBytes: number;
  error: string;
  destinationPath: string;
}

interface ActiveDownload {
  job: DownloadJob;
  abort: AbortController;
}

let nextJobNumber = 1;
let active: ActiveDownload | null = null;
let lastJob: DownloadJob | null = null;

function snapshot(job: DownloadJob): DownloadJob {
  return { ...job };
}

export function getDownloadStatus(): { active: DownloadJob | null; last: DownloadJob | null } {
  return {
    active: active ? snapshot(active.job) : null,
    last: lastJob ? snapshot(lastJob) : null
  };
}

export function cancelActiveDownload(jobId?: string): DownloadJob {
  if (!active) throw new Error('No Hugging Face download is running.');
  if (jobId && jobId !== active.job.id) throw new Error('That download job is not the active download.');
  active.abort.abort();
  active.job.state = 'cancelled';
  active.job.error = 'The download was cancelled.';
  return snapshot(active.job);
}

function existingFileNamed(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  const scan = scanLocalFilesystemModels();
  return [...scan.ggufFiles, ...scan.embeddingFiles].some((file) => file.fileName.toLowerCase() === lower);
}

async function writeResponseToFile(
  response: Response,
  destination: string,
  job: DownloadJob,
  expectedSha256: string,
  abort: AbortSignal
): Promise<void> {
  if (!response.body) throw new Error('Hugging Face returned an empty download.');
  const hash = createHash('sha256');
  const handle = fs.openSync(destination, 'w');
  const reader = response.body.getReader();
  try {
    while (true) {
      if (abort.aborted) throw new Error('The download was cancelled.');
      const chunk = await reader.read();
      if (chunk.done) break;
      const bytes = Buffer.from(chunk.value);
      fs.writeSync(handle, bytes);
      hash.update(bytes);
      job.receivedBytes += bytes.length;
    }
  } finally {
    fs.closeSync(handle);
    reader.releaseLock();
  }
  if (job.totalBytes > 0 && job.receivedBytes !== job.totalBytes) {
    throw new Error(`The downloaded file is ${job.receivedBytes} bytes, but Hugging Face listed ${job.totalBytes} bytes.`);
  }
  if (expectedSha256) {
    const digest = hash.digest('hex');
    if (digest !== expectedSha256) {
      throw new Error('The downloaded file did not match the Hugging Face checksum.');
    }
  }
}

export async function startHuggingFaceDownload(
  raw: { repoId?: unknown; filePath?: unknown; revision?: unknown },
  fetchImpl?: HuggingFaceFetch
): Promise<DownloadJob> {
  if (active) throw new Error('A Hugging Face download is already running. Wait for it to finish or cancel it.');
  const repoId = normalizeRepoId(raw.repoId);
  const filePath = normalizeGgufFilePath(raw.filePath);
  const revision = normalizeRevision(raw.revision);
  const files = await listHuggingFaceGgufFiles(repoId, revision, fetchImpl);
  const listed = files.find((file) => file.path === filePath);
  if (!listed) throw new Error(`"${filePath}" is not a GGUF file in ${repoId}.`);
  const fileName = localDownloadFileName(filePath);
  if (existingFileNamed(fileName)) {
    throw new Error(`"${fileName}" is already installed. Delete the local copy before downloading it again.`);
  }

  const modelsDir = ensureModelsDirectory();
  const folder = path.join(modelsDir, localDownloadFolderName(repoId));
  const partialDir = path.join(modelsDir, '.downloads');
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(partialDir, { recursive: true });
  const destinationPath = path.join(folder, fileName);
  const partialPath = path.join(partialDir, `${fileName}.partial`);
  if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath);

  const job: DownloadJob = {
    id: `hf-${nextJobNumber++}`,
    repoId,
    filePath,
    fileName,
    revision,
    state: 'downloading',
    receivedBytes: 0,
    totalBytes: listed.sizeBytes,
    error: '',
    destinationPath
  };
  const abort = new AbortController();
  active = { job, abort };

  void (async () => {
    try {
      const response = await huggingFaceFetch(huggingFaceResolveUrl(repoId, revision, filePath), {
        method: 'GET',
        signal: abort.signal
      }, fetchImpl);
      if (!response.ok) {
        throw new Error(`Hugging Face download failed with HTTP ${response.status}.`);
      }
      const contentLength = Number(response.headers.get('content-length') || '');
      if (Number.isFinite(contentLength) && contentLength > 0) job.totalBytes = contentLength;
      await writeResponseToFile(response, partialPath, job, listed.sha256, abort.signal);
      job.state = 'verifying';
      if (!readGgufMetadata(partialPath)) {
        throw new Error('The downloaded file is not a readable GGUF model.');
      }
      fs.renameSync(partialPath, destinationPath);
      job.state = 'completed';
      job.error = '';
    } catch (error) {
      job.state = abort.signal.aborted ? 'cancelled' : 'failed';
      job.error = error instanceof Error ? error.message : String(error);
      try { if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath); } catch { /* ignore cleanup */ }
    } finally {
      lastJob = snapshot(job);
      if (active?.job.id === job.id) active = null;
    }
  })();

  return snapshot(job);
}

export function resetHuggingFaceDownloadStateForTests(): void {
  active?.abort.abort();
  active = null;
  lastJob = null;
}
