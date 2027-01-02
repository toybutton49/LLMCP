// Convert stored chat images into llama.cpp multimodal message parts after context fitting.
import { VISION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { isChatImageId } from '../../src/utils/chatImages';
import { modelSupportsVision } from '../models/visionProjectors';
import { chatImageDataUrl } from '../vision/chatImageStore';

export function collectMessageImageIds(message: Record<string, unknown>): string[] {
  const ids: string[] = [];
  if (Array.isArray(message.imageIds)) {
    for (const value of message.imageIds) {
      if (isChatImageId(value) && !ids.includes(value)) ids.push(value);
    }
  }
  return ids.slice(0, VISION_DEFAULTS.maxImagesPerTurn);
}

export function conversationHasImages(messages: Array<Record<string, unknown>>): boolean {
  return messages.some((message) => collectMessageImageIds(message).length > 0);
}

export function assertVisionReady(modelId: string, messages: Array<Record<string, unknown>>): void {
  if (!conversationHasImages(messages)) return;
  if (!modelSupportsVision(modelId)) {
    throw new Error(
      'This chat model has no vision projector in the LLMCP models folder. Download the matching mmproj GGUF into the same folder as the chat model, then retry.'
    );
  }
}

export function hydrateVisionMessages(
  messages: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  return messages.map((message) => {
    const imageIds = collectMessageImageIds(message);
    const hydrated: Record<string, unknown> = { ...message };
    delete hydrated.imageIds;
    if (imageIds.length === 0) return hydrated;
    const text = typeof message.content === 'string' ? message.content : '';
    hydrated.content = [
      { type: 'text', text },
      ...imageIds.map((id) => ({
        type: 'image_url',
        image_url: { url: chatImageDataUrl(id) }
      }))
    ];
    return hydrated;
  });
}

export function imageTokenCount(message: { imageIds?: unknown }): number {
  const ids = Array.isArray(message.imageIds) ? message.imageIds.filter(isChatImageId) : [];
  return ids.length * VISION_DEFAULTS.imageTokenEstimate;
}
