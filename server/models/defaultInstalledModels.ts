import { pickDefaultChatModelId, pickDefaultNomicModelId } from '../../src/utils/defaultModelSelection';
import type { LocalDatabaseSchema } from '../db/localDatabase';

export function applyDefaultInstalledModels(
  localDb: LocalDatabaseSchema,
  chatModelIds: string[],
  embeddingModelIds: string[]
): boolean {
  let changed = false;
  const nextChat = pickDefaultChatModelId(chatModelIds, localDb.engineSettings.activeModelId);
  if (nextChat && nextChat !== localDb.engineSettings.activeModelId) {
    localDb.engineSettings.activeModelId = nextChat;
    changed = true;
  }
  const nextNomic = pickDefaultNomicModelId(
    embeddingModelIds,
    localDb.memoryEmbeddingConfig.embeddingModel
  );
  if (nextNomic && nextNomic !== localDb.memoryEmbeddingConfig.embeddingModel) {
    localDb.memoryEmbeddingConfig.embeddingModel = nextNomic;
    changed = true;
  }
  return changed;
}
