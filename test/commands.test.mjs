// The bot has no slash commands any more: the old /ci is deleted from each server, and nothing else is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { removeLegacyCommand } from '../src/commands.mjs';

function fakeRest(list) {
  const calls = [];
  return { calls, call: async (method, path) => { calls.push(`${method} ${path}`); return method === 'GET' ? list : null; } };
}

test('/ci is deleted from the server, other commands of the application are left alone', async () => {
  const rest = fakeRest([{ id: '11', name: 'relay' }, { id: '12', name: 'ci' }, { id: '13', name: 'other' }]);
  assert.equal(await removeLegacyCommand(rest, 'APP', 'G'), true);
  assert.deepEqual(rest.calls, ['GET /applications/APP/guilds/G/commands', 'DELETE /applications/APP/guilds/G/commands/12']);
});

test('nothing to delete: only the read', async () => {
  const rest = fakeRest([{ id: '11', name: 'relay' }]);
  assert.equal(await removeLegacyCommand(rest, 'APP', 'G'), false);
  assert.deepEqual(rest.calls, ['GET /applications/APP/guilds/G/commands']);
});

test('the bot never registers a command and has no EVE features left', () => {
  const files = ['cibot.mjs', ...fs.readdirSync('src').map((f) => `src/${f}`)];
  const code = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(code, /'(POST|PUT|PATCH)',\s*`?\/applications\//, 'no command is added, replaced or updated');
  assert.doesNotMatch(code, /evetech|zkillboard|EVE_BLACKLIST|character_id/i);
  assert.doesNotMatch(fs.readFileSync('README.md', 'utf8'), /evetech|zkillboard|EVE_BLACKLIST|EVE Online|corp ticker/i);
});
