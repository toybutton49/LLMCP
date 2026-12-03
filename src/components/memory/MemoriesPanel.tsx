import React, { useState, useMemo, useRef } from 'react';
import {
  Shield,
  Plus,
  Search,
  Download,
  Upload
} from 'lucide-react';
import type { MemoryFactInput, MemoryCategory } from '../../utils/workspaceTypes';
import { MemoryCard } from './MemoryCard';
import { MemoryFormModal } from './MemoryFormModal';
import { MemoryReindexButton } from './MemoryReindexButton';
import {
  computeMemoryStats,
  exportMemoriesAsJson,
  parseAndValidateMemoriesJson,
  mergeMemories,
  selectPromptDirectives
} from '../../utils/memory';

interface MemoriesPanelProps {
  memories: MemoryFactInput[];
  onAddMemory: (mem: Omit<MemoryFactInput, 'id'>) => void;
  onUpdateMemory: (id: string, updates: Partial<Omit<MemoryFactInput, 'id'>>) => void;
  onToggleMemory: (id: string) => void;
  onDeleteMemory: (id: string) => void;
  onImportMemories?: (imported: MemoryFactInput[]) => void;
}

type FilterCategory = 'all' | MemoryCategory;

export const MemoriesPanel: React.FC<MemoriesPanelProps> = ({
  memories,
  onAddMemory,
  onUpdateMemory,
  onToggleMemory,
  onDeleteMemory,
  onImportMemories,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilter, setSelectedFilter] = useState<FilterCategory>('all');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const stats = useMemo(() => computeMemoryStats(memories), [memories]);
  const promptSelection = useMemo(() => selectPromptDirectives(memories), [memories]);

  const filteredMemories = useMemo(() => {
    let list = memories;

    if (selectedFilter !== 'all') {
      list = list.filter((m) => m.category === selectedFilter);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter((m) => {
        return (
          m.key.toLowerCase().includes(q) ||
          m.fact.toLowerCase().includes(q) ||
          (m.tags || []).some((t) => t.toLowerCase().includes(q))
        );
      });
    }

    return list;
  }, [memories, selectedFilter, searchQuery]);

  const handleExportJson = () => {
    const jsonStr = exportMemoriesAsJson(memories);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `llmcp-memories-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setNotice(`Exported ${memories.length} saved instruction(s) to JSON.`);
    setTimeout(() => setNotice(null), 3000);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = String(event.target?.result || '');
      const parsed = parseAndValidateMemoriesJson(content);
      if (!parsed.valid || parsed.memories.length === 0) {
        setNotice(`Import failed: ${parsed.errors.join(', ') || 'Invalid JSON'}`);
        return;
      }
      const mergeRes = mergeMemories(memories, parsed.memories, 'merge_overwrite');
      if (onImportMemories) {
        onImportMemories(mergeRes.merged);
      } else {
        for (const inc of parsed.memories) {
          onAddMemory(inc);
        }
      }
      setNotice(`Imported ${mergeRes.added} new and updated ${mergeRes.updated} instruction(s).`);
      setTimeout(() => setNotice(null), 3500);
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div className="space-y-5">
      {notice && (
        <div className="px-4 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 flex items-center justify-between shadow-lg">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-zinc-400 hover:text-zinc-200 text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Stats Summary Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60">
          <div className="text-[0.75rem] font-medium text-zinc-500 dark:text-zinc-400">Saved Instructions</div>
          <div className="text-lg font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">{stats.total}</div>
        </div>
        <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60">
          <div className="text-[0.75rem] font-medium text-zinc-500 dark:text-zinc-400">Active Instructions</div>
          <div className="text-lg font-bold text-accent mt-0.5">{stats.active}</div>
        </div>
        <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60">
          <div
            className="text-[0.75rem] font-medium text-zinc-500 dark:text-zinc-400"
            title="Active instructions included in each prompt. If the prompt is too full, Octopus can retrieve the others from memory."
          >
            In Every Prompt
          </div>
          <div className="text-lg font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
            {promptSelection.selected.length}
            {promptSelection.omittedCount > 0 ? ` + ${promptSelection.omittedCount} via probe` : ''}
          </div>
        </div>
        <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60">
          <div className="text-[0.75rem] font-medium text-zinc-500 dark:text-zinc-400">Approx. Size</div>
          <div className="text-lg font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">~{stats.activeTokens} tokens</div>
        </div>
      </div>

      {/* Control Actions Bar */}
      <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            aria-label="Search saved instructions"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by topic, text, or #tag..."
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400"
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleExportJson}
            className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 flex items-center gap-1.5 cursor-pointer"
            title="Export saved directives as JSON"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 flex items-center gap-1.5 cursor-pointer"
            title="Import saved directives from JSON"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleImportFile}
            className="hidden"
          />

          <MemoryReindexButton
            onNotice={(text) => {
              setNotice(text);
              setTimeout(() => setNotice(null), 5000);
            }}
          />

          <button
            type="button"
            onClick={() => setIsFormOpen(true)}
            className="px-3.5 py-1.5 rounded-lg bg-accent text-zinc-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer ml-auto sm:ml-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Instruction</span>
          </button>
        </div>
      </div>

      {/* Filter Category Pills */}
      <div className="flex items-center gap-1.5 flex-wrap text-xs">
        <button
          type="button"
          onClick={() => setSelectedFilter('all')}
          className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
            selectedFilter === 'all'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-semibold'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          All ({memories.length})
        </button>
        <button
          type="button"
          onClick={() => setSelectedFilter('system_directive')}
          className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
            selectedFilter === 'system_directive'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-semibold'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          Instructions ({stats.byCategory.system_directive})
        </button>
        <button
          type="button"
          onClick={() => setSelectedFilter('constraint')}
          className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
            selectedFilter === 'constraint'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-semibold'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          Constraints ({stats.byCategory.constraint})
        </button>
        <button
          type="button"
          onClick={() => setSelectedFilter('architecture')}
          className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
            selectedFilter === 'architecture'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-semibold'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          Architecture ({stats.byCategory.architecture})
        </button>
        <button
          type="button"
          onClick={() => setSelectedFilter('preference')}
          className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
            selectedFilter === 'preference'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-semibold'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          Preferences ({stats.byCategory.preference})
        </button>
        <button
          type="button"
          onClick={() => setSelectedFilter('project')}
          className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
            selectedFilter === 'project'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-semibold'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          Project ({stats.byCategory.project})
        </button>
      </div>

      {/* Memory Cards Grid */}
      {filteredMemories.length === 0 ? (
        <div className="p-12 text-center rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/40 space-y-3">
          <Shield className="w-8 h-8 text-zinc-400 mx-auto" />
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {searchQuery ? 'No matching instructions found' : 'No instructions saved yet'}
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
            {searchQuery
              ? `No instructions matched "${searchQuery}". Try a different word or clear the search.`
              : 'Add an instruction, preference, or project fact that Octopus should remember.'}
          </p>
          {!searchQuery && (
            <button
              type="button"
              onClick={() => setIsFormOpen(true)}
              className="px-4 py-2 rounded-xl bg-accent text-zinc-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer mt-2"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add First Instruction</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {filteredMemories.map((mem) => (
            <MemoryCard
              key={mem.id}
              memory={mem}
              onUpdate={onUpdateMemory}
              onToggle={onToggleMemory}
                  onDelete={onDeleteMemory}
            />
          ))}
        </div>
      )}

      {/* Modals */}
      <MemoryFormModal
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        onAddMemory={onAddMemory}
      />

    </div>
  );
};
