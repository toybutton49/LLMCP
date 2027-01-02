import { useState } from 'react';
import { FolderPlus, Trash2 } from 'lucide-react';
import { GGUF_SCAN_COPY, GGUF_SCAN_DEFAULTS } from '../../data/runtimeDefaults';
import { saveWorkspaceSettings } from '../../utils/workspaceRevision';

interface ExtraGgufFoldersSettingsProps {
  extraGgufScanRoots: string[];
  onFoldersChanged: (roots: string[]) => void;
}

export function ExtraGgufFoldersSettings({
  extraGgufScanRoots,
  onFoldersChanged
}: ExtraGgufFoldersSettingsProps) {
  const [draftPath, setDraftPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const persistRoots = async (roots: string[]) => {
    setSaving(true);
    setError(null);
    try {
      const result = await saveWorkspaceSettings<{ settings?: { extraGgufScanRoots?: string[] } }>({
        extraGgufScanRoots: roots
      });
      const saved = Array.isArray(result.settings?.extraGgufScanRoots)
        ? result.settings.extraGgufScanRoots
        : roots;
      onFoldersChanged(saved);
      setDraftPath('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Extra GGUF folders could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-xl p-5 space-y-3">
      <div>
        <h4 className="text-sm font-medium text-zinc-100 flex items-center gap-2">
          <FolderPlus className="w-4 h-4 text-accent" />
          Additional local GGUF folders
        </h4>
        <p className="text-xs text-zinc-400 mt-0.5">
          Scan already looks in {GGUF_SCAN_COPY.locationsLabel}. Add another local folder when a model library is not in that set. Folders are saved in the workspace database. This screen does not upload model files and does not download them.
        </p>
      </div>
      {extraGgufScanRoots.length > 0 && (
        <ul className="space-y-2">
          {extraGgufScanRoots.map((root) => (
            <li key={root} className="flex items-center justify-between gap-3 bg-zinc-950 border border-zinc-800/80 rounded-lg px-3 py-2">
              <code className="text-xs font-mono text-zinc-200 break-all">{root}</code>
              <button
                type="button"
                disabled={saving}
                onClick={() => void persistRoots(extraGgufScanRoots.filter((item) => item !== root))}
                className="text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer disabled:opacity-40"
                aria-label={`Remove extra GGUF folder ${root}`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={draftPath}
          onChange={(event) => setDraftPath(event.target.value)}
          placeholder="Local folder path"
          aria-label="Additional local GGUF folder path"
          className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100 focus-accent"
        />
        <button
          type="button"
          disabled={saving || !draftPath.trim() || extraGgufScanRoots.length >= GGUF_SCAN_DEFAULTS.maxExtraRoots}
          onClick={() => void persistRoots([...extraGgufScanRoots, draftPath.trim()])}
          className="px-3.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40"
        >
          {saving ? 'Saving...' : 'Add folder'}
        </button>
      </div>
      {error && (
        <div role="alert" className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {error}
        </div>
      )}
    </div>
  );
}
