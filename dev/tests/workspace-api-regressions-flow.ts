import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { LocalDatabaseSchema } from '../../server/db/localDatabase';

assert.ok(process.cwd().includes('llmcp-workspace-api-test-'));

const { ensureLocalDb, saveLocalDb } = await import('../../server/db/localDatabase');
const { registerWorkspaceRoutes } = await import('../../server/routes/workspaceRoutes');
const { octoVectorDb } = await import('../../src/utils/memory/octoVectorDatabase');

let db: LocalDatabaseSchema = ensureLocalDb();
assert.equal(db.sessions[0].webSearchEnabled, true, 'fresh workspaces enable web search');
for (const enabled of [false, true]) {
  db.sessions[0].webSearchEnabled = enabled;
  saveLocalDb(db);
  db = ensureLocalDb();
  assert.equal(db.sessions[0].webSearchEnabled, enabled, 'restarts preserve the web search choice');
}
delete db.sessions[0].webSearchEnabled;
saveLocalDb(db);
db = ensureLocalDb();
assert.equal(db.sessions[0].webSearchEnabled, true, 'legacy sessions default to web search on');
// Reset must only clear workspace records, never unrelated user files kept beside the database.
const userFilesDir = path.join(process.cwd(), '.local-data', 'user-files');
fs.mkdirSync(userFilesDir, { recursive: true });
fs.writeFileSync(path.join(userFilesDir, '.gitkeep'), '');
fs.writeFileSync(path.join(userFilesDir, 'sensitive-note.txt'), 'private user content');
const sessionId = db.sessions[0].id;
db.memories = [{
  id: 'reset-memory', key: 'Reset marker', fact: 'This fact must disappear after workspace reset.',
  category: 'project', isActive: true
}];
db.messagesBySession = {
  [sessionId]: [{
    id: 'reset-message', sessionId, role: 'user',
    content: 'This conversation record must disappear after workspace reset.'
  }]
};
saveLocalDb(db);
assert.equal(fs.existsSync(path.join(process.cwd(), '.local-data', 'llmcp-db.bak.json')), true);
octoVectorDb.syncFromStores({
  messagesBySession: db.messagesBySession,
  memories: db.memories,
  sessions: db.sessions
});
assert.ok(octoVectorDb.getAllRecords().some((record) => record.sourceKey === 'memory:reset-memory'));
assert.ok(octoVectorDb.getAllRecords().some((record) => record.sourceKey === `turn:${sessionId}:reset-message`));

const app = express();
registerWorkspaceRoutes(app, () => db, (next) => { db = next; }, 3000);
const layers: Array<{ route?: { path: string; stack: Array<{ handle: (req: object, res: object) => void }> } }> =
  app._router.stack;
const route = layers.find((layer) => layer.route?.path === '/api/local-db/reset')?.route;
assert.ok(route);
const response = {
  statusCode: 200,
  body: undefined as unknown,
  status(code: number) { this.statusCode = code; return this; },
  json(body: unknown) { this.body = body; }
};
route.stack[0].handle({}, response);

assert.equal(response.statusCode, 200);
assert.equal(db.memories.length, 0);
assert.ok(Object.values(db.messagesBySession).every((messages) => messages.length === 0));
assert.equal(fs.existsSync(path.join(process.cwd(), '.local-data', 'llmcp-db.bak.json')), false);
assert.equal(fs.existsSync(path.join(userFilesDir, '.gitkeep')), true);
assert.equal(fs.existsSync(path.join(userFilesDir, 'sensitive-note.txt')), true);
assert.equal(fs.readFileSync(path.join(userFilesDir, 'sensitive-note.txt'), 'utf8'), 'private user content');
const resetRecords = octoVectorDb.getAllRecords();
assert.equal(
  resetRecords.some((record) => record.sourceKey === `turn:${sessionId}:reset-message`),
  false,
  'workspace reset forgets conversation records from cleared chats'
);
assert.equal(
  resetRecords.some((record) => record.text.includes('This conversation record must disappear after workspace reset.')),
  false,
  'reset chat text must not remain on disk'
);
const resetDirective = resetRecords.find((record) => record.sourceKey === 'memory:reset-memory');
if (resetDirective) {
  assert.equal(resetDirective.sourceActive, false, 'a reset directive may stay stored only while inactive');
}
