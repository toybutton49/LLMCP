// Local Filesystem GGUF Model Scanner across designated local library roots.
import fs from 'fs';
import path from 'path';
import { GGUF_SCAN_DEFAULTS } from '../../src/data/runtimeDefaults';
import { deduplicateExactModelIds, isAuxiliaryOrEmbeddingModel, isEmbeddingModelId, isNomicEmbeddingModel } from '../../src/utils/modelIdResolver';
import { APP_ENV } from '../config/env';
import { assertNotLfsPointer, classifyGgufRole, isGgufFileBusy, readGgufMetadata } from './ggufMetadata';
import {
  describeGgufScanLocations,
  listGgufScanRoots,
  resolveRealPathWithin,
  toDiscoveredModelPath,
  type GgufScanRoot
} from './ggufScanRoots';
import { serverLogger } from '../config/logger';

export interface DiscoveredGgufFile {
  id: string;
  fileName: string;
  relativePath: string;
  resolvedPath?: string;
  sizeBytes: number;
  quantization: string;
}

export interface GgufFilenameCollision {
  fileName: string;
  keptPath: string;
  skippedPath: string;
}

/**
 * Scans the configured models directory and additional designated local GGUF
 * folders for chat weights, while separately indexing Octo Heart embedding models.
 */
export function scanLocalFilesystemModels(): {
  ggufModels: string[];
  chatIds: string[];
  nonChatIds: string[];
  ggufFiles: DiscoveredGgufFile[];
  embeddingModels: string[];
  embeddingFiles: DiscoveredGgufFile[];
  projectorFiles: DiscoveredGgufFile[];
  octoHeartModel: string | null;
  modelsDirectory: string;
  scannedFolders: string[];
  scanLocations: string;
  filenameCollisions: GgufFilenameCollision[];
  rejectedFiles: Array<{ fileName: string; relativePath: string; error: string }>;
} {
  const rawDiskModels: string[] = [];
  const chatIds: string[] = [];
  const nonChatIds: string[] = [];
  const ggufFiles: DiscoveredGgufFile[] = [];
  const embeddingFiles: DiscoveredGgufFile[] = [];
  const projectorFiles: DiscoveredGgufFile[] = [];
  const rejectedFiles: Array<{ fileName: string; relativePath: string; error: string }> = [];
  const filenameCollisions: GgufFilenameCollision[] = [];
  const seenFileNames = new Map<string, string>();
  const scanRoots = listGgufScanRoots();

  const floatQuantTags = ['f16', 'bf16', 'fp16', 'f32'];
  // Parses quant tags such as Q4_K_M, Q8_0, IQ4_XS and F16 from a filename, without a fixed tag list.
  const isQuantStartToken = (part: string): boolean => {
    const lower = part.toLowerCase();
    if (floatQuantTags.includes(lower)) return true;
    const digitsFrom = lower.startsWith('iq') ? 2 : lower.startsWith('q') ? 1 : 0;
    if (digitsFrom === 0 || lower.length <= digitsFrom) return false;
    const first = lower.charCodeAt(digitsFrom);
    return first >= 48 && first <= 57;
  };
  const extractQuantTag = (name: string): string => {
    const parts = name.replaceAll('_', '-').replaceAll('.', '-').split('-');
    const start = parts.findIndex(isQuantStartToken);
    if (start < 0) return 'GGUF';
    const tagParts = [parts[start]];
    for (let i = start + 1; i < parts.length && parts[i].length <= 2; i++) tagParts.push(parts[i]);
    return tagParts.join('_').toUpperCase();
  };

  const scanRoot = (root: GgufScanRoot) => {
    const visitedRealDirs = new Set<string>();

    const scanDirRecursive = (dirPath: string, depth: number) => {
      if (depth > GGUF_SCAN_DEFAULTS.maxDepth || !fs.existsSync(dirPath)) return;
      const realDir = resolveRealPathWithin(root.realDirectory, dirPath);
      if (!realDir || visitedRealDirs.has(realDir)) return;
      visitedRealDirs.add(realDir);

      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(realDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const ent of entries) {
        const fullPath = path.join(realDir, ent.name);
        const isGgufCandidate = ent.name.toLowerCase().endsWith('.gguf');
        if (isGgufCandidate && (ent.isFile() || ent.isSymbolicLink())) {
          const realFile = resolveRealPathWithin(root.realDirectory, fullPath);
          if (!realFile) continue;
          let fileStat: fs.Stats;
          try {
            fileStat = fs.statSync(realFile);
          } catch {
            continue;
          }
          if (!fileStat.isFile()) continue;
          const metadata = readGgufMetadata(realFile);
          const locked = !metadata && isGgufFileBusy(realFile) && fileStat.size > 64;
          if (!metadata && !locked) {
            let error = 'Invalid or unreadable GGUF header. Restore the complete model weights and scan again.';
            try {
              assertNotLfsPointer(realFile);
            } catch (cause) {
              error = cause instanceof Error ? cause.message : String(cause);
            }
            rejectedFiles.push({ fileName: ent.name, relativePath: toDiscoveredModelPath(realFile), error });
            serverLogger.warn('storage', `Ignoring model "${ent.name}": ${error}`);
            continue;
          }

          const lowerName = ent.name.toLowerCase();
          const keptPath = seenFileNames.get(lowerName);
          if (keptPath) {
            filenameCollisions.push({
              fileName: ent.name,
              keptPath,
              skippedPath: toDiscoveredModelPath(realFile)
            });
            continue;
          }
          seenFileNames.set(lowerName, toDiscoveredModelPath(realFile));

          const baseFile = ent.name.slice(0, -5);
          const sizeBytes = fileStat.size;
          const entryRecord: DiscoveredGgufFile = {
            id: baseFile,
            fileName: ent.name,
            relativePath: toDiscoveredModelPath(realFile),
            resolvedPath: realFile,
            sizeBytes,
            quantization: extractQuantTag(baseFile)
          };

          // Filenames supplement valid GGUF metadata when it does not declare a role.
          const role = locked
            ? (ent.name.toLowerCase().includes('mmproj')
              ? 'projector'
              : isEmbeddingModelId(baseFile) || isNomicEmbeddingModel(baseFile)
                ? 'embedding'
                : 'chat')
            : classifyGgufRole(realFile);
          if (role === 'projector') {
            nonChatIds.push(baseFile);
            projectorFiles.push(entryRecord);
          } else if (role === 'embedding') {
            nonChatIds.push(baseFile);
            embeddingFiles.push(entryRecord);
          } else if (!isAuxiliaryOrEmbeddingModel(baseFile) && (role === 'chat' || role === null)) {
            chatIds.push(baseFile);
            rawDiskModels.push(baseFile);
            ggufFiles.push(entryRecord);
          } else {
            nonChatIds.push(baseFile);
            if (isEmbeddingModelId(baseFile)) embeddingFiles.push(entryRecord);
          }
        } else if (ent.isDirectory() && !ent.name.startsWith('.')) {
          scanDirRecursive(fullPath, depth + 1);
        }
      }
    };

    try {
      scanDirRecursive(root.directory, 0);
    } catch {
      // Missing or unreadable extra roots are normal and must not fail the scan.
    }
  };

  for (const root of scanRoots) scanRoot(root);

  embeddingFiles.sort((a, b) => a.fileName.localeCompare(b.fileName));
  projectorFiles.sort((a, b) => a.fileName.localeCompare(b.fileName));

  const deduped = deduplicateExactModelIds(rawDiskModels, () => false);
  const embeddingModels = embeddingFiles.map((f) => f.fileName);
  const preferredHeart = embeddingFiles.find((file) => isNomicEmbeddingModel(file.fileName)) || null;
  const scannedFolders = scanRoots.map((root) => root.label);

  return {
    ggufModels: deduped,
    chatIds,
    nonChatIds,
    ggufFiles,
    embeddingModels,
    embeddingFiles,
    projectorFiles,
    octoHeartModel: preferredHeart ? preferredHeart.fileName : null,
    modelsDirectory: APP_ENV.modelsDir,
    scannedFolders,
    scanLocations: describeGgufScanLocations(scanRoots),
    filenameCollisions,
    rejectedFiles
  };
}
