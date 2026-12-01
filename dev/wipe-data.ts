import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RUNTIME_DEFAULTS } from '../src/data/runtimeDefaults';
import { TRACE_DEFAULTS } from '../src/data/traceDefaults';
import { getSettingsFilePath } from '../server/db/settingsStore';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIRECTORIES = new Set([
  '.local-data', '.test-data', 'test-data', 'testdata',
  '.playwright-cli', 'playwright-report', 'test-results'
]);
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', '.vite', '.vscode', '.idea']);
const PROTECTED_DIRECTORIES = new Set(['.git', 'node_modules']);
const ROOT_CONFIG_FILES = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'metadata.json']);
const MODEL_EXTENSIONS = ['.gguf', '.ggml', '.onnx', '.safetensors', '.pt', '.pth', '.ckpt'];
const EXPORT_PREFIXES = [
  'llmcp-local-db-', 'llmcp-encrypted-vault-', 'llmcp-chat-debug-',
  'llmcp-memories-', 'llmcp-runtime-logs-'
];

export interface WipeOptions {
  workspaceRoot?: string;
  env?: NodeJS.ProcessEnv;
  apply?: boolean;
}

export interface WipeReport {
  workspaceRoot: string;
  files: string[];
  removedDirectories: string[];
  preservedModels: string[];
  ports: number[];
  warnings: string[];
  applied: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function statIfPresent(filename: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function isWithin(directory: string, filename: string): boolean {
  const relative = path.relative(directory, filename);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function assertNoLinks(filename: string): void {
  let cursor = filename;
  while (true) {
    if (statIfPresent(cursor)?.isSymbolicLink()) {
      throw new Error(`Refusing to follow a symbolic link or junction: ${cursor}`);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return;
    cursor = parent;
  }
}

function isWorkspace(value: unknown): value is Record<string, unknown> {
  return isObject(value) && (
    (Array.isArray(value.sessions) && isObject(value.messagesBySession)) ||
    (Array.isArray(value.memories) && isObject(value.engineSettings))
  );
}

function isAppJson(value: unknown): boolean {
  if (isWorkspace(value)) return true;
  if (Array.isArray(value)) {
    return value.length > 0 && value.every((item) => isObject(item) && (
      (typeof item.key === 'string' && typeof item.fact === 'string' && typeof item.id === 'string') ||
      (typeof item.message === 'string' && typeof item.level === 'string' && typeof item.subsystem === 'string')
    ));
  }
  return isObject(value) && (
    (Array.isArray(value.records) && typeof value.dimensions === 'number' && typeof value.version === 'number') ||
    (isObject(value.engineSettings) && isObject(value.memoryEmbeddingConfig) && isObject(value.uiPreferences)) ||
    (typeof value.generation === 'string' && Array.isArray(value.traces)) ||
    value.encryptedVault === true || value.purpose === 'LLMCP Chat Session Debug Export'
  );
}

async function assertPortStopped(port: number, host: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(1500);
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`Stop LLMCP before wiping user data: port ${port} is in use.`));
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error(`Could not verify that LLMCP is stopped on ${host}:${port}.`));
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (['ECONNREFUSED', 'EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code ?? '')) resolve();
      else reject(error);
    });
  });
}

async function reserveStoppedPorts(ports: number[], bindHost?: string): Promise<net.Server[]> {
  const guards: net.Server[] = [];
  try {
    for (const port of ports) {
      const hosts = new Set(['127.0.0.1', '::1']);
      if (bindHost && net.isIP(bindHost) && bindHost !== '0.0.0.0' && bindHost !== '::') hosts.add(bindHost);
      await Promise.all([...hosts].map((host) => assertPortStopped(port, host)));
      for (const host of ['0.0.0.0', '::']) {
        const guard = net.createServer();
        const listening = await new Promise<boolean>((resolve, reject) => {
          guard.once('error', (error: NodeJS.ErrnoException) => {
            if (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL') resolve(false);
            else if (error.code === 'EADDRINUSE') reject(new Error(`Stop LLMCP before wiping user data: port ${port} is in use.`));
            else reject(error);
          });
          guard.listen({ port, host, ipv6Only: true, exclusive: true }, () => resolve(true));
        });
        if (listening) guards.push(guard);
      }
    }
    if (guards.length === 0) throw new Error('Could not verify that LLMCP is stopped.');
    return guards;
  } catch (error) {
    await closeGuards(guards);
    throw error;
  }
}

async function closeGuards(guards: net.Server[]): Promise<void> {
  await Promise.all(guards.map((guard) => new Promise<void>((resolve, reject) => {
    guard.close((error) => error ? reject(error) : resolve());
  })));
}

export async function wipeAppData(options: WipeOptions = {}): Promise<WipeReport> {
  const root = fs.realpathSync(options.workspaceRoot ?? PROJECT_ROOT);
  if (root === path.parse(root).root || root === os.homedir() ||
      !fs.statSync(root).isDirectory() ||
      !fs.existsSync(path.join(root, 'package.json')) || !fs.existsSync(path.join(root, 'server.ts'))) {
    throw new Error('The wipe root must be an LLMCP checkout, not a filesystem root or home directory.');
  }
  const env = options.env ?? process.env;
  const modelRoots = [
    path.resolve(root, RUNTIME_DEFAULTS.modelsDir),
    path.resolve(root, env.LLMCP_MODELS_DIR?.trim() || RUNTIME_DEFAULTS.modelsDir)
  ];
  for (const directory of [...modelRoots]) {
    if (fs.existsSync(directory)) modelRoots.push(fs.realpathSync(directory));
  }
  const files = new Map<string, fs.Stats>();
  const fileNames = new Map<string, string>();
  const targets = new Set<string>();
  const families = new Set<string>();
  const databases = new Set<string>();
  const directories: string[] = [];
  const preservedModels = new Set<string>();
  const warnings = new Set<string>();
  const ports = new Set<number>();
  const jsonCache = new Map<string, unknown>();

  function addPort(value: unknown): void {
    const text = typeof value === 'string' ? value.trim() : String(value);
    if (!text || [...text].some((char) => char < '0' || char > '9')) {
      throw new Error(`Invalid UI port: ${text}`);
    }
    const port = Number(text);
    if (!Number.isInteger(port) || port < RUNTIME_DEFAULTS.minPort || port > RUNTIME_DEFAULTS.maxPort) {
      throw new Error(`Invalid UI port: ${text}`);
    }
    ports.add(port);
  }
  addPort(env.PORT?.trim() || RUNTIME_DEFAULTS.uiPort);

  function isModel(filename: string): boolean {
    const lower = filename.toLowerCase();
    return modelRoots.some((directory) => isWithin(directory, filename)) ||
      filename.split(path.sep).some((part) => part.toLowerCase() === 'models') ||
      MODEL_EXTENSIONS.some((extension) => lower.endsWith(extension));
  }

  function assertDataPath(filename: string): void {
    if (filename === root || filename === path.parse(filename).root || filename === os.homedir() ||
        isModel(filename) || filename.split(path.sep).some((part) => PROTECTED_DIRECTORIES.has(part.toLowerCase())) ||
        (path.dirname(filename) === root && ROOT_CONFIG_FILES.has(path.basename(filename).toLowerCase()))) {
      throw new Error(`Refusing to wipe a protected path: ${filename}`);
    }
    assertNoLinks(filename);
  }

  function resolveDatabase(value: string): string {
    const filename = path.resolve(root, value);
    if (!isWithin(root, filename) || !filename.toLowerCase().endsWith('.json')) {
      throw new Error(`Database paths must be JSON files inside the workspace: ${filename}`);
    }
    assertDataPath(filename);
    return statIfPresent(filename) ? fs.realpathSync(filename) : filename;
  }

  function rememberFile(filename: string, stat: fs.Stats): string {
    const canonical = fs.realpathSync(filename);
    const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    const existing = fileNames.get(key);
    if (existing) return existing;
    fileNames.set(key, canonical);
    files.set(canonical, stat);
    return canonical;
  }

  function readJson(filename: string, required = false): unknown {
    if (jsonCache.has(filename)) return jsonCache.get(filename);
    assertDataPath(filename);
    const stat = statIfPresent(filename);
    if (!stat) return undefined;
    if (!stat.isFile()) throw new Error(`Expected a regular data file: ${filename}`);
    rememberFile(filename, stat);
    let value: unknown;
    try {
      value = JSON.parse(fs.readFileSync(filename, 'utf8'));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      if (required) throw new Error(`Cannot resolve database location from invalid JSON: ${filename}`, { cause: error });
      value = undefined;
    }
    jsonCache.set(filename, value);
    return value;
  }

  function registerDatabase(filename: string, active = false): void {
    assertDataPath(filename);
    if (databases.has(filename)) return;
    databases.add(filename);
    families.add(filename);
    families.add(`${filename.slice(0, -5)}.bak.json`);
    families.add(path.join(path.dirname(filename), RUNTIME_DEFAULTS.vectorDbFileName));
    families.add(path.join(path.dirname(filename), TRACE_DEFAULTS.fileName));
    for (const metadata of [filename, getSettingsFilePath(filename), `${filename}.location.json`]) {
      const location = metadata.endsWith('.location.json');
      const value = readJson(metadata, location);
      if (!isObject(value)) {
        if (statIfPresent(metadata)) {
          if (location) throw new Error(`Invalid database location file: ${metadata}`);
          warnings.add(`Could not read saved settings in ${metadata}; verify all LLMCP instances are stopped.`);
        }
        continue;
      }
      const settings = isObject(value.engineSettings) ? value.engineSettings : undefined;
      if (active && settings?.preferredLocalPort !== undefined) addPort(settings.preferredLocalPort);
      const selected = location ? value.databaseFilePath : settings?.databaseFilePath;
      if (location && (typeof selected !== 'string' || !selected.trim())) {
        throw new Error(`Invalid database location file: ${metadata}`);
      }
      if (typeof selected === 'string' && selected.trim()) registerDatabase(resolveDatabase(selected.trim()), active);
    }
  }

  registerDatabase(resolveDatabase(env.LOCAL_DB_PATH?.trim() || RUNTIME_DEFAULTS.localDbPath), true);
  registerDatabase(resolveDatabase(RUNTIME_DEFAULTS.localDbPath));
  registerDatabase(resolveDatabase('llmcp-db.json'));
  if (env.LLMCP_VECTOR_DB_PATH?.trim()) {
    const vectorFile = path.resolve(root, env.LLMCP_VECTOR_DB_PATH.trim());
    if (!vectorFile.toLowerCase().endsWith('.json')) throw new Error('The configured vector database must be a JSON file.');
    assertDataPath(vectorFile);
    families.add(vectorFile);
  }

  function namedArtifact(name: string): boolean {
    return ['llmcp-db.json', 'llmcp-db.bak.json', RUNTIME_DEFAULTS.vectorDbFileName, TRACE_DEFAULTS.fileName]
      .some((base) => name === base || name.startsWith(`${base}.`)) ||
      name.includes('.json.settings.json') || name.includes('.json.location.json') ||
      name.endsWith('.aes.json') || name.endsWith('.log') ||
      EXPORT_PREFIXES.some((prefix) => name.startsWith(prefix));
  }

  function scan(directory: string, purge: boolean): void {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      const name = entry.name.toLowerCase();
      if (name === '.gitkeep' || SKIP_DIRECTORIES.has(name)) continue;
      if (isModel(filename)) {
        preservedModels.add(filename);
        continue;
      }
      const dataDirectory = DATA_DIRECTORIES.has(name) ||
        name.startsWith('.ocr-') || name.startsWith('llmcp-router-');
      if (entry.isSymbolicLink()) {
        if (purge || dataDirectory || namedArtifact(name)) assertNoLinks(filename);
        continue;
      }
      if (entry.isDirectory()) {
        scan(filename, purge || dataDirectory);
        if (purge || dataDirectory) directories.push(filename);
      } else if (entry.isFile()) {
        if (directory === root && ROOT_CONFIG_FILES.has(name)) continue;
        const canonical = rememberFile(filename, fs.lstatSync(filename));
        if (purge || namedArtifact(name)) targets.add(canonical);
        if (purge || (!name.endsWith('.json') && !name.includes('.json.'))) continue;
        for (const suffix of ['.json.settings.json', '.json.location.json']) {
          const index = name.indexOf(suffix);
          if (index >= 0) registerDatabase(path.join(directory, entry.name.slice(0, index + '.json'.length)));
        }
        const value = readJson(filename, name.endsWith('.json.location.json'));
        if (isAppJson(value)) targets.add(canonical);
        if (isWorkspace(value)) registerDatabase(filename);
        if (name.endsWith('.json.location.json') && isObject(value)) {
          if (typeof value.databaseFilePath !== 'string' || !value.databaseFilePath.trim()) {
            throw new Error(`Invalid database location file: ${filename}`);
          }
          registerDatabase(resolveDatabase(value.databaseFilePath.trim()));
          registerDatabase(filename.slice(0, -'.location.json'.length));
        }
      }
    }
  }
  scan(root, false);

  for (const family of families) {
    assertDataPath(family);
    const directory = path.dirname(family);
    if (!statIfPresent(directory)) continue;
    const basename = path.basename(family).toLowerCase();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = entry.name.toLowerCase();
      if (name !== basename && !name.startsWith(`${basename}.`)) continue;
      const filename = path.join(directory, entry.name);
      if (isModel(filename)) continue;
      assertDataPath(filename);
      const stat = fs.lstatSync(filename);
      if (!stat.isFile()) throw new Error(`Expected a regular data file: ${filename}`);
      targets.add(rememberFile(filename, stat));
    }
  }
  const report: WipeReport = {
    workspaceRoot: root,
    files: [...targets].sort(),
    removedDirectories: [],
    preservedModels: [...preservedModels].sort(),
    ports: [...ports].sort((a, b) => a - b),
    warnings: [...warnings],
    applied: false
  };
  if (!options.apply) return report;

  const guards = await reserveStoppedPorts(report.ports, env.HOST?.trim());
  try {
    // Validate the entire plan before removing anything, including after the asynchronous port checks.
    for (const directory of directories) {
      assertDataPath(directory);
      if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Data directory changed during wipe planning: ${directory}`);
    }
    for (const filename of report.files) {
      assertDataPath(filename);
      const before = files.get(filename);
      const current = fs.lstatSync(filename);
      if (!before || !current.isFile() || before.ino !== current.ino || before.dev !== current.dev ||
          before.size !== current.size || before.mtimeMs !== current.mtimeMs) {
        throw new Error(`Data changed during wipe planning; nothing was removed: ${filename}`);
      }
    }
    for (const filename of report.files) fs.unlinkSync(filename);
    for (const directory of directories) {
      assertDataPath(directory);
      if (fs.readdirSync(directory).length === 0) {
        fs.rmdirSync(directory);
        report.removedDirectories.push(directory);
      }
    }
    report.applied = true;
    return report;
  } finally {
    await closeGuards(guards);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--apply' && args[0] !== '--help')) {
      throw new Error('Usage: npm run clean:data [-- --apply]');
    }
    if (args[0] === '--help') {
      console.log('Usage: npm run clean:data [-- --apply]\nPreview by default. --apply permanently deletes app user data without backups; models stay.');
    } else {
      const report = await wipeAppData({ apply: args[0] === '--apply' });
      console.log(`${report.applied ? 'Wiped' : 'Preview'}: ${report.files.length} user-data files for workspace ${report.workspaceRoot}`);
      for (const filename of report.files) console.log(`- ${filename}`);
      for (const warning of report.warnings) console.warn(`Warning: ${warning}`);
      console.log('Models are preserved. No backup is created.');
      console.log(report.applied
        ? 'Restart LLMCP and reload browser tabs for a fresh workspace.'
        : 'No files changed. Stop LLMCP, close its browser tabs, then pass --apply to wipe.');
    }
  } catch (error) {
    console.error(`Data wipe aborted: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
