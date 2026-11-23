import React, { useState } from 'react';
import { Brain, Info, SlidersHorizontal } from 'lucide-react';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS } from '../../data/runtimeDefaults';
import { resolveReasoningBudget } from '../../utils/reasoningBudget';
import { TOKENS_PER_WORD_ESTIMATE } from '../../utils/tokens';
import type { AppSettings } from './GgufAndHardwareSection';

export interface GlobalGenerationDefaultsSectionProps {
  settings: AppSettings;
  setSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
}

const SettingTooltip: React.FC<{
  id: string;
  label: string;
  tooltip: string;
  activeId: string | null;
  onToggle: (id: string | null) => void;
}> = ({ id, label, tooltip, activeId, onToggle }) => {
  const isOpen = activeId === id;
  return (
    <span className="relative inline-flex items-center gap-1.5">
      <span className="font-medium text-zinc-200">{label}</span>
      <button
        type="button"
        aria-label={`Info for ${label}`}
        title={tooltip}
        onMouseEnter={() => onToggle(id)}
        onMouseLeave={() => onToggle(null)}
        onFocus={() => onToggle(id)}
        onBlur={() => onToggle(null)}
        onClick={(e) => {
          e.preventDefault();
          onToggle(isOpen ? null : id);
        }}
        className="p-0.5 rounded text-zinc-400 hover:text-accent focus:outline-none cursor-help shrink-0"
      >
        <Info className="w-3.5 h-3.5" />
      </button>
      {isOpen && (
        <span
          role="tooltip"
          className="absolute left-0 bottom-full mb-1.5 z-40 w-64 p-2.5 rounded-lg border border-zinc-700 bg-zinc-950 text-zinc-200 shadow-xl text-xs font-normal leading-relaxed pointer-events-none"
        >
          {tooltip}
        </span>
      )}
    </span>
  );
};

export const GlobalGenerationDefaultsSection: React.FC<GlobalGenerationDefaultsSectionProps> = ({
  settings,
  setSettings
}) => {
  const [activeTooltipId, setActiveTooltipId] = useState<string | null>(null);

  const clampedThinkingBudget = Math.min(
    GENERATION_DEFAULTS.maxThinkingBudget,
    Math.max(GENERATION_DEFAULTS.minThinkingBudget, settings.thinkingBudget || GENERATION_DEFAULTS.thinkingBudget)
  );
  const clampedMaxOutput = Math.min(
    GENERATION_DEFAULTS.maxMaxTokens,
    Math.max(GENERATION_DEFAULTS.minMaxTokens, settings.maxOutputTokens ?? GENERATION_DEFAULTS.maxTokens)
  );
  const repeatPenalty = settings.repeatPenalty ?? GENERATION_DEFAULTS.repeatPenalty;
  const reasoningEffort = settings.reasoningEffort ?? GENERATION_DEFAULTS.reasoningEffort;
  const effectiveReasoningBudget = resolveReasoningBudget({
    thinkingEnabled: Boolean(settings.enableThinking),
    reasoningEffort,
    thinkingBudget: clampedThinkingBudget,
    maxTokens: clampedMaxOutput
  });
  const fmt = (value: number) => value.toFixed(2);
  const approxWordsPerThousandTokens = Math.round(1000 / TOKENS_PER_WORD_ESTIMATE);

  return (
    <section className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-5 space-y-5">
      <div>
        <h4 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-accent" />
          Global Generation Defaults
        </h4>
        <p className="text-xs text-zinc-400 mt-1">
          Defaults: {HARDWARE_DEFAULTS.contextSize.toLocaleString()} context tokens, {GENERATION_DEFAULTS.thinkingBudget.toLocaleString()} reasoning tokens, and {GENERATION_DEFAULTS.maxTokens.toLocaleString()} response tokens. These values are sent with every chat request.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-4 space-y-4">
          <h5 className="text-xs font-semibold text-zinc-200">
            Sampling Controls
          </h5>
          {([
            {
              key: 'temperature',
              label: 'Temperature',
              tooltip: `Controls how creative or predictable replies are. Range ${fmt(GENERATION_DEFAULTS.minTemperature)} - ${fmt(GENERATION_DEFAULTS.maxTemperature)}; lower values keep answers factual and steady, higher values encourage variety. Default ${fmt(GENERATION_DEFAULTS.temperature)}.`,
              min: GENERATION_DEFAULTS.minTemperature,
              max: GENERATION_DEFAULTS.maxTemperature,
              step: GENERATION_DEFAULTS.temperatureStep,
              value: settings.temperature,
              display: fmt(settings.temperature)
            },
            {
              key: 'topP',
              label: 'Top P',
              tooltip: `Filters out unlikely word choices. At ${fmt(settings.topP)}, Octopus only samples from the most probable words whose combined probability reaches ${Math.round(settings.topP * 100)}%. Default ${fmt(GENERATION_DEFAULTS.topP)}.`,
              min: GENERATION_DEFAULTS.minTopP,
              max: GENERATION_DEFAULTS.maxTopP,
              step: GENERATION_DEFAULTS.topPStep,
              value: settings.topP,
              display: fmt(settings.topP)
            },
            {
              key: 'repeatPenalty',
              label: 'Repeat Penalty',
              tooltip: `Discourages Octopus from repeating the same words or phrases. ${fmt(GENERATION_DEFAULTS.minRepeatPenalty)} applies no penalty; higher values push wording to stay fresh. Default ${fmt(GENERATION_DEFAULTS.repeatPenalty)}.`,
              min: GENERATION_DEFAULTS.minRepeatPenalty,
              max: GENERATION_DEFAULTS.maxRepeatPenalty,
              step: GENERATION_DEFAULTS.repeatPenaltyStep,
              value: repeatPenalty,
              display: fmt(repeatPenalty)
            }
          ] as const).map((control) => (
            <div key={control.key} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-zinc-300">
                <SettingTooltip
                  id={`sampling-${control.key}`}
                  label={control.label}
                  tooltip={control.tooltip}
                  activeId={activeTooltipId}
                  onToggle={setActiveTooltipId}
                />
                <output className="font-mono text-accent">{control.display}</output>
              </div>
              <input
                type="range"
                aria-label={control.label}
                min={control.min}
                max={control.max}
                step={control.step}
                value={control.value}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  setSettings((previous) => ({ ...previous, [control.key]: value }));
                }}
                className="w-full accent-slider"
              />
            </div>
          ))}
        </div>

        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h5 className="text-xs font-semibold text-zinc-200 flex items-center gap-2">
              <Brain className="w-3.5 h-3.5 text-accent" /> Reasoning &amp; Output
            </h5>
            <span className="text-[11px] text-zinc-400" data-testid="effective-reasoning-budget">
              {settings.enableThinking
                ? `Reasoning cap this turn: ${effectiveReasoningBudget.toLocaleString()} of ${clampedMaxOutput.toLocaleString()} tokens`
                : 'Reasoning disabled'}
            </span>
          </div>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-200">Reasoning Mode</span>
            <select
              aria-label="Global reasoning mode"
              value={settings.enableThinking ? reasoningEffort : 'off'}
              onChange={(event) => {
                const value = event.target.value;
                setSettings((previous) => ({
                  ...previous,
                  enableThinking: value !== 'off',
                  reasoningEffort: value === 'off' ? previous.reasoningEffort ?? GENERATION_DEFAULTS.reasoningEffort : value as 'low' | 'medium' | 'high'
                }));
              }}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-100 focus-accent"
            >
              <option value="off">Off</option>
              <option value="low">Low</option>
              <option value="medium">Balanced</option>
              <option value="high">High</option>
            </select>
          </label>
          {settings.enableThinking && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-zinc-300">
                <SettingTooltip
                  id="reasoning-budget"
                  label="Reasoning Token Budget"
                  tooltip={`Upper limit for reasoning before the answer. Reasoning shares the response budget, so the effective cap is limited by the reasoning mode (${Object.entries(GENERATION_DEFAULTS.reasoningEffortRatios).map(([effort, ratio]) => `${effort} ${Math.round(ratio * 100)}%`).join(', ')}) and always reserves up to ${GENERATION_DEFAULTS.reasoningAnswerReserveTokens} tokens for the answer. Default ${GENERATION_DEFAULTS.thinkingBudget.toLocaleString()}.`}
                  activeId={activeTooltipId}
                  onToggle={setActiveTooltipId}
                />
                <input
                  type="number"
                  aria-label="Global reasoning token budget value"
                  min={GENERATION_DEFAULTS.minThinkingBudget}
                  max={GENERATION_DEFAULTS.maxThinkingBudget}
                  step={1}
                  value={clampedThinkingBudget}
                  onChange={(event) => {
                    const parsed = Math.round(Number(event.target.value));
                    if (!Number.isFinite(parsed)) return;
                    const clamped = Math.max(GENERATION_DEFAULTS.minThinkingBudget, Math.min(GENERATION_DEFAULTS.maxThinkingBudget, parsed));
                    setSettings((previous) => ({ ...previous, thinkingBudget: clamped }));
                  }}
                  className="w-28 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-right font-mono text-xs text-accent focus-accent"
                />
              </div>
              <input
                type="range"
                aria-label="Global reasoning token budget"
                min={GENERATION_DEFAULTS.minThinkingBudget}
                max={GENERATION_DEFAULTS.maxThinkingBudget}
                step={GENERATION_DEFAULTS.tokenSliderStep}
                value={clampedThinkingBudget}
                onChange={(event) => setSettings((previous) => ({
                  ...previous,
                  thinkingBudget: Number(event.target.value)
                }))}
                className="w-full accent-slider"
              />
            </div>
          )}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs text-zinc-300">
              <SettingTooltip
                id="max-response-tokens"
                label="Maximum Response Tokens"
                tooltip={`The longest reply Octopus can write in a single turn, including any reasoning (about ${approxWordsPerThousandTokens} words per 1,000 tokens). Range ${GENERATION_DEFAULTS.minMaxTokens.toLocaleString()} - ${GENERATION_DEFAULTS.maxMaxTokens.toLocaleString()}; it is further limited by the model's context size.`}
                activeId={activeTooltipId}
                onToggle={setActiveTooltipId}
              />
              <input
                type="number"
                aria-label="Global maximum response tokens value"
                min={GENERATION_DEFAULTS.minMaxTokens}
                max={GENERATION_DEFAULTS.maxMaxTokens}
                step={1}
                value={clampedMaxOutput}
                onChange={(event) => {
                  const parsed = Math.round(Number(event.target.value));
                  if (!Number.isFinite(parsed)) return;
                  const clamped = Math.max(GENERATION_DEFAULTS.minMaxTokens, Math.min(GENERATION_DEFAULTS.maxMaxTokens, parsed));
                  setSettings((previous) => ({ ...previous, maxOutputTokens: clamped }));
                }}
                className="w-28 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-right font-mono text-xs text-accent focus-accent"
              />
            </div>
            <input
              type="range"
              aria-label="Global maximum response tokens"
              min={GENERATION_DEFAULTS.minMaxTokens}
              max={GENERATION_DEFAULTS.maxMaxTokens}
              step={GENERATION_DEFAULTS.tokenSliderStep}
              value={clampedMaxOutput}
              onChange={(event) => setSettings((previous) => ({
                ...previous,
                maxOutputTokens: Number(event.target.value)
              }))}
              className="w-full accent-slider"
            />
          </div>
        </div>
      </div>
    </section>
  );
};

