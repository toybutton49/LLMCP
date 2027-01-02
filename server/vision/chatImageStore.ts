// Store resized chat images locally so workspace JSON stays small and auditable.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { VISION_DEFAULTS } from '../../src/data/runtimeDefaults';
import { isChatImageId, type ChatImageAttachment } from '../../src/utils/chatImages';
import { APP_ENV, WORKSPACE_ROOT } from '../config/env';

const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);
const GENERIC_MIME = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

function mimeFromFileName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return '';
}

function resolveUploadMime(mimeType: string, fileName: string): string {
  if (ALLOWED_MIME.has(mimeType)) return mimeType;
  if (GENERIC_MIME.has(mimeType)) return mimeFromFileName(fileName) || 'image/jpeg';
  return '';
}

function localDataDirectory(): string {
  const dbPath = APP_ENV.localDbPath.trim() || '.local-data/llmcp-db.json';
  const resolved = path.isAbsolute(dbPath) ? dbPath : path.resolve(WORKSPACE_ROOT, dbPath);
  return path.dirname(resolved);
}

export function chatImagesDirectory(): string {
  const directory = path.join(localDataDirectory(), 'chat-images');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function imageFilePath(id: string): string {
  return path.join(chatImagesDirectory(), `${id}.jpg`);
}

function metaFilePath(id: string): string {
  return path.join(chatImagesDirectory(), `${id}.json`);
}

function decodeBase64Payload(raw: string): Buffer {
  const trimmed = raw.trim();
  const comma = trimmed.indexOf(',');
  const payload = trimmed.startsWith('data:') && comma >= 0 ? trimmed.slice(comma + 1) : trimmed;
  if (!payload) throw new Error('The image payload is empty.');
  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) throw new Error('The image payload could not be decoded.');
  if (buffer.length > VISION_DEFAULTS.maxUploadBytes) {
    throw new Error(`Images must be ${Math.round(VISION_DEFAULTS.maxUploadBytes / (1024 * 1024))} MB or smaller.`);
  }
  return buffer;
}

export async function saveChatImage(input: {
  fileName?: unknown;
  mimeType?: unknown;
  dataBase64?: unknown;
}): Promise<ChatImageAttachment> {
  const fileName = String(input.fileName || 'image.jpg').trim().slice(0, 120) || 'image.jpg';
  const mimeType = resolveUploadMime(String(input.mimeType || '').trim().toLowerCase(), fileName);
  if (!mimeType) {
    throw new Error('Attach a JPEG, PNG, WebP, or GIF image.');
  }
  if (typeof input.dataBase64 !== 'string') throw new Error('The image payload is missing.');
  const source = decodeBase64Payload(input.dataBase64);
  const resized = await sharp(source, { failOn: 'truncated', animated: false })
    .rotate()
    .resize({
      width: VISION_DEFAULTS.maxEdgePx,
      height: VISION_DEFAULTS.maxEdgePx,
      fit: 'inside',
      withoutEnlargement: true
    })
    .jpeg({ quality: VISION_DEFAULTS.jpegQuality })
    .toBuffer({ resolveWithObject: true });
  const id = randomBytes(VISION_DEFAULTS.imageIdChars / 2).toString('hex');
  const record: ChatImageAttachment = {
    id,
    mimeType: 'image/jpeg',
    fileName,
    width: resized.info.width,
    height: resized.info.height
  };
  fs.writeFileSync(imageFilePath(id), resized.data);
  fs.writeFileSync(metaFilePath(id), JSON.stringify(record));
  return record;
}

export function readChatImage(id: string): { record: ChatImageAttachment; bytes: Buffer } | null {
  if (!isChatImageId(id)) return null;
  const filePath = imageFilePath(id);
  const metaPath = metaFilePath(id);
  if (!fs.existsSync(filePath) || !fs.existsSync(metaPath)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as ChatImageAttachment;
    if (!isChatImageId(record.id) || record.id !== id) return null;
    return { record, bytes: fs.readFileSync(filePath) };
  } catch {
    return null;
  }
}

export function chatImageDataUrl(id: string): string {
  const stored = readChatImage(id);
  if (!stored) throw new Error('An attached image is missing from local storage. Attach it again and retry.');
  return `data:image/jpeg;base64,${stored.bytes.toString('base64')}`;
}
