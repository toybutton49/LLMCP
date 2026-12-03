import React, { useState, useEffect, useCallback } from 'react';
import { AlertCircle, CheckCircle2, Cpu, FolderSearch, Info, RotateCcw } from 'lucide-react';
import { isNomicEmbeddingModel } from '../../utils/modelIdResolver';
import { MEMORY_EMBEDDING_DEFAULTS, RUNTIME_DEFAULTS } from '../../data/runtimeDefaults';
import type { MemoryEmbeddingConfig } from '../../utils/workspaceTypes';

interface DiscoveredEmbeddingFile {
  id: string;
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  quantization: string;
}

interface MemoryEmbeddingSettingsProps {
  memoryEmbeddingConfig: MemoryEmbeddingConfig;
  onUpdateMemoryEmbeddingConfig: (updates: Partial<MemoryEmbeddingConfig>) => void;
}

interface ParamLabelWithTooltipProps {
  htmlFor: string;
  label: string;
  tooltip: string;
  activeTooltipId: string | null;
  onToggleTooltip: (id: string | null) => void;
}

export function reconcileEmbeddingModelSelection(
  fileNames: string[],
  selectedModel: string | undefined,
  preferredModel?: string | null
): string | null {
  const currentModel = (selectedModel || '').trim();
  if (!fileNames.length || currentModel) return null;
  return preferredModel && fileNames.includes(preferredModel)
    ? preferredModel
    : fileNames[0];
}

const ParamLabelWithTooltip: React.FC<ParamLabelWithTooltipProps> = ({
  htmlFor,
  label,
  tooltip,
  activeTooltipId,
  onToggleTooltip
}) => {
  const isOpen = activeTooltipId === htmlFor;
  return (
    <div className="relative flex items-center justify-between gap-1.5">
      <label
        htmlFor={htmlFor}
        className="block text-xs font-semibold text-zinc-200 truncate"
      >
        {label}
      </label>
      <button
        type="button"
        aria-label={`Info for ${label}`}
        title={tooltip}
        onMouseEnter={() => onToggleTooltip(htmlFor)}
        onMouseLeave={() => onToggleTooltip(null)}
        onFocus={() => onToggleTooltip(htmlFor)}
        onBlur={() => onToggleTooltip(null)}
        onClick={() => onToggleTooltip(isOpen ? null : htmlFor)}
        className="p-0.5 rounded text-zinc-400 hover:text-accent focus:outline-none cursor-help shrink-0"
      >
        <Info className="w-3.5 h-3.5" />
      </button>
      {isOpen && (
        <div
          role="tooltip"
          className="absolute right-0 bottom-full mb-1.5 z-40 w-60 p-2.5 rounded-lg border border-zinc-700 bg-zinc-950/95 text-zinc-200 shadow-xl text-[0.75rem] leading-snug pointer-events-none"
        >
          {tooltip}
        </div>
      )}
    </div>
  );
};

export const MemoryEmbeddingSettings: React.FC<MemoryEmbeddingSettingsProps> = ({
  memoryEmbeddingConfig,
  onUpdateMemoryEmbeddingConfig
}) => {
  const [activeTooltipId, setActiveTooltipId] = useState<string | null>(null);
  const [discoveredEmbeddingFiles, setDiscoveredEmbeddingFiles] = useState<DiscoveredEmbeddingFile[]>([]);
  const [preferredEmbeddingModel, setPreferredEmbeddingModel] = useState<string | null>(null);
  const [modelsDirectory, setModelsDirectory] = useState<string>(RUNTIME_DEFAULTS.modelsDir);
  const [isScanningEmbeds, setIsScanningEmbeds] = useState(false);
  const [embedStatus, setEmbedStatus] = useState<{
    checked: boolean;
    available: boolean;
    error?: string;
    action?: string;
  }>({ checked: false, available: false });

  const refreshEmbeddingDiscovery = useCallback(async (triggerScanPost = false) => {
    setIsScanningEmbeds(true);
    try {
      const modelsRes = triggerScanPost
        ? await fetch('/api/native/scan-gguf', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
          })
        : await fetch('/api/native/models', { cache: 'no-store' });
      if (!modelsRes.ok) throw new Error(`Model discovery returned HTTP ${modelsRes.status}.`);
      const modelsData = await modelsRes.json();
      if (typeof modelsData?.modelsDirectory === 'string') {
        setModelsDirectory(modelsData.modelsDirectory);
      } else if (typeof modelsData?.scannedDir === 'string') {
        setModelsDirectory(modelsData.scannedDir);
      }
      const files: DiscoveredEmbeddingFile[] = (Array.isArray(modelsData.embeddingFiles)
        ? modelsData.embeddingFiles
        : []).filter((file: DiscoveredEmbeddingFile) => isNomicEmbeddingModel(file.fileName));
      setDiscoveredEmbeddingFiles(files);
      const preferredModel = typeof modelsData.octoHeartModel === 'string'
        ? modelsData.octoHeartModel
        : null;
      setPreferredEmbeddingModel(preferredModel);
      const nextModel = reconcileEmbeddingModelSelection(
        files.map((file) => file.fileName),
        memoryEmbeddingConfig.embeddingModel,
        preferredModel
      );
      if (nextModel !== null) {
        onUpdateMemoryEmbeddingConfig({ embeddingModel: nextModel });
        setEmbedStatus({ checked: true, available: true });
        return;
      }
      const statusRes = await fetch('/api/runtime/status?includeModelChecks=true', { cache: 'no-store' });
      if (!statusRes.ok) throw new Error(`Embedding status check returned HTTP ${statusRes.status}.`);
      const statusData = await statusRes.json();
      const emb = statusData?.models?.embedding;
      setEmbedStatus({
        checked: true,
        available: Boolean(emb?.available),
        error: emb?.error,
        action: emb?.action
      });
    } catch (error) {
      setEmbedStatus({
        checked: true,
        available: false,
        error: error instanceof Error ? error.message : 'Embedding model check failed.',
        action: `Select a compatible memory model or add one to ${modelsDirectory}.`
      });
    } finally {
      setIsScanningEmbeds(false);
    }
  }, [modelsDirectory, onUpdateMemoryEmbeddingConfig, memoryEmbeddingConfig.embeddingModel]);

  useEffect(() => {
    void refreshEmbeddingDiscovery(false);
    const onFocus = () => void refreshEmbeddingDiscovery(false);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshEmbeddingDiscovery]);

  const embeddingModel = memoryEmbeddingConfig.embeddingModel || '';
  const embeddingDimensions = memoryEmbeddingConfig.embeddingDimensions || MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions;
  const embeddingBatchSize = memoryEmbeddingConfig.embeddingBatchSize || MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize;
  const normalizeEmbeddings = memoryEmbeddingConfig.normalizeEmbeddings ?? MEMORY_EMBEDDING_DEFAULTS.normalizeEmbeddings;
  const hybridDenseWeight =
    typeof memoryEmbeddingConfig.hybridDenseWeight === 'number'
      ? memoryEmbeddingConfig.hybridDenseWeight
      : MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight;

  const minScore = typeof memoryEmbeddingConfig.minScore === 'number' ? memoryEmbeddingConfig.minScore : MEMORY_EMBEDDING_DEFAULTS.minScore;

  const embeddingOptions = Array.from(
    new Set([
      ...discoveredEmbeddingFiles.map((file) => file.fileName),
      ...(embeddingModel ? [embeddingModel] : [])
    ])
  );

  const handleResetDefaults = () => {
    const autoSelected =
      preferredEmbeddingModel && discoveredEmbeddingFiles.some((file) => file.fileName === preferredEmbeddingModel)
        ? preferredEmbeddingModel
        : discoveredEmbeddingFiles[0]?.fileName || '';
    onUpdateMemoryEmbeddingConfig({
      embeddingModel: autoSelected,
      embeddingDimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions,
      embeddingBatchSize: MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize,
      normalizeEmbeddings: MEMORY_EMBEDDING_DEFAULTS.normalizeEmbeddings,
      hybridDenseWeight: MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight,
      minScore: MEMORY_EMBEDDING_DEFAULTS.minScore
    });
  };

  return (
    <div className="space-y-5">
      {/* Nomic configuration shared by saved memories and archived chat turns. */}
      <div className="p-5 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-4">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-accent" />
              <span>Memory Search Model</span>
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              The local memory model makes saved instructions and past chats searchable by meaning. If it is unavailable, memory search will say so instead of returning partial results.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {embedStatus.checked && (
              embedStatus.available ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[0.6875rem] font-mono bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  <CheckCircle2 className="w-3 h-3" /> READY
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[0.6875rem] font-mono bg-rose-500/10 text-rose-400 border border-rose-500/30">
                  <AlertCircle className="w-3 h-3" /> UNAVAILABLE
                </span>
              )
            )}
            <button
              type="button"
              onClick={() => void refreshEmbeddingDiscovery(true)}
              disabled={isScanningEmbeds}
              title={`Look in ${modelsDirectory} for compatible memory models`}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-xs font-mono text-zinc-300 transition-colors cursor-pointer"
            >
              <FolderSearch className="w-3.5 h-3.5 text-accent" />
              {isScanningEmbeds ? 'Scanning...' : `Scan ${modelsDirectory}`}
            </button>
            <button
              type="button"
              onClick={handleResetDefaults}
              title="Restore recommended memory-search settings"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-xs font-mono text-zinc-300 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-accent" />
              Reset Defaults
            </button>
          </div>
        </div>

        {embedStatus.checked && !embedStatus.available && (
          <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 space-y-1">
            <div>{embedStatus.error || `The selected memory model "${embeddingModel || '(none selected)'}" is missing or unavailable.`}</div>
            {embedStatus.action && <div className="text-rose-200/80">{embedStatus.action}</div>}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-3.5">
          {/* Discovered embedding model */}
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-950 space-y-1.5">
            <ParamLabelWithTooltip
              htmlFor="settings-embedding-model"
              label="Memory Model"
              tooltip="Choose the local model used to search memory. It runs on your computer and uses the CPU."
              activeTooltipId={activeTooltipId}
              onToggleTooltip={setActiveTooltipId}
            />
            <select
              id="settings-embedding-model"
              value={embeddingModel}
              onChange={(e) => {
                setEmbedStatus({ checked: false, available: false });
                onUpdateMemoryEmbeddingConfig({ embeddingModel: e.target.value });
              }}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-100 focus-accent truncate cursor-pointer"
            >
              <option value="">Select a memory model</option>
              {embeddingOptions.map((modelFile) => (
                <option key={modelFile} value={modelFile}>
                  {discoveredEmbeddingFiles.some((file) => file.fileName === modelFile)
                    ? modelFile
                    : `${modelFile} (missing from ${modelsDirectory})`}
                </option>
              ))}
            </select>
            <p className="text-[0.75rem] text-zinc-500 truncate">
              {discoveredEmbeddingFiles.length > 0
                ? `${discoveredEmbeddingFiles.length} auto-discovered in ${modelsDirectory}`
                : 'No memory model found'}
            </p>
          </div>

          {/* 2. Vector Dimensions */}
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-950 space-y-1.5">
            <ParamLabelWithTooltip htmlFor="settings-embedding-dims" label="Memory Detail" tooltip={`Higher detail can improve matching but uses more storage. Changing this rebuilds the searchable memory index.`} activeTooltipId={activeTooltipId} onToggleTooltip={setActiveTooltipId} />
            <select
              id="settings-embedding-dims"
              value={embeddingDimensions}
              onChange={(e) => onUpdateMemoryEmbeddingConfig({ embeddingDimensions: Number(e.target.value) || MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions })}
              className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-100 focus-accent"
            >
              {[...new Set<number>([...MEMORY_EMBEDDING_DEFAULTS.dimensionOptions, embeddingDimensions])]
                .sort((a, b) => b - a)
                .map((dims) => (
                  <option key={dims} value={dims}>
                    {dims}{dims === MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions ? ' (default, full detail)' : ''}
                  </option>
                ))}
            </select>
            <p className="text-[0.75rem] text-zinc-500">Higher = more detail · Lower = faster</p>
          </div>

          {/* 3. Batch Size */}
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-950 space-y-1.5">
            <ParamLabelWithTooltip htmlFor="settings-embedding-batch" label="Indexing Batch Size" tooltip={`How much text is processed at once while rebuilding memory search. Smaller batches use less temporary memory.`} activeTooltipId={activeTooltipId} onToggleTooltip={setActiveTooltipId} />
            <select
              id="settings-embedding-batch"
              value={embeddingBatchSize}
              onChange={(e) => onUpdateMemoryEmbeddingConfig({ embeddingBatchSize: Number(e.target.value) })}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-100 focus-accent"
            >
              {[...new Set<number>([...MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSizeOptions, embeddingBatchSize])]
                .sort((a, b) => a - b)
                .map((size) => (
                  <option key={size} value={size}>
                    {size.toLocaleString()} tokens{size === MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize ? ' (default)' : ''}
                  </option>
                ))}
            </select>
            <p className="text-[0.75rem] text-zinc-500">At least {MEMORY_EMBEDDING_DEFAULTS.minEmbeddingBatchSize} tokens per batch</p>
          </div>

          {/* 4. Hybrid Dense Weight */}
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-950 space-y-1.5">
            <ParamLabelWithTooltip htmlFor="settings-dense-weight" label="Search Balance" tooltip="Balance similar meanings against exact words when ranking results." activeTooltipId={activeTooltipId} onToggleTooltip={setActiveTooltipId} />
            <input
              id="settings-dense-weight"
              type="range"
              min={0}
              max={1}
              step={MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeightStep}
              value={hybridDenseWeight}
              onChange={(e) => onUpdateMemoryEmbeddingConfig({ hybridDenseWeight: Number(e.target.value) })}
              className="w-full accent-slider"
            />
            <p className="text-[0.75rem] text-zinc-500 tabular-nums">
              {Math.round(hybridDenseWeight * 100)}% meaning · {Math.round((1 - hybridDenseWeight) * 100)}% exact words
            </p>
          </div>

          {/* 5. Score Normalization */}
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-950 space-y-1.5">
            <ParamLabelWithTooltip htmlFor="settings-normalize-embeddings" label="Consistent Scores" tooltip="Adjusts scores so short and long memories can be compared more fairly. Recommended for most users." activeTooltipId={activeTooltipId} onToggleTooltip={setActiveTooltipId} />
            <select
              id="settings-normalize-embeddings"
              value={normalizeEmbeddings ? 'true' : 'false'}
              onChange={(e) => onUpdateMemoryEmbeddingConfig({ normalizeEmbeddings: e.target.value === 'true' })}
              className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-100 focus-accent"
            >
              <option value="true">Enabled (Recommended)</option>
              <option value="false">Disabled</option>
            </select>
            <p className="text-[0.75rem] text-zinc-500">Makes match scores easier to compare</p>
          </div>
        </div>
      </div>

      {/* Nomic-only retrieval controls. */}
      <div className="p-5 rounded-lg border border-zinc-800 bg-zinc-900/60 space-y-5">
        <div className="border-b border-zinc-800/80 pb-3.5">
          <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <Cpu className="w-4 h-4 text-accent" />
            <span>When Memory Is Used</span>
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            Choose how closely a saved item must match before Octopus uses it.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="p-3.5 rounded-lg border border-zinc-800 bg-zinc-950 space-y-1.5">
            <ParamLabelWithTooltip htmlFor="settings-min-score" label={`Minimum Match (${minScore.toFixed(2)})`} tooltip="Lower this to include looser matches. Raise it to return only closely related results." activeTooltipId={activeTooltipId} onToggleTooltip={setActiveTooltipId} />
            <input
              id="settings-min-score"
              type="range"
              min={MEMORY_EMBEDDING_DEFAULTS.minAllowedScore}
              max={MEMORY_EMBEDDING_DEFAULTS.maxAllowedScore}
              step={MEMORY_EMBEDDING_DEFAULTS.minScoreStep}
              value={minScore}
              onChange={(e) => onUpdateMemoryEmbeddingConfig({ minScore: Number(e.target.value) })}
              className="w-full accent-slider"
            />
            <p className="text-[0.75rem] text-zinc-500">Higher values keep only closer matches</p>
          </div>
        </div>
      </div>
    </div>
  );
};
