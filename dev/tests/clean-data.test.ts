import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanAllAppData } from '../../server/maintenance/clean-data';
import net from 'node:net';
import { cleanVectorDatabase } from '../../server/maintenance/clean-vector-db';
import { OctoVectorDatabase } from '../../src/utils/memory/octoVectorDatabase';
import { VECTOR_DB_FILE_VERSION } from '../../src/utils/memory/octoVectorSchema';

test('cleanAllAppData removes personal chats, prompts, vector DB, legacy data folders, and memories', (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-clean-data-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const localDataDir = path.join(sandbox, '.local-data');
  const legacyDataDir = path.join(localDataDir, 'legacy-folder');
  fs.mkdirSync(path.join(legacyDataDir, 'nested-folder'), { recursive: true });
  fs.writeFileSync(path.join(localDataDir, '.gitkeep'), '', 'utf-8');

  // Seed personal data across DB, backup, vector DB, leftover folders, and stray exports
  fs.writeFileSync(
    path.join(localDataDir, 'llmcp-db.json'),
    JSON.stringify({
      vaultMasterHash: 'hashed-secret',
      vaultLocked: true,
      sessions: [{ id: 'sess_private', title: 'Private Taxes', messageCount: 2 }],
      messagesBySession: {
        sess_private: [
          { id: 'm1', role: 'user', content: 'My SSN is secret' },
          { id: 'm2', role: 'assistant', content: 'Noted' }
        ]
      },
      ragDocuments: [{ id: 'rag1', title: 'Personal Contract', content: 'Private terms' }],
      vaultFiles: [{ id: 'vf1', name: 'tax.pdf', content: '2026 taxes' }],
      memories: [{ id: 'mem1', key: 'Address', fact: '123 Private Ln', isActive: true }],
      promptTemplates: [{ id: 'custom_prompt', name: 'Custom Prompt', systemPrompt: 'Secret instructions', defaultTemperature: 0.5 }]
    }),
    'utf-8'
  );
  fs.writeFileSync(path.join(localDataDir, 'llmcp-db.bak.json'), '{"backup":true}', 'utf-8');
  fs.writeFileSync(path.join(localDataDir, 'octo-vector-db.json'), '{"records":[{"id":"v1"}]}', 'utf-8');
  fs.writeFileSync(path.join(legacyDataDir, 'tax.pdf'), 'binary-data', 'utf-8');
  fs.writeFileSync(path.join(legacyDataDir, 'nested-folder', 'notes.txt'), 'private text', 'utf-8');
  fs.writeFileSync(path.join(sandbox, 'llmcp-chat-debug-export.json'), '{}', 'utf-8');
  fs.mkdirSync(path.join(sandbox, 'llmcp-router-123'), { recursive: true });

  const report = cleanAllAppData(sandbox);

  assert.equal(fs.existsSync(path.join(localDataDir, '.gitkeep')), true);
  assert.equal(fs.existsSync(legacyDataDir), false);
  assert.equal(fs.existsSync(path.join(localDataDir, 'llmcp-db.bak.json')), false);
  assert.equal(fs.existsSync(path.join(localDataDir, 'octo-vector-db.json')), false);
  assert.equal(fs.existsSync(path.join(sandbox, 'llmcp-chat-debug-export.json')), false);
  assert.equal(fs.existsSync(path.join(sandbox, 'llmcp-router-123')), false);
  assert.ok(report.removedFiles.includes('.local-data/octo-vector-db.json'));
  assert.ok(report.removedDirs.includes('.local-data/legacy-folder'));

  const resetDb = JSON.parse(fs.readFileSync(path.join(localDataDir, 'llmcp-db.json'), 'utf-8'));
  assert.equal(resetDb.vaultMasterHash, null);
  assert.equal(resetDb.vaultLocked, false);
  assert.equal('ragDocuments' in resetDb, false);
  assert.equal('vaultFiles' in resetDb, false);
  assert.deepEqual(resetDb.memories, []);
  assert.equal(resetDb.sessions.length, 1);
  assert.equal(resetDb.sessions[0].title, 'New Chat');
  assert.deepEqual(resetDb.messagesBySession[resetDb.sessions[0].id], []);
  assert.equal('promptTemplates' in resetDb, false);
});

test('vector-only cleanup previews, refuses a running app, and resets with an exact backup', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-vector-clean-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, 'vectors.json');
  const workspacePath = path.join(root, 'workspace.json');
  fs.writeFileSync(workspacePath, '{"keep":"workspace unchanged"}');
  const database = new OctoVectorDatabase({ filePath });
  database.embedAndWrite({ recordType: 'memory_directive', title: 'Cleanup fixture', text: 'A record to reset in an isolated test.' });
  database.persistToDisk();
  const original = fs.readFileSync(filePath, 'utf8');
  const preview = await cleanVectorDatabase({ filePath });
  assert.equal(preview.records, 1);
  assert.equal(preview.applied, false);
  assert.equal(fs.readFileSync(filePath, 'utf8'), original);
  const listener = net.createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await assert.rejects(cleanVectorDatabase({ filePath, apply: true, port: address.port }),
      (error: Error) => error.message.includes('Stop LLMCP'));
    assert.equal(fs.readFileSync(filePath, 'utf8'), original);
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
  const result = await cleanVectorDatabase({ filePath, apply: true, port: address.port });
  assert.ok(result.backupPath);
  assert.equal(fs.readFileSync(result.backupPath, 'utf8'), original);
  const reset = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.equal(reset.version, VECTOR_DB_FILE_VERSION, 'the reset file uses the current vector schema');
  assert.equal(reset.dimensions, 768);
  assert.deepEqual(reset.records, []);
  assert.equal(fs.readFileSync(workspacePath, 'utf8'), '{"keep":"workspace unchanged"}');
});

test('PowerShell vector cleanup previews by default and applies only after the app stops', { skip: process.platform !== 'win32' }, async (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-vector-ps1-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const filePath = path.join(sandbox, 'vectors.json');
  const database = new OctoVectorDatabase({ filePath });
  database.embedAndWrite({ recordType: 'memory_directive', title: 'Launcher fixture', text: 'Isolated vector cleanup.' });
  database.persistToDisk();
  const original = fs.readFileSync(filePath, 'utf8');
  const listener = net.createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const run = (...args: string[]) => spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve('scripts', 'clean-vectors.ps1'), ...args
  ], {
    cwd: sandbox,
    env: { ...process.env, LLMCP_VECTOR_DB_PATH: filePath, PORT: String(address.port) },
    encoding: 'utf8',
    timeout: 20000
  });
  try {
    const preview = run();
    assert.equal(preview.status, 0, preview.stderr);
    assert.ok(preview.stdout.includes('Preview: 1 vector records'));
    assert.equal(fs.readFileSync(filePath, 'utf8'), original);
    const blocked = run('-Apply');
    assert.notEqual(blocked.status, 0);
    assert.ok(blocked.stderr.includes('Stop LLMCP'));
    assert.equal(fs.readFileSync(filePath, 'utf8'), original);
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
  const applied = run('-Apply');
  assert.equal(applied.status, 0, applied.stderr);
  assert.ok(applied.stdout.includes('Reset: 1 vector records'));
  const backups = fs.readdirSync(sandbox).filter((name) => name.endsWith('.backup.json'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(sandbox, backups[0]), 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')).records, []);
});

test('clean-data PowerShell wrapper and maintenance module run cleanly from project root and scripts folder', () => {
  const ps1Path = path.resolve(process.cwd(), 'scripts', 'clean-data.ps1');
  assert.equal(fs.existsSync(ps1Path), true);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'clean-data.ps1')), false);
  const content = fs.readFileSync(ps1Path, 'utf-8');
  assert.ok(content.includes('Split-Path -Parent $PSScriptRoot'));
  assert.ok(content.includes('Push-Location -LiteralPath $projectRoot'));
  assert.ok(content.includes('server/maintenance/clean-data.ts'));
  assert.ok(content.includes('Dependencies are missing'));

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'llmcp-scripts-cwd-'));
  try {
    const scriptsDir = path.join(sandbox, 'scripts');
    const localDataDir = path.join(sandbox, '.local-data');
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.mkdirSync(localDataDir, { recursive: true });
    fs.writeFileSync(path.join(localDataDir, '.gitkeep'), '', 'utf-8');
    fs.writeFileSync(path.join(localDataDir, 'ephemeral.txt'), 'secret', 'utf-8');
    fs.writeFileSync(path.join(sandbox, 'package.json'), '{"name":"sandbox"}', 'utf-8');
    fs.writeFileSync(path.join(sandbox, 'server.ts'), '// stub', 'utf-8');

    if (process.platform === 'win32') {
      const ps1Copy = path.join(scriptsDir, 'clean-data.ps1');
      fs.copyFileSync(ps1Path, ps1Copy);
      const binDir = path.join(sandbox, 'node_modules', '.bin');
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(
        path.join(binDir, 'tsx.cmd'),
        '@echo off\r\necho WORKDIR=%CD%\r\necho ARGS=%*\r\nexit /b 0\r\n'
      );
      const psRun = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1Copy],
        { cwd: scriptsDir, encoding: 'utf-8', timeout: 15000 }
      );
      assert.equal(psRun.status, 0, psRun.stderr);
      assert.ok(psRun.stdout.includes(`WORKDIR=${sandbox}`));
      assert.ok(psRun.stdout.includes('ARGS=server/maintenance/clean-data.ts'));
    }

    const tsxCli = path.resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const cleanScriptModule = path.resolve(process.cwd(), 'server', 'maintenance', 'clean-data.ts');
    const res = spawnSync(
      process.execPath,
      [
        tsxCli,
        '-e',
        `import { cleanAllAppData } from ${JSON.stringify(cleanScriptModule)}; const r = cleanAllAppData(${JSON.stringify(sandbox)}); console.log(JSON.stringify(r));`
      ],
      { cwd: scriptsDir, encoding: 'utf-8', timeout: 20000 }
    );
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.existsSync(path.join(localDataDir, 'ephemeral.txt')), false);
    assert.equal(fs.existsSync(path.join(scriptsDir, 'models')), false);
    assert.equal(fs.existsSync(path.join(localDataDir, 'llmcp-db.json')), true);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
