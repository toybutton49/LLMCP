import React, { useState } from 'react';
import { Download, HardDrive, Save, Upload } from 'lucide-react';

interface DatabaseAndSnapshotsSettingsProps {
  storagePath: string;
  databaseFilePath: string;
  onSaveDatabasePath: (databaseFilePath: string) => Promise<void>;
  onExportWorkspaceJson: () => void;
  onImportWorkspaceJson: (jsonText: string) => void;
}

export const DatabaseAndSnapshotsSettings: React.FC<DatabaseAndSnapshotsSettingsProps> = ({
  storagePath,
  databaseFilePath,
  onSaveDatabasePath,
  onExportWorkspaceJson,
  onImportWorkspaceJson
}) => {
  const [dbPathInput, setDbPathInput] = useState(
    databaseFilePath || storagePath || '.local-data/llmcp-db.json'
  );
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const handleSaveStorage = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setStorageNotice(null);
    try {
      await onSaveDatabasePath(dbPathInput.trim());
      setStorageNotice('Database file path saved.');
    } catch {
      setStorageNotice('Failed to persist database path.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleImportFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      if (!text) return;
      try {
        onImportWorkspaceJson(text);
        setImportNotice(`Imported workspace from ${file.name}.`);
      } catch {
        setImportNotice('That file is not a valid LLMCP workspace backup.');
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSaveStorage}
        className="p-5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 space-y-4"
      >
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-accent" />
            <span>Workspace File</span>
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            The file where LLMCP saves this workspace’s chats, messages, instructions, and current settings.
          </p>
        </div>

        {storageNotice && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
            {storageNotice}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1">
            <label
              htmlFor="settings-local-db-path"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
            >
              Workspace file location
            </label>
            <input
              id="settings-local-db-path"
              type="text"
              value={dbPathInput}
              onChange={(event) => setDbPathInput(event.target.value)}
              className="w-full px-3.5 py-2.5 text-xs font-mono rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus-accent"
            />
          </div>
          <button
            type="submit"
            disabled={isSaving}
            className="px-4 py-2.5 rounded-lg bg-accent text-zinc-950 text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSaving ? 'Saving...' : 'Save location'}</span>
          </button>
        </div>
      </form>

      <section className="p-5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Workspace backup
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
            Export creates a portable JSON snapshot. It is not a raw copy of the workspace file.
          </p>
        </div>

        {importNotice && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
            {importNotice}
          </div>
        )}

        <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 space-y-3">
          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            Included in the export
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Chats and messages, saved instructions, app branding, the selected chat model, and reply and memory settings.
          </p>
          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            Not included
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Model weight files, the searchable vector index, per-model hardware settings, voice settings, logs, and diagnostic traces.
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Import replaces the current workspace with the chats, instructions, and settings listed above.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onExportWorkspaceJson}
              className="px-3.5 py-1.5 rounded-lg bg-accent text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export workspace JSON</span>
            </button>
            <label className="px-3.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 text-xs font-medium flex items-center gap-1.5 cursor-pointer hover:bg-zinc-100 dark:hover:bg-zinc-800">
              <Upload className="w-3.5 h-3.5" />
              <span>Import workspace JSON</span>
              <input
                type="file"
                accept=".json"
                onChange={handleImportFile}
                className="hidden"
              />
            </label>
          </div>
        </div>
      </section>
    </div>
  );
};
