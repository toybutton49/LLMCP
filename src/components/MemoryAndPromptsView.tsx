import React from 'react';
import { MemoryFactInput } from '../utils/workspaceTypes';
import { computeMemoryStats } from '../utils/memory';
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
  const { activeTokens } = computeMemoryStats(memories);
  const [section, setSection] = React.useState('probe');
  const sections = [
    { id: 'probe', label: 'Probe & Query' },
    { id: 'directives', label: 'Directives' }
  ];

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
              Active Tokens: ~{activeTokens}
            </span>
          </div>
        </div>

        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          Probe &amp; Query searches everything you have saved: by meaning with the local Nomic model, or by
          literal text, ID, or field value across chats, directives, and settings.
          Directives are the persistent instructions you manage for chat.
        </p>
        <nav className="flex flex-wrap gap-2" aria-label="Memory sections">
          {sections.map((item) => (
            <button key={item.id} type="button" aria-current={section === item.id ? 'page' : undefined}
              aria-controls={`memory-${item.id}`} onClick={() => setSection(item.id)}
              className={`rounded-lg px-3 py-2 text-xs ${section === item.id ? 'bg-accent text-zinc-950 font-semibold' : 'bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400'}`}>
              {item.label}
            </button>
          ))}
        </nav>
        <div id="memory-probe" hidden={section !== 'probe'}>
          <MemoryProbePanel memories={memories} onSaveDirective={onAddMemory} />
        </div>

        <div id="memory-directives" hidden={section !== 'directives'}>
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
    </div>
  );
};
