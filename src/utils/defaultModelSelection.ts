import { HUGGINGFACE_DEFAULTS } from '../data/runtimeDefaults';
import { isNomicEmbeddingModel } from './modelIdResolver';

function stripGgufExt(value: string): string {
  const trimmed = String(value || '').trim();
  return trimmed.toLowerCase().endsWith('.gguf') ? trimmed.slice(0, -5) : trimmed;
}

export function pickDefaultChatModelId(
  availableModelIds: string[],
  currentModelId = ''
): string {
  const current = stripGgufExt(String(currentModelId || '').trim());
  if (current) {
    const exact = availableModelIds.find((id) => stripGgufExt(id) === current);
    if (exact) return stripGgufExt(exact);
  }
  const first = availableModelIds.find((id) => String(id || '').trim());
  return first ? stripGgufExt(first) : '';
}

export function pickDefaultNomicModelId(embeddingModelIds: string[], currentModelId = ''): string {
  const current = String(currentModelId || '').trim();
  if (current) return current;
  const nomicModels = embeddingModelIds.filter((id) => isNomicEmbeddingModel(id));
  if (nomicModels.length === 0) return '';
  const recommended = stripGgufExt(HUGGINGFACE_DEFAULTS.recommendedMemoryFileName).toLowerCase();
  const preferred = nomicModels.find((id) => stripGgufExt(id).toLowerCase() === recommended);
  return preferred || nomicModels[0];
}
