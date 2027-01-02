// GGUF discovery uses only the LLMCP models folder.
import fs from 'node:fs';
import path from 'node:path';
import { GGUF_SCAN_COPY } from '../../src/data/runtimeDefaults';
import { APP_ENV, ensureModelsDirectory, WORKSPACE_ROOT } from '../config/env';

export type GgufScanRootKind = 'primary';

export interface GgufScanRoot {
  kind: GgufScanRootKind;
  directory: string;
  realDirectory: string;
  label: string;
}

function isInsideDirectory(root: string, candidate: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidate);
  if (normalizedCandidate === normalizedRoot) return true;
  const relative = path.relative(normalizedRoot, normalizedCandidate);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function resolveRealPathWithin(realRoot: string, targetPath: string): string | null {
  try {
    const resolved = fs.realpathSync(targetPath);
    return isInsideDirectory(realRoot, resolved) ? resolved : null;
  } catch {
    return null;
  }
}

function realDirectoryIfPresent(directory: string): string | null {
  try {
    if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) return null;
    return fs.realpathSync(directory);
  } catch {
    return null;
  }
}

function formatRootLabel(directory: string): string {
  const resolved = path.resolve(directory);
  const relative = path.relative(WORKSPACE_ROOT, resolved).split(path.sep).join('/');
  if (!relative) return '.';
  if (relative.startsWith('..') || path.isAbsolute(relative)) return resolved.split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
}

export function normalizeExtraGgufScanRoots(_raw: unknown): string[] {
  return [];
}

export function validateExtraGgufScanRoots(raw: unknown): { roots: string[]; error?: string } {
  if (raw === undefined) return { roots: [] };
  if (!Array.isArray(raw) || raw.length > 0) {
    return { roots: [], error: 'Models must be stored in the LLMCP models folder.' };
  }
  return { roots: [] };
}

export function readPersistedExtraGgufScanRoots(): string[] {
  return [];
}

export function listGgufScanRoots(): GgufScanRoot[] {
  const directory = ensureModelsDirectory();
  const realDirectory = realDirectoryIfPresent(directory);
  if (!realDirectory) return [];
  return [{
    kind: 'primary',
    directory: path.resolve(directory),
    realDirectory,
    label: formatRootLabel(realDirectory)
  }];
}

export function describeGgufScanLocations(roots = listGgufScanRoots()): string {
  return roots[0]?.label || APP_ENV.modelsDir;
}

export function ggufScanCopyLabel(): string {
  return GGUF_SCAN_COPY.locationsLabel;
}

export function toDiscoveredModelPath(realFile: string): string {
  const relative = path.relative(WORKSPACE_ROOT, realFile).split(path.sep).join('/');
  if (!relative) return realFile.split(path.sep).join('/');
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return realFile.split(path.sep).join('/');
  }
  return relative.startsWith('.') ? relative : `./${relative}`;
}

export function resolveDiscoveredGgufFilePath(file: {
  resolvedPath?: string;
  relativePath: string;
}): string {
  if (file.resolvedPath && file.resolvedPath.trim()) return path.resolve(file.resolvedPath);
  if (path.isAbsolute(file.relativePath)) return path.resolve(file.relativePath);
  return path.resolve(WORKSPACE_ROOT, file.relativePath);
}
