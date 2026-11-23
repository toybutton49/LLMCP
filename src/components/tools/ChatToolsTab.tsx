import React, { useState } from 'react';
import { Wrench, Globe } from 'lucide-react';
import { AVAILABLE_PLUGINS } from '../../tools';

interface ChatToolsTabProps {
  enabledPluginIds: string[];
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
  onTogglePlugin: (pluginId: string) => void;
  onSetAllPlugins?: (pluginIds: string[]) => void;
  onSetEnabledPlugins?: (pluginIds: string[]) => void;
}

export const ChatToolsTab: React.FC<ChatToolsTabProps> = ({
  enabledPluginIds,
  webSearchEnabled = true,
  onToggleWebSearch,
  onTogglePlugin,
  onSetAllPlugins,
  onSetEnabledPlugins
}) => {
  const applyPluginList = (ids: string[]) => {
    if (onSetAllPlugins) onSetAllPlugins(ids);
    if (onSetEnabledPlugins) onSetEnabledPlugins(ids);
  };

  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');

  const allTools = AVAILABLE_PLUGINS.filter(
    (plugin) => !['agent_file_ops', 'vector_rag_search', 'file_ops'].includes(plugin.id)
  );
  const categories = ['ALL', ...Array.from(new Set(allTools.map((p) => p.category)))];

  const filteredTools = allTools.filter(
    (tool) => selectedCategory === 'ALL' || tool.category === selectedCategory
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800/80">
        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-accent text-zinc-950 font-semibold'
                  : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200 border border-zinc-800'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              applyPluginList(
                allTools
                  .filter((p) => p.id !== 'web_search' && p.id !== 'live_search')
                  .map((p) => p.id)
              )
            }
            className="px-3 py-1.5 rounded-md text-xs font-medium bg-zinc-900 border border-zinc-800 text-zinc-300 hover:bg-zinc-800 cursor-pointer"
          >
            Enable All Optional
          </button>
          <button
            type="button"
            onClick={() => applyPluginList([])}
            className="px-3 py-1.5 rounded-md text-xs font-medium bg-zinc-900 border border-zinc-800 text-zinc-400 hover:bg-zinc-800 cursor-pointer"
          >
            Disable All Optional
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredTools.map((tool) => {
          const isBuiltInWeb = tool.id === 'web_search' || tool.id === 'live_search';
          const isEnabled = isBuiltInWeb ? Boolean(webSearchEnabled) : enabledPluginIds.includes(tool.id);
          const isWeb = tool.category === 'Web & Research';

          return (
            <div
              key={tool.id}
              data-testid={`tool-card-${tool.id}`}
              data-enabled={isEnabled ? 'true' : 'false'}
              className={`p-4 rounded-lg border transition-colors flex flex-col justify-between ${
                isEnabled
                  ? 'bg-white dark:bg-zinc-900 border-accent'
                  : 'bg-zinc-100/60 dark:bg-zinc-900/40 border-zinc-200 dark:border-zinc-800/80 opacity-75'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isWeb ? (
                      <Globe className="w-4 h-4 text-accent shrink-0" />
                    ) : (
                      <Wrench className="w-4 h-4 text-accent shrink-0" />
                    )}
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {tool.name}
                      </h3>
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        {tool.category} · <span className="font-mono text-[0.75rem]">{tool.id}</span>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isBuiltInWeb ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(webSearchEnabled)}
                        onClick={() => onToggleWebSearch?.()}
                        aria-label={`Toggle ${tool.name}`}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                          webSearchEnabled
                            ? 'bg-accent text-zinc-950 font-semibold'
                            : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {webSearchEnabled ? 'Enabled (Default)' : 'Disabled'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onTogglePlugin(tool.id)}
                        aria-label={`Toggle ${tool.name}`}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                          isEnabled
                            ? 'bg-accent text-zinc-950 font-semibold'
                            : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        {isEnabled ? 'Enabled' : 'Off'}
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {tool.description}
                </p>
              </div>
            </div>
          );
        })}
      </div>

    </div>
  );
};
