import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_ENV, WORKSPACE_ROOT } from '../server/config/env';
import { MEMORY_EMBEDDING_DEFAULTS, RUNTIME_DEFAULTS } from '../src/data/runtimeDefaults';
import { VECTOR_DB_FILE_VERSION, validateVectorFileHeader, validateVectorRecord } from '../src/utils/memory/octoVectorSchema';

export interface VectorCleanupReport {
  filePath: string;
  records: number;
  applied: boolean;
  backupPath: string | null;
}

async function assertApplicationStopped(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1500);
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`Port ${port} is in use. Stop LLMCP before resetting vector memory.`));
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('Could not verify that LLMCP is stopped.'));
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (error.code === 'ECONNREFUSED') resolve();
      else reject(error);
    });
  });
}

export async function cleanVectorDatabase(options: {
  filePath?: string;
  apply?: boolean;
  port?: number;
} = {}): Promise<VectorCleanupReport> {
  const filePath = path.resolve(options.filePath || process.env.LLMCP_VECTOR_DB_PATH ||
    path.join(WORKSPACE_ROOT, path.dirname(APP_ENV.localDbPath), RUNTIME_DEFAULTS.vectorDbFileName));
  const raw = fs.readFileSync(filePath, 'utf8');
  const header = validateVectorFileHeader(JSON.parse(raw));
  if (header.version !== VECTOR_DB_FILE_VERSION) throw new Error('Upgrade the vector database with LLMCP before resetting it.');
  header.records.forEach(validateVectorRecord);
  const report: VectorCleanupReport = { filePath, records: header.records.length, applied: false, backupPath: null };
  if (!options.apply) return report;

  await assertApplicationStopped(options.port ?? APP_ENV.port);
  const backupPath = `${filePath}.${Date.now()}.${process.pid}.backup.json`;
  fs.writeFileSync(backupPath, raw, { flag: 'wx', mode: 0o600 });
  if (fs.readFileSync(filePath, 'utf8') !== raw) {
    throw new Error(`Vector database changed during cleanup. No reset was made; backup: ${backupPath}`);
  }
  const empty = {
    version: VECTOR_DB_FILE_VERSION,
    embeddingModel: null,
    dimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions,
    updatedAt: new Date().toISOString(),
    records: []
  };
  const temporaryPath = `${filePath}.${process.pid}.cleanup.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(empty), { flag: 'wx', mode: 0o600 });
  try {
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
  return { ...report, applied: true, backupPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const report = await cleanVectorDatabase({ apply: process.argv.includes('--apply') });
    console.log(`${report.applied ? 'Reset' : 'Preview'}: ${report.records} vector records in ${report.filePath}`);
    if (report.backupPath) console.log(`Backup: ${report.backupPath}`);
    else console.log('No files changed. Stop LLMCP, then pass --apply to reset vector memory only.');
  } catch (error) {
    console.error(`Vector cleanup aborted: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
