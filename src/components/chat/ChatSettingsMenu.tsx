import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Database, Globe, SlidersHorizontal } from 'lucide-react';
import { GENERATION_DEFAULTS } from '../../data/runtimeDefaults';
import type { WorkspaceSession } from '../../data/seedData';

interface ChatSettingsMenuProps {
  session: WorkspaceSession;
  thinkingEnabled: boolean;
  reasoningEffort: 'low' | 'medium' | 'high';
  models: Array<{ id: string; name: string }>;
  selectedModelId: string;
  temperature: number;
  onUpdateSession: (updates: Partial<WorkspaceSession>) => void;
  onSelectModel: (modelId: string) => void;
  onChangeTemperature: (temperature: number) => void;
}

export function ChatSettingsMenu({
  session,
  thinkingEnabled,
  reasoningEffort,
  models,
  selectedModelId,
  temperature,
  onUpdateSession,
  onSelectModel,
  onChangeTemperature
}: ChatSettingsMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const thinkingValue = (session.thinkingEnabled ?? thinkingEnabled)
    ? (session.reasoningEffort ?? reasoningEffort)
    : 'off';
  const modelInList = models.some((model) => model.id === selectedModelId);
  const selectedName = models.find((model) => model.id === selectedModelId)?.name
    || selectedModelId
    || 'No model';
  const webOn = session.webSearchEnabled === true;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative" data-chat-settings-open={open ? 'true' : 'false'}>
      <button
        type="button"
        data-testid="chat-settings-menu-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Chat settings"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer max-w-[14rem]"
      >
        <SlidersHorizontal className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
        <span className="truncate">Chat settings</span>
        <span className="hidden md:inline truncate text-zinc-500 dark:text-zinc-400">
          {selectedName} · {thinkingValue === 'off' ? 'Think off' : thinkingValue} · {temperature.toFixed(2)}
        </span>
        <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      </button>
      <div
        role="dialog"
        aria-label="Chat settings"
        hidden={!open}
        className="absolute left-0 lg:left-auto lg:right-0 z-50 mt-2 w-[min(20rem,calc(100vw-1.5rem))] rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-3 shadow-xl space-y-3"
      >
        <span
          role="status"
          aria-label="Memory is always on"
          data-testid="chat-memory-status"
          title="Octopus can use saved instructions and remembered information"
          className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
        >
          <Database className="memory-indicator-pulse h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
          <span>Memory is always on</span>
        </span>

        <button
          type="button"
          data-testid="chat-web-search-toggle"
          aria-pressed={webOn}
          onClick={() => onUpdateSession({ webSearchEnabled: !webOn })}
          className={`w-full inline-flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-xs font-medium cursor-pointer ${
            webOn
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-zinc-200 bg-stone-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Web Search
          </span>
          <span className="font-mono">{webOn ? 'On' : 'Off'}</span>
        </button>

        <label data-testid="chat-thinking-control" className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-300">
          <span className="font-medium">Thinking:</span>
          <select
            aria-label="Chat reasoning effort"
            value={thinkingValue}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'off') onUpdateSession({ thinkingEnabled: false });
              else if (value === 'low' || value === 'medium' || value === 'high') {
                onUpdateSession({ thinkingEnabled: true, reasoningEffort: value });
              }
            }}
            className="w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 px-2 py-1.5 text-xs text-zinc-800 dark:text-zinc-200"
          >
            <option value="off">Off</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </label>

        {models.length > 0 && (
          <label data-testid="chat-model-picker" className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-300">
            <span className="font-medium">Model</span>
            <select
              aria-label="Chat model"
              value={modelInList ? selectedModelId : ''}
              onChange={(event) => onSelectModel(event.target.value)}
              className="w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-900 px-2 py-1.5 text-xs text-zinc-800 dark:text-zinc-200"
            >
              {!modelInList && <option value="">Select a model</option>}
              {models.map((model) => (
                <option key={model.id} value={model.id}>{model.name || model.id}</option>
              ))}
            </select>
          </label>
        )}

        <label data-testid="chat-temperature-control" className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-300">
          <span className="font-medium">Temperature {temperature.toFixed(2)}</span>
          <input
            type="range"
            aria-label="Chat temperature"
            min={GENERATION_DEFAULTS.minTemperature}
            max={GENERATION_DEFAULTS.maxTemperature}
            step={GENERATION_DEFAULTS.temperatureStep}
            value={temperature}
            onChange={(event) => onChangeTemperature(Number(event.target.value))}
            className="w-full accent-current cursor-pointer"
          />
        </label>
      </div>
    </div>
  );
}
