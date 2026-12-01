import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveLlamaServerBinary } from '../../server/llamacpp/llamaCppTtl';

test('prefers the official llama command and invokes its serve subcommand', async () => {
  const probed: Array<{ command: string; args: string[] }> = [];
  const runtime = await resolveLlamaServerBinary(async (command, args) => {
    probed.push({ command, args });
  });

  assert.ok(runtime);
  const commandName = path.basename(runtime.bin).toLowerCase();
  const selectedCommand = commandName.endsWith('.exe') ? commandName.slice(0, -4) : commandName;
  assert.equal(selectedCommand, 'llama');
  assert.deepEqual(runtime.subcommand, ['serve']);
  assert.ok(probed.some(({ command, args }) => command === 'llama' && args[0] === 'version'));
});
