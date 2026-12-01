import fs from 'node:fs';
import path from 'node:path';
import type { LocalDatabaseSchema } from './localDatabase';

interface SettingsDatabase {
  schemaVersion: 1;
  engineSettings: LocalDatabaseSchema['engineSettings'];
  memoryEmbeddingConfig: LocalDatabaseSchema['memoryEmbeddingConfig'];
  uiPreferences: Pick<LocalDatabaseSchema['uiState'], 'darkMode' | 'sidebarCollapsed'>;
}

let nextWriteId = 0;

export function getSettingsFilePath(dbFile: string): string {
  return `${dbFile}.settings.json`;
}

function assertRegularFileIfPresent(filename: string): void {
  try {
    if (!fs.lstatSync(filename).isFile()) {
      throw new Error(`Persistence target must be a regular file, not a directory or link: ${filename}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** A failed replacement leaves the previous file intact. Never fall back to truncating it. */
export function atomicWriteJsonFile(filename: string, value: unknown): void {
  const serialized = JSON.stringify(value, null, 2);
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  assertRegularFileIfPresent(filename);
  const temporary = `${filename}.${process.pid}.${Date.now()}.${++nextWriteId}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, serialized, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, filename);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    fs.rmSync(temporary, { force: true });
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readSettingsDatabase(dbFile: string): SettingsDatabase | null {
  const filename = getSettingsFilePath(dbFile);
  try {
    assertRegularFileIfPresent(filename);
    let text: string;
    try {
      text = fs.readFileSync(filename, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed) || parsed.schemaVersion !== 1 ||
        !isObject(parsed.engineSettings) || !isObject(parsed.memoryEmbeddingConfig) ||
        !isObject(parsed.uiPreferences) ||
        typeof parsed.uiPreferences.darkMode !== 'boolean' ||
        typeof parsed.uiPreferences.sidebarCollapsed !== 'boolean') {
      throw new Error('Unsupported or invalid settings database schema.');
    }
    return parsed as unknown as SettingsDatabase;
  } catch (error) {
    throw new Error(`Failed to load settings database: ${filename}; existing settings were not reset`, { cause: error });
  }
}

export function writeSettingsDatabase(dbFile: string, database: LocalDatabaseSchema): void {
  const settings: SettingsDatabase = {
    schemaVersion: 1,
    engineSettings: database.engineSettings,
    memoryEmbeddingConfig: database.memoryEmbeddingConfig,
    uiPreferences: {
      darkMode: database.uiState.darkMode,
      sidebarCollapsed: database.uiState.sidebarCollapsed
    }
  };
  atomicWriteJsonFile(getSettingsFilePath(dbFile), settings);
}
