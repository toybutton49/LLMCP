import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compactEvictedContext } from '../../src/utils/promptAndMutations';
import { AUXILIARY_SERVER_DEFAULTS, CONTEXT_SUMMARY_DEFAULTS } from '../../src/data/runtimeDefaults';
import { APP_ENV } from '../../server/config/env';

function prefixSnippetLength(summary: string, roleTag: string): number {
  const marker = `[${roleTag}]: `;
  const start = summary.indexOf(marker);
  if (start < 0) return 0;
  const from = start + marker.length;
  const nextBreak = summary.indexOf('\n', from);
  const snippet = nextBreak < 0 ? summary.slice(from) : summary.slice(from, nextBreak);
  return snippet.length;
}

test('compactEvictedContext keeps trailing user facts that prefix truncation would drop', () => {
  const userFact = 'The secret project codename is BLUE HARBOR.';
  const userTurn =
    'Please remember these project constraints for the offline workbench. ' +
    'We use TypeScript everywhere in the local portal. ' +
    'The database is SQLite stored beside the workspace. ' +
    'Never send telemetry off the machine during a chat turn. ' +
    'Keep the Nomic embedder on CPU so the 8 GB card stays free. ' +
    userFact;
  const assistantTurn =
    'Acknowledged. I will keep the workbench local, store records in SQLite, ' +
    'and avoid any outbound telemetry while we continue the implementation notes. ' +
    'The next step is to wire the remaining settings and confirm the loopback port.';

  const summary = compactEvictedContext(
    [
      { role: 'user', content: userTurn },
      { role: 'assistant', content: assistantTurn },
      { role: 'user', content: 'Also pin the UI to port 3000 for this session.' },
      { role: 'assistant', content: 'Port 3000 is noted for the local UI bind.' }
    ],
    600
  );

  const oldPerTurnCap = Math.min(200, Math.max(60, Math.floor(600 / 4)));
  const oldUserSnippet = userTurn.slice(0, oldPerTurnCap);
  assert.equal(
    oldUserSnippet.includes('BLUE HARBOR'),
    false,
    'Prefix truncation of the old per-turn cap would drop the trailing user fact'
  );
  assert.ok(summary.includes('BLUE HARBOR'), 'Trailing user fact must survive compaction');
  assert.ok(summary.includes('[Turn 1 User]'));
  assert.ok(summary.includes('[Turn 2 Assistant]'));
  assert.ok(summary.length <= 600, 'Summary must stay inside the requested character budget');
});

test('compactEvictedContext keeps user turns more completely than assistant turns', () => {
  const userTurn =
    'User constraint alpha stays first. Middle detail about the SQLite schema remains useful. ' +
    'Final user requirement is keep CUID memory records.';
  const assistantTurn =
    'Assistant preamble starts the long reply. Extra synthesis repeats the same plan in more words. ' +
    'Assistant closing note says the plan is ready.';

  const summary = compactEvictedContext(
    [
      { role: 'user', content: userTurn },
      { role: 'assistant', content: assistantTurn }
    ],
    CONTEXT_SUMMARY_DEFAULTS.maxSummaryChars
  );

  assert.ok(summary.includes('User constraint alpha stays first.'));
  assert.ok(summary.includes('Final user requirement is keep CUID memory records.'));
  assert.ok(
    prefixSnippetLength(summary, 'Turn 1 User') > prefixSnippetLength(summary, 'Turn 2 Assistant'),
    'User turns should retain more characters than assistant turns of similar length'
  );
  assert.ok(summary.length <= CONTEXT_SUMMARY_DEFAULTS.maxSummaryChars);
});

test('compactEvictedContext respects the centralized default budget and stays deterministic', () => {
  const turns = [];
  for (let i = 0; i < 12; i++) {
    turns.push({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content:
        `Turn ${i + 1} opens with a stable fact about local GGUF chat. ` +
        `Filler sentence ${i + 1} adds extra wording that should be compacted. ` +
        `Turn ${i + 1} closes with continuity marker ZX${i + 1}.`
    });
  }

  const first = compactEvictedContext(turns);
  const second = compactEvictedContext(turns);
  assert.equal(first, second, 'Compaction must be deterministic');
  assert.ok(first.length <= CONTEXT_SUMMARY_DEFAULTS.maxSummaryChars);
  assert.ok(CONTEXT_SUMMARY_DEFAULTS.maxSummaryChars > 900);
  assert.ok(first.includes('[Turn 1 User]'));
  assert.ok(first.includes('ZX1'), 'First user continuity marker should survive');
});

test('default embedding idle keeps the CPU Nomic server warm and embeddingRetrieval uses APP_ENV', () => {
  assert.ok(AUXILIARY_SERVER_DEFAULTS.embeddingIdleMs > 0, 'Default embedding idle must be greater than 0');
  assert.equal(AUXILIARY_SERVER_DEFAULTS.embeddingIdleMs, 120000);

  const envSource = fs.readFileSync(path.join(process.cwd(), 'server', 'config', 'env.ts'), 'utf-8');
  assert.ok(envSource.includes('EMBEDDING_IDLE_MS'), 'Env override for embedding idle must remain');
  assert.ok(envSource.includes('AUXILIARY_SERVER_DEFAULTS.embeddingIdleMs'));

  if (!process.env.EMBEDDING_IDLE_MS || !process.env.EMBEDDING_IDLE_MS.trim()) {
    assert.equal(APP_ENV.embeddingIdleMs, AUXILIARY_SERVER_DEFAULTS.embeddingIdleMs);
    assert.ok(APP_ENV.embeddingIdleMs > 0);
  }

  const retrievalSource = fs.readFileSync(
    path.join(process.cwd(), 'server', 'llamacpp', 'embeddingRetrieval.ts'),
    'utf-8'
  );
  assert.ok(
    retrievalSource.includes('APP_ENV.embeddingIdleMs'),
    'embeddingRetrieval must use APP_ENV.embeddingIdleMs'
  );
});
