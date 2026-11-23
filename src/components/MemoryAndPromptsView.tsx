import React from 'react';
import { MemoryFactInput } from '../utils/workspaceTypes';
import { estimateTokenCount } from '../utils/tokens';
import { MemoriesPanel } from './memory/MemoriesPanel';
import { MemoryProbePanel } from './memory/MemoryProbePanel';
import { OctopusIcon } from './layout/OctopusIcon';

interface MemoryAndPromptsViewProps {
  memories: MemoryFactInput[];
  onAddMemory: (mem: Omit<MemoryFactInput, 'id'>) => void;
  onUpdateMemory: (id: string, updates: Partial<Omit<MemoryFactInput, 'id'>>) => void;
  onToggleMemory: (id: string) => void;
  onDeleteMemory: (id: string) => void;
  onImportMemories?: (imported: MemoryFactInput[]) => void;
}

export const MemoryAndPromptsView: React.FC<MemoryAndPromptsViewProps> = ({
  memories,
  onAddMemory,
  onUpdateMemory,
  onToggleMemory,
  onDeleteMemory,
  onImportMemories
}) => {
  const totalActiveTokens = memories
    .filter((m) => m.isActive)
    .reduce((sum, m) => sum + estimateTokenCount(`${m.key}: ${m.fact}`), 0);

  return (
    <div className="flex-1 h-full overflow-y-auto bg-stone-50/30 dark:bg-zinc-950 p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="pb-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div>
              <h1 className="text-lg font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                <OctopusIcon className="w-5 h-5 text-accent" />
                <span>Global Memory &amp; Directives</span>
              </h1>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">
                Persistent memory and user directives are always available to chat.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <span className="text-xs font-mono text-zinc-400 whitespace-nowrap">
              Active Tokens: ~{totalActiveTokens}
            </span>
          </div>
        </div>

        <MemoryProbePanel onSaveDirective={onAddMemory} />

        <MemoriesPanel
          memories={memories}
          onAddMemory={onAddMemory}
          onUpdateMemory={onUpdateMemory}
          onToggleMemory={onToggleMemory}
          onDeleteMemory={onDeleteMemory}
          onImportMemories={onImportMemories}
        />
      </div>
    </div>
  );
};
