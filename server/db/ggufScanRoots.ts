// Designated local GGUF scan roots: primary models dir, operator extras, then well-known libraries.
import fs from 'node:fs';
import path from 'node:path';
import { GGUF_SCAN_DEFAULTS, GGUF_SCAN_COPY, RUNTIME_DEFAULTS } from '../../src/data/runtimeDefaults';
import { APP_ENV, ensureModelsDirectory, resolveGgufLibraryHome, WORKSPACE_ROOT } from '../config/env';
import { readSettingsDatabase } from './settingsStore';

export type GgufScanRootKind = 'primary' | 'configured' | 'wellKnown';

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

export function normalizeExtraGgufScanRoots(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || trimmed.includes('\0') || trimmed.length > GGUF_SCAN_DEFAULTS.maxRootPathChars) continue;
    const resolved = path.resolve(trimmed);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(resolved);
    if (roots.length >= GGUF_SCAN_DEFAULTS.maxExtraRoots) break;
  }
  return roots;
}

export function validateExtraGgufScanRoots(raw: unknown): { roots: string[]; error?: string } {
  if (raw === undefined) return { roots: [] };
  if (!Array.isArray(raw)) {
    return { roots: [], error: 'extraGgufScanRoots must be an array of local folder paths.' };
  }
  if (raw.length > GGUF_SCAN_DEFAULTS.maxExtraRoots) {
    return { roots: [], error: `At most ${GGUF_SCAN_DEFAULTS.maxExtraRoots} extra GGUF folders can be saved.` };
  }
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string' || !entry.trim()) {
      return { roots: [], error: 'Each extra GGUF folder must be a non-empty local path.' };
    }
    const trimmed = entry.trim();
    if (trimmed.includes('\0') || trimmed.length > GGUF_SCAN_DEFAULTS.maxRootPathChars) {
      return { roots: [], error: 'An extra GGUF folder path is invalid or too long.' };
    }
    const resolved = path.resolve(trimmed);
    if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
      return { roots: [], error: `Extra GGUF path is not a folder: ${resolved}` };
    }
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(resolved);
  }
  return { roots };
}

function resolveCurrentWorkspaceDbFile(): string {
  const raw = (process.env.LOCAL_DB_PATH || APP_ENV.localDbPath || RUNTIME_DEFAULTS.localDbPath).trim();
  const candidate = path.isAbsolute(raw) ? raw : path.resolve(WORKSPACE_ROOT, raw);
  const locationFile = `${candidate}.location.json`;
  if (!fs.existsSync(locationFile)) return candidate;
  try {
    const location: unknown = JSON.parse(fs.readFileSync(locationFile, 'utf8'));
    const selected = location && typeof location === 'object' && 'databaseFilePath' in location
      ? (location as { databaseFilePath?: unknown }).databaseFilePath
      : undefined;
    if (typeof selected === 'string' && selected.trim()) {
      return path.resolve(WORKSPACE_ROOT, selected.trim());
    }
  } catch {
    // Keep the configured database path when the location file cannot be read.
  }
  return candidate;
}

export function readPersistedExtraGgufScanRoots(): string[] {
  const dbFile = resolveCurrentWorkspaceDbFile();
  try {
    const settings = readSettingsDatabase(dbFile);
    if (settings) return normalizeExtraGgufScanRoots(settings.engineSettings.extraGgufScanRoots);
  } catch {
    // A missing or unreadable settings sidecar must not fail model discovery.
  }
  try {
    if (!fs.existsSync(dbFile)) return [];
    const parsed: unknown = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !('engineSettings' in parsed)) return [];
    const engineSettings = (parsed as { engineSettings?: { extraGgufScanRoots?: unknown } }).engineSettings;
    return normalizeExtraGgufScanRoots(engineSettings?.extraGgufScanRoots);
  } catch {
    return [];
  }
}

function pushRoot(
  roots: GgufScanRoot[],
  seen: Set<string>,
  kind: GgufScanRootKind,
  directory: string
): void {
  const realDirectory = realDirectoryIfPresent(directory);
  if (!realDirectory) return;
  const key = realDirectory.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  roots.push({
    kind,
    directory: path.resolve(directory),
    realDirectory,
    label: formatRootLabel(realDirectory)
  });
}

export function listGgufScanRoots(extraRoots = readPersistedExtraGgufScanRoots()): GgufScanRoot[] {
  const roots: GgufScanRoot[] = [];
  const seen = new Set<string>();
  pushRoot(roots, seen, 'primary', ensureModelsDirectory());
  for (const extra of extraRoots) pushRoot(roots, seen, 'configured', extra);
  const home = resolveGgufLibraryHome();
  for (const segments of GGUF_SCAN_DEFAULTS.wellKnownRelativeRoots) {
    pushRoot(roots, seen, 'wellKnown', path.join(home, ...segments));
  }
  return roots;
}

export function describeGgufScanLocations(roots = listGgufScanRoots()): string {
  const labels = roots.map((root) => root.label);
  if (labels.length === 0) return APP_ENV.modelsDir;
  if (labels.length === 1) return labels[0];
  return `${labels[0]} and ${labels.slice(1).join(', ')}`;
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
