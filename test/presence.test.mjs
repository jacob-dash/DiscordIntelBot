// Session watch: a program-held session against a person's, restarts, and the bot's own restarts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../src/presence.mjs';

const H = 3600000, MIN = 60000;

test('a session that never goes idle is reported once; a person who steps away is not', () => {
  const s = new Sessions(null, { now: 0 });
  s.see('relay', { desktop: 'online' }, 0);
  s.see('person', { desktop: 'online' }, 0);
  for (let t = 1; t <= 13; t++) { // the person goes idle and comes back every hour
    assert.deepEqual(s.see('person', { desktop: 'idle' }, t * H - 10 * MIN), { idle: true });
    s.see('person', { desktop: 'online' }, t * H);
  }
  assert.deepEqual(s.due(12 * H, 11 * H), []);
  assert.deepEqual(s.due(12 * H, 12 * H + 1).map((r) => [r.uid, r.platform]), [['relay', 'desktop']]);
  assert.deepEqual(s.due(12 * H, 13 * H), [], 'not reported twice');
});

test('a restart of the relay (seconds offline) keeps the streak and is counted; a real break ends it', () => {
  const s = new Sessions(null, { now: 0 });
  s.see('relay', { desktop: 'online' }, 0);
  s.see('relay', {}, 4 * H);
  s.see('relay', { desktop: 'online' }, 4 * H + 8000);
  const [row] = s.due(12 * H, 12 * H + 1);
  assert.equal(row.blips, 1);
  assert.ok(row.ms > 12 * H);
  s.see('relay', {}, 13 * H);
  s.see('relay', { desktop: 'online' }, 14 * H); // an hour away: a new streak
  assert.deepEqual(s.due(12 * H, 20 * H), []);
  assert.equal(s.due(12 * H, 26 * H + 1).length, 1, 'the new streak is reported again when it is long enough');
  assert.equal(s.get('relay').best.ms, 13 * H);
});

test('the owner going idle or to their phone does not hide the program session next to it', () => {
  const s = new Sessions(null, { now: 0 });
  s.see('leaker', { desktop: 'online', mobile: 'online' }, 0);
  s.see('leaker', { desktop: 'online' }, 2 * H);
  s.see('leaker', { desktop: 'online', mobile: 'idle' }, 5 * H);
  assert.equal(s.due(12 * H, 12 * H + 1).length, 1);
});

test('phone sessions are never reported, and web active beside an idle desktop is a second session', () => {
  const s = new Sessions(null, { now: 0 });
  s.see('phone', { mobile: 'online' }, 0);
  assert.deepEqual(s.due(H, 100 * H), []);
  assert.deepEqual(s.see('two', { desktop: 'idle', web: 'online' }, 0), { split: true });
  assert.deepEqual(s.see('two', { desktop: 'idle', web: 'online', mobile: 'online' }, MIN), {}, 'once a day');
});

test('streaks survive a short restart of the bot and are dropped after a long one', () => {
  const s = new Sessions(null, { now: 0 });
  s.see('relay', { desktop: 'online' }, 0);
  s.see('gone', { desktop: 'online' }, 0);
  const saved = JSON.parse(JSON.stringify(s.toJSON(6 * H)));

  const back = new Sessions(saved, { now: 6 * H + MIN });
  back.see('relay', { desktop: 'online' }, 6 * H + MIN, true); // Discord's member list after the reconnect
  back.missing(new Set(['relay']), 6 * H + MIN);
  assert.deepEqual(back.due(12 * H, 12 * H + 1).map((r) => r.uid), ['relay']);
  assert.equal(back.get('gone').desktop.s, 'offline');
  assert.equal(back.since, 0);

  const late = new Sessions(saved, { now: 8 * H });
  assert.equal(late.get('relay'), null, 'two hours unwatched: nothing is known about that time');
  assert.equal(late.since, 8 * H);
});

test('the list shows running streaks first, then the longest on record', () => {
  const s = new Sessions(null, { now: 0 });
  s.see('past', { web: 'online' }, 0);
  s.see('past', { web: 'idle' }, 9 * H);
  s.see('now', { desktop: 'online' }, 2 * H);
  s.see('short', { desktop: 'online' }, 9 * H);
  const rows = s.list(6 * H, 10 * H);
  assert.deepEqual(rows.map((r) => [r.uid, r.running, r.ms / H]), [['now', true, 8], ['past', false, 9]]);
});
