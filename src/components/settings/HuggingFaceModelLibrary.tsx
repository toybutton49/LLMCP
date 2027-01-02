import { useCallback, useEffect, useState } from 'react';
import { Download, Search, Trash2 } from 'lucide-react';
import { HUGGINGFACE_DEFAULTS } from '../../data/runtimeDefaults';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';

interface LibraryFile {
  fileName: string;
  modelId: string;
  role: 'chat' | 'embedding' | 'projector' | 'other';
  sizeBytes: number;
  quantization: string;
  managed: boolean;
}

interface SearchHit {
  repoId: string;
  downloads: number;
  likes: number;
  pipelineTag: string;
}

interface RemoteFile {
  path: string;
  fileName: string;
  sizeBytes: number;
}

interface DownloadJob {
  id: string;
  repoId: string;
  fileName: string;
  state: string;
  receivedBytes: number;
  totalBytes: number;
  error: string;
}

interface HuggingFaceModelLibraryProps {
  onLibraryChanged?: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return 'Unknown size';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('The model library returned an invalid response.');
  }
  return payload as Record<string, unknown>;
}

export function HuggingFaceModelLibrary({ onLibraryChanged }: HuggingFaceModelLibraryProps) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selectedRepo, setSelectedRepo] = useState('');
  const [remoteFiles, setRemoteFiles] = useState<RemoteFile[]>([]);
  const [libraryFiles, setLibraryFiles] = useState<LibraryFile[]>([]);
  const [nomicInstalled, setNomicInstalled] = useState(true);
  const [job, setJob] = useState<DownloadJob | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LibraryFile | null>(null);

  const refreshLibrary = useCallback(async () => {
    const response = await fetch('/api/models/library', { cache: 'no-store' });
    const payload = await readJson(response);
    if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Could not read the local model library.');
    setLibraryFiles(Array.isArray(payload.files) ? payload.files as LibraryFile[] : []);
    setNomicInstalled(payload.nomicInstalled === true);
    const download = payload.download && typeof payload.download === 'object'
      ? payload.download as { active?: DownloadJob | null; last?: DownloadJob | null }
      : {};
    setJob(download.active || download.last || null);
  }, []);

  useEffect(() => {
    void refreshLibrary().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : 'Could not read the local model library.');
    });
  }, [refreshLibrary]);

  useEffect(() => {
    if (!job || (job.state !== 'downloading' && job.state !== 'verifying' && job.state !== 'queued')) return;
    const timer = window.setInterval(() => {
      void fetch('/api/models/downloads', { cache: 'no-store' })
        .then(readJson)
        .then(async (payload) => {
          const next = (payload.active || payload.last || null) as DownloadJob | null;
          setJob(next);
          if (next && (next.state === 'completed' || next.state === 'failed' || next.state === 'cancelled')) {
            if (next.state === 'completed') {
              await fetch('/api/models/library/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
              await refreshLibrary();
              onLibraryChanged?.();
            }
          }
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : 'Download progress is unavailable.');
        });
    }, 500);
    return () => window.clearInterval(timer);
  }, [job, onLibraryChanged, refreshLibrary]);

  const startDownload = async (repoId: string, filePath: string) => {
    setBusy('download');
    setError(null);
    try {
      const response = await fetch('/api/models/huggingface/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId, filePath, revision: 'main' })
      });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Download could not start.');
      setJob(payload.job as DownloadJob);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Download could not start.');
    } finally {
      setBusy('');
    }
  };

  const search = async () => {
    setBusy('search');
    setError(null);
    try {
      const response = await fetch('/api/models/huggingface/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query })
      });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Search failed.');
      setHits(Array.isArray(payload.hits) ? payload.hits as SearchHit[] : []);
      setSelectedRepo('');
      setRemoteFiles([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Search failed.');
    } finally {
      setBusy('');
    }
  };

  const openRepo = async (repoId: string) => {
    setBusy('files');
    setError(null);
    setSelectedRepo(repoId);
    try {
      const response = await fetch('/api/models/huggingface/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId, revision: 'main' })
      });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Could not list GGUF files.');
      setRemoteFiles(Array.isArray(payload.files) ? payload.files as RemoteFile[] : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not list GGUF files.');
    } finally {
      setBusy('');
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setBusy('delete');
    setError(null);
    try {
      const response = await fetch('/api/models/library/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: pendingDelete.fileName })
      });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Delete failed.');
      setPendingDelete(null);
      await refreshLibrary();
      onLibraryChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Delete failed.');
    } finally {
      setBusy('');
    }
  };

  const downloading = job && (job.state === 'downloading' || job.state === 'verifying' || job.state === 'queued');
  const progress = job && job.totalBytes > 0 ? Math.min(100, Math.round((job.receivedBytes / job.totalBytes) * 100)) : 0;

  return (
    <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-xl p-5 space-y-4">
      <div>
        <h4 className="text-sm font-medium text-zinc-100 flex items-center gap-2">
          <Download className="w-4 h-4 text-accent" />
          Hugging Face model library
        </h4>
        <p className="text-xs text-zinc-400 mt-0.5">
          Search Hugging Face, download a GGUF into the LLMCP models folder, and delete files stored there. For vision, download both the chat model and its matching mmproj file into that folder.
        </p>
      </div>

      {!nomicInstalled && (
        <div className="rounded-lg border border-accent bg-accent-subtle px-3 py-2 text-xs text-zinc-200 space-y-2">
          <div>The Nomic memory model is required. Install the recommended file, about 139 MB.</div>
          <button
            type="button"
            data-testid="install-nomic-model"
            disabled={Boolean(downloading) || busy === 'download'}
            onClick={() => void startDownload(
              HUGGINGFACE_DEFAULTS.recommendedMemoryRepoId,
              HUGGINGFACE_DEFAULTS.recommendedMemoryFileName
            )}
            className="px-3 py-1.5 bg-accent text-zinc-950 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            Install Nomic memory model
          </button>
        </div>
      )}

      {error && <div role="alert" className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">{error}</div>}

      {job && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-300 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span>{job.fileName} · {job.state}</span>
            {downloading && (
              <button
                type="button"
                onClick={() => void fetch('/api/models/downloads/cancel', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ jobId: job.id })
                })}
                className="text-accent cursor-pointer"
              >
                Cancel
              </button>
            )}
          </div>
          <div>{formatBytes(job.receivedBytes)}{job.totalBytes > 0 ? ` / ${formatBytes(job.totalBytes)} (${progress}%)` : ''}</div>
          {job.error && <div className="text-rose-300">{job.error}</div>}
        </div>
      )}

      <form
        className="flex flex-col sm:flex-row gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search Hugging Face GGUF models"
          aria-label="Search Hugging Face GGUF models"
          className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100 focus-accent"
        />
        <button
          type="submit"
          disabled={busy === 'search'}
          className="px-3.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5"
        >
          <Search className="w-3.5 h-3.5" />
          {busy === 'search' ? 'Searching...' : 'Search'}
        </button>
      </form>

      {hits.length > 0 && (
        <ul className="space-y-1.5">
          {hits.map((hit) => (
            <li key={hit.repoId}>
              <button
                type="button"
                onClick={() => void openRepo(hit.repoId)}
                className={`w-full text-left px-3 py-2 rounded-lg border text-xs cursor-pointer ${
                  selectedRepo === hit.repoId ? 'border-accent bg-accent-subtle text-zinc-100' : 'border-zinc-800 bg-zinc-950 text-zinc-300'
                }`}
              >
                <span className="font-mono">{hit.repoId}</span>
                <span className="text-zinc-500"> · {hit.downloads.toLocaleString()} downloads</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {selectedRepo && (
        <div className="space-y-2">
          <div className="text-xs text-zinc-400">GGUF files in {selectedRepo}. Choose a size that fits this computer.</div>
          {busy === 'files' && <div className="text-xs text-zinc-500">Loading files...</div>}
          <ul className="space-y-1.5">
            {remoteFiles.map((file) => (
              <li key={file.path} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-mono text-zinc-200 truncate">{file.path}</div>
                  <div className="text-[0.75rem] text-zinc-500">{formatBytes(file.sizeBytes)}</div>
                </div>
                <button
                  type="button"
                  disabled={Boolean(downloading)}
                  onClick={() => void startDownload(selectedRepo, file.path)}
                  className="px-2.5 py-1 bg-accent text-zinc-950 rounded-md text-xs font-semibold cursor-pointer disabled:opacity-40"
                >
                  Download
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-2">
        <div className="text-xs font-medium text-zinc-300">Installed GGUF files</div>
        {libraryFiles.length === 0 ? (
          <div className="text-xs text-zinc-500">No local GGUF files were found yet.</div>
        ) : (
          <ul className="space-y-1.5">
            {libraryFiles.map((file) => (
              <li key={`${file.role}-${file.fileName}`} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-mono text-zinc-200 truncate">{file.fileName}</div>
                  <div className="text-[0.75rem] text-zinc-500">
                    {file.role} · {file.quantization} · {formatBytes(file.sizeBytes)} · {file.managed ? 'managed by LLMCP' : 'external library'}
                  </div>
                </div>
                {file.managed && (
                  <button
                    type="button"
                    onClick={() => setPendingDelete(file)}
                    className="p-1.5 text-zinc-400 hover:text-rose-300 cursor-pointer"
                    title={`Delete ${file.fileName}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDeleteModal
        isOpen={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
        title="Delete local model file?"
        description="This removes the GGUF from the LLMCP models folder. Chat history is kept."
        itemName={pendingDelete?.fileName}
        testId="delete-managed-model-modal"
      />
    </div>
  );
}
