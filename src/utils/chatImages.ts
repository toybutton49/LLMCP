// Shared chat-image identifiers and attachment records. Image bytes stay on the server.
import { VISION_DEFAULTS } from '../data/runtimeDefaults';

export interface ChatImageAttachment {
  id: string;
  mimeType: string;
  fileName: string;
  width: number;
  height: number;
}

function isHexChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 102);
}

export function isChatImageId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== VISION_DEFAULTS.imageIdChars) return false;
  for (let i = 0; i < value.length; i++) {
    if (!isHexChar(value.charCodeAt(i))) return false;
  }
  return true;
}

export function normalizeChatImageAttachments(raw: unknown): ChatImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const images: ChatImageAttachment[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (!isChatImageId(record.id) || seen.has(record.id)) continue;
    const mimeType = typeof record.mimeType === 'string' && record.mimeType.trim()
      ? record.mimeType.trim()
      : 'image/jpeg';
    const fileName = typeof record.fileName === 'string' && record.fileName.trim()
      ? record.fileName.trim().slice(0, 120)
      : 'image.jpg';
    const width = typeof record.width === 'number' && Number.isFinite(record.width) ? Math.max(1, Math.round(record.width)) : 1;
    const height = typeof record.height === 'number' && Number.isFinite(record.height) ? Math.max(1, Math.round(record.height)) : 1;
    seen.add(record.id);
    images.push({ id: record.id, mimeType, fileName, width, height });
    if (images.length >= VISION_DEFAULTS.maxImagesPerTurn) break;
  }
  return images;
}

export function chatImageUrl(id: string): string {
  return `/api/chat/images/${id}`;
}
