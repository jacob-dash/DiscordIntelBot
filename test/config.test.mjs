// Settings that used to be made with /ci now come from the environment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ids, sentinels, syncSentinels } from '../src/config.mjs';

test('id lists accept commas, spaces and junk between ids', () => {
  assert.deepEqual(ids('123456789012345678, 223456789012345678;x 12'), ['123456789012345678', '223456789012345678']);
  assert.deepEqual(ids(undefined), []);
});

test('scheduled probes are channel:hours pairs; bad ones are skipped', () => {
  assert.deepEqual(sentinels('123456789012345678:6, 223456789012345678:0.5,323456789012345678:0, 423456789012345678:999, nonsense, 523456789012345678'), new Map([
    ['123456789012345678', 6], ['223456789012345678', 0.5],
  ]));
  assert.deepEqual(sentinels(''), new Map());
});

test('the schedule follows the setting: new channels start at a random time, removed ones stop, timing is kept', () => {
  const stored = { 111111: { hours: 6, next: 50 }, 222222: { hours: 3, next: 70 } };
  const want = new Map([['111111', 12], ['333333', 4]]);
  const out = syncSentinels(stored, want, (id) => id !== '999999', 1000, () => 0.5);
  assert.deepEqual(out, { 111111: { hours: 12, next: 50 }, 333333: { hours: 4, next: 1000 + 4 * 3600000 * 0.5 } });
  assert.deepEqual(syncSentinels(out, new Map([['999999', 2]]), (id) => id !== '999999', 1000), {}, 'channels of another server are not scheduled here');
});
