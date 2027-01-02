// Pair a chat GGUF with a multimodal projector stored in the same models folder.
import path from 'node:path';
import { scanLocalFilesystemModels, type DiscoveredGgufFile } from '../db/modelScanner';
import { resolveDiscoveredGgufFilePath } from '../db/ggufScanRoots';
import { getModelComparisonStem } from '../../src/utils/modelIdResolver';

function directoryOf(file: DiscoveredGgufFile): string {
  return path.dirname(resolveDiscoveredGgufFilePath(file)).toLowerCase();
}

function nameScore(chat: DiscoveredGgufFile, projector: DiscoveredGgufFile): number {
  const chatStem = getModelComparisonStem(chat.id);
  const projectorName = projector.fileName.toLowerCase();
  if (chatStem && projectorName.includes(chatStem)) return 2;
  const chatName = chat.fileName.toLowerCase();
  const marker = chatName.endsWith('.gguf') ? chatName.slice(0, -5) : chatName;
  if (marker && projectorName.includes(marker)) return 2;
  return 1;
}

function pickBestNamedProjector(
  chat: DiscoveredGgufFile,
  projectors: DiscoveredGgufFile[]
): DiscoveredGgufFile | null {
  const named = projectors.filter((file) => nameScore(chat, file) >= 2);
  if (named.length === 0) return null;
  if (named.length === 1) return named[0];
  return [...named].sort((left, right) => nameScore(chat, right) - nameScore(chat, left) || left.fileName.localeCompare(right.fileName))[0];
}

export function pairVisionProjector(
  chat: DiscoveredGgufFile,
  projectors: DiscoveredGgufFile[],
  chatModels: DiscoveredGgufFile[] = scanLocalFilesystemModels().ggufFiles
): DiscoveredGgufFile | null {
  const folder = directoryOf(chat);
  const sameFolder = projectors.filter((file) => directoryOf(file) === folder);
  const namedInFolder = pickBestNamedProjector(chat, sameFolder);
  if (namedInFolder) return namedInFolder;
  // A generic mmproj name is safe only when this folder holds one chat model and one projector.
  if (sameFolder.length === 1) {
    const chatsInFolder = chatModels.filter((file) => directoryOf(file) === folder);
    if (chatsInFolder.length === 1) return sameFolder[0];
  }
  const named = projectors.filter((file) => nameScore(chat, file) >= 2);
  return named.length === 1 ? named[0] : null;
}

export function resolveVisionProjectorForModel(modelId: string): {
  chat: DiscoveredGgufFile;
  projector: DiscoveredGgufFile;
  projectorPath: string;
} | null {
  const scan = scanLocalFilesystemModels();
  const chat = scan.ggufFiles.find((file) => file.id === modelId)
    || scan.ggufFiles.find((file) => getModelComparisonStem(file.id) === getModelComparisonStem(modelId));
  if (!chat) return null;
  const projector = pairVisionProjector(chat, scan.projectorFiles, scan.ggufFiles);
  if (!projector) return null;
  return { chat, projector, projectorPath: resolveDiscoveredGgufFilePath(projector) };
}

export function modelSupportsVision(modelId: string): boolean {
  return resolveVisionProjectorForModel(modelId) !== null;
}
