// Local GGUF files that LLMCP may delete: only weights stored in the primary models folder.
import fs from 'node:fs';
import path from 'node:path';
import { ensureModelsDirectory } from '../config/env';
import { scanLocalFilesystemModels } from '../db/modelScanner';
import { resolveDiscoveredGgufFilePath } from '../db/ggufScanRoots';

export interface ManagedLibraryFile {
  fileName: string;
  modelId: string;
  role: 'chat' | 'embedding' | 'projector' | 'other';
  sizeBytes: number;
  quantization: string;
  managed: boolean;
  relativePath: string;
}

function isInsideDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function listManagedLibraryFiles(): ManagedLibraryFile[] {
  const modelsDir = ensureModelsDirectory();
  const scan = scanLocalFilesystemModels();
  const files: ManagedLibraryFile[] = [];
  const push = (
    file: { id: string; fileName: string; sizeBytes: number; quantization: string; relativePath: string; resolvedPath?: string },
    role: ManagedLibraryFile['role']
  ) => {
    const resolved = resolveDiscoveredGgufFilePath(file);
    files.push({
      fileName: file.fileName,
      modelId: file.id,
      role,
      sizeBytes: file.sizeBytes,
      quantization: file.quantization,
      managed: isInsideDirectory(modelsDir, resolved),
      relativePath: file.relativePath
    });
  };
  for (const file of scan.ggufFiles) push(file, 'chat');
  for (const file of scan.embeddingFiles) push(file, 'embedding');
  for (const file of scan.projectorFiles) push(file, 'projector');
  files.sort((left, right) => left.fileName.localeCompare(right.fileName));
  return files;
}

export function findManagedModelFile(fileName: string): { fileName: string; fullPath: string; modelId: string } | null {
  const clean = String(fileName || '').trim();
  if (!clean || clean.includes('..') || clean.includes('/') || clean.includes('\\')) return null;
  const modelsDir = ensureModelsDirectory();
  const match = listManagedLibraryFiles().find((file) => file.fileName === clean && file.managed);
  if (!match) return null;
  const scan = scanLocalFilesystemModels();
  const discovered = [...scan.ggufFiles, ...scan.embeddingFiles, ...scan.projectorFiles].find((file) => file.fileName === clean);
  if (!discovered) return null;
  const fullPath = resolveDiscoveredGgufFilePath(discovered);
  if (!isInsideDirectory(modelsDir, fullPath) || !fs.existsSync(fullPath)) return null;
  return { fileName: clean, fullPath, modelId: discovered.id };
}

export function deleteManagedModelFile(fileName: string): { fileName: string; modelId: string } {
  const match = findManagedModelFile(fileName);
  if (!match) {
    throw new Error('Only models stored in the LLMCP models folder can be deleted here.');
  }
  fs.unlinkSync(match.fullPath);
  const parent = path.dirname(match.fullPath);
  const modelsDir = ensureModelsDirectory();
  if (parent !== modelsDir && isInsideDirectory(modelsDir, parent)) {
    try {
      if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
    } catch {
      // Leave a non-empty or busy folder in place.
    }
  }
  return { fileName: match.fileName, modelId: match.modelId };
}
