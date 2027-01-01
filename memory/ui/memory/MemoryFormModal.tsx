import React, { useState } from 'react';
import {
  Plus,
  X
} from 'lucide-react';
import type { MemoryFactInput, MemoryCategory } from '../../utils/workspaceTypes';

interface MemoryFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddMemory: (mem: Omit<MemoryFactInput, 'id'>) => void;
}

export const MemoryFormModal: React.FC<MemoryFormModalProps> = ({
  isOpen,
  onClose,
  onAddMemory
}) => {
  const [promptType, setPromptType] = useState<'system' | 'user'>('system');
  const [category, setCategory] = useState<MemoryCategory>('system_directive');
  const [memKey, setMemKey] = useState('');
  const [memFact, setMemFact] = useState('');
  const [importance, setImportance] = useState(3);
  const [tagsText, setTagsText] = useState('');
  const [error, setError] = useState('');

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!memKey.trim() || !memFact.trim()) {
      setError('Add a topic and an instruction before saving.');
      return;
    }
    setError('');

    const cleanTags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    onAddMemory({
      key: memKey.trim(),
      fact: memFact.trim(),
      category,
      promptType,
      isActive: true,
      importance,
      tags: cleanTags,
      source: 'manual',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    setPromptType('system');
    setCategory('system_directive');
    setMemKey('');
    setMemFact('');
    setImportance(3);
    setTagsText('');
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="memory-directive-title"
      className="app-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
    >
      <div className="app-modal-panel w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-accent/10 text-accent">
              <Plus className="w-4 h-4" />
            </div>
            <h2
              id="memory-directive-title"
              className="text-sm font-bold text-zinc-900 dark:text-zinc-100"
            >
              Remember an Instruction
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close instruction form"
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-4">
          {error && <div role="alert" className="text-xs text-rose-500">{error}</div>}

          {/* Prompt Type Radio */}
          <div className="flex items-center gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="modalPromptType"
                checked={promptType === 'system'}
                onChange={() => {
                  setPromptType('system');
                  setCategory('system_directive');
                }}
                className="text-accent"
              />
              <span>System Instruction</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                name="modalPromptType"
                checked={promptType === 'user'}
                onChange={() => {
                  setPromptType('user');
                  setCategory('preference');
                }}
                className="text-accent"
              />
              <span>User Preference</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="memory-directive-topic" className="block text-[0.75rem] font-medium text-zinc-400 mb-1">
                Topic
              </label>
              <input
                id="memory-directive-topic"
                type="text"
                value={memKey}
                onChange={(e) => setMemKey(e.target.value)}
                placeholder="Example: Code formatting"
                className="w-full px-3 py-1.5 text-xs rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div>
              <label htmlFor="memory-directive-category" className="block text-[0.75rem] font-medium text-zinc-400 mb-1">
                Category
              </label>
              <select
                id="memory-directive-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                className="w-full px-3 py-1.5 text-xs rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100"
              >
                <option value="system_directive">System Instruction</option>
                <option value="constraint">Constraint / Guardrail</option>
                <option value="architecture">Architecture Rule</option>
                <option value="preference">User Preference</option>
                <option value="project">Project Context</option>
                <option value="workflow">Workflow Habit</option>
                <option value="reference">Reference (search only)</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="memory-directive-content" className="block text-[0.75rem] font-medium text-zinc-400 mb-1">
              What should Octopus remember?
            </label>
            <textarea
              id="memory-directive-content"
              rows={3}
              value={memFact}
              onChange={(e) => setMemFact(e.target.value)}
              placeholder="Write one clear instruction or fact..."
              className="w-full p-2.5 text-xs rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="memory-directive-importance" className="block text-[0.75rem] font-medium text-zinc-400 mb-1">
                Priority
              </label>
              <select
                id="memory-directive-importance"
                value={importance}
                onChange={(e) => setImportance(Number(e.target.value))}
                className="w-full px-3 py-1.5 text-xs rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100"
              >
                <option value={1}>1 - Low</option>
                <option value={2}>2 - Normal</option>
                <option value={3}>3 - Important</option>
                <option value={4}>4 - High</option>
                <option value={5}>5 - Always follow</option>
              </select>
            </div>

            <div>
              <label htmlFor="memory-directive-tags" className="block text-[0.75rem] font-medium text-zinc-400 mb-1">
                Tags
              </label>
              <input
                id="memory-directive-tags"
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="Example: strict, typescript, api"
                className="w-full px-3 py-1.5 text-xs rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100"
              />
            </div>
          </div>

          <div className="app-dialog-actions flex justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-400 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-accent text-zinc-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Save Instruction</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

