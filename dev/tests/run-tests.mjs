import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--live')) {
  console.error('Usage: node dev/tests/run-tests.mjs [--live]');
  process.exit(1);
}
const live = args[0] === '--live';
const liveTests = new Set(['live-system.test.ts', 'memory-pipeline.test.ts', 'tts-live.test.ts']);
const testsDir = path.join(root, 'dev', 'tests');
const files = fs.readdirSync(testsDir)
  .filter((name) => name.endsWith('.test.ts') && liveTests.has(name) === live)
  .map((name) => path.join('dev', 'tests', name));
if (files.length === 0 || (live && files.length !== liveTests.size)) {
  console.error(live ? 'One or more live test files are missing.' : 'No test files were found.');
  process.exit(1);
}

const dataDir = path.join(root, '.test-data');
const dataDirExisted = fs.existsSync(dataDir);
fs.mkdirSync(dataDir, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(dataDir, 'test-run-'));

const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const env = {
  ...process.env,
  LOCAL_DB_PATH: path.relative(root, path.join(sandbox, 'llmcp-db.json')).split('\\').join('/'),
  LLMCP_VECTOR_DB_PATH: path.join(sandbox, 'octo-vector-db.json')
};
if (!live) {
  env.LLMCP_MODELS_DIR = path.join(sandbox, 'models');
  const libraryHome = path.join(sandbox, 'gguf-home');
  fs.mkdirSync(libraryHome, { recursive: true });
  env.LLMCP_GGUF_LIBRARY_HOME = libraryHome;
  // Offline runs use a canned stdio MCP server instead of live DDGS metasearch.
  env.LLMCP_DDGS_COMMAND = JSON.stringify([process.execPath, path.join(testsDir, 'fixtures', 'fake-ddgs-mcp.mjs')]);
}
try {
  const result = spawnSync(process.execPath, [tsx, '--test', `--test-concurrency=${live ? 1 : 2}`, ...files], {
    cwd: root,
    stdio: 'inherit',
    env
  });
  if (result.error) console.error('Unable to run tests:', result.error);
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
  if (!dataDirExisted && fs.existsSync(dataDir) && fs.readdirSync(dataDir).length === 0) {
    try {
      fs.rmdirSync(dataDir);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
    }
  }
}
