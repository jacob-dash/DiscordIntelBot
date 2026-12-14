// The hunt engine against simulated relays: plain, self-protecting, on an administrator account, absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hunt, HuntStopped } from '../src/hunt.mjs';

// A fake channel with one relay account in it.
//   kind 'plain'  copies whatever it can see
//   kind 'own'    stops for pauseMs when an overwrite names its own account (and it could see the change)
//   kind 'any'    stops for pauseMs on any permission change
//   missEvery     every n-th canary the relay does copy is not detected
//   glitchOnApply the relay stops for pauseMs during that round, for a reason that has nothing to do with it
function world({ relay, kind = 'plain', admin = false, pauseMs = 30 * 60000, missEvery = 0, glitchOnApply = 0 }) {
  let now = 0;
  let hidden = [];
  let marked = [];
  let pausedUntil = 0;
  let copies = 0;
  const calls = { probe: 0, apply: 0, restore: 0 };
  const env = {
    async probe() {
      calls.probe++;
      now += 11000;
      if (relay == null || now < pausedUntil) return 'clean';
      if (hidden.includes(relay) && !admin) return 'clean';
      copies++;
      if (missEvery && copies % missEvery === 0) return 'clean';
      return 'copied';
    },
    async apply(ids, mode) {
      calls.apply++;
      if (calls.apply === glitchOnApply) pausedUntil = now + pauseMs; // the relay stops for a reason of its own
      hidden = mode === 'hide' ? ids : [];
      marked = mode === 'mark' ? ids : [];
      const named = hidden.includes(relay) || marked.includes(relay);
      if (relay != null && ((kind === 'own' && named) || kind === 'any')) pausedUntil = now + pauseMs;
    },
    async restore() {
      calls.restore++;
      hidden = [];
      marked = [];
      if (relay != null && kind === 'any') pausedUntil = now + pauseMs;
    },
    async sleep(ms) { now += ms; },
    now: () => now,
    note() {},
    cancelled: () => false,
  };
  return { env, calls, clock: () => now };
}
const ids = (n, from = 1) => Array.from({ length: n }, (_, i) => String(from + i));

test('no relay: stops after the baseline', async () => {
  const w = world({ relay: null });
  const r = await hunt(w.env, { hideable: ids(50), fixed: [] });
  assert.equal(r.result, 'no-relay');
  assert.equal(w.calls.apply, 0);
});

test('a plain relay is found wherever it sits', async () => {
  for (const n of [1, 2, 3, 7, 64, 1000]) {
    for (const at of new Set([1, Math.ceil(n / 2), n])) {
      const w = world({ relay: String(at) });
      const r = await hunt(w.env, { hideable: ids(n), fixed: ['900001'] });
      assert.deepEqual([r.result, r.id, r.how], ['found', String(at), 'hidden'], `n=${n} at=${at}`);
      assert.equal(w.calls.apply, w.calls.restore, 'every change was undone');
      assert.ok(r.rounds.length <= Math.ceil(Math.log2(n)) + 4, `n=${n}: ${r.rounds.length} rounds`);
    }
  }
});

test('a relay that pauses when its own account is touched is found by its silence', async () => {
  for (const at of ['1', '37', '100']) {
    const w = world({ relay: at, kind: 'own' });
    const r = await hunt(w.env, { hideable: ids(100), fixed: [] });
    assert.deepEqual([r.result, r.id, r.how], ['found', at, 'reacted']);
    assert.equal(w.calls.apply, w.calls.restore);
  }
});

test('a self-protecting relay on an administrator account is found by marking', async () => {
  const w = world({ relay: 'a3', kind: 'own', admin: true });
  const r = await hunt(w.env, { hideable: ids(20), fixed: ['a1', 'a2', 'a3', 'a4'] });
  assert.deepEqual([r.result, r.id, r.how], ['found', 'a3', 'reacted']);
});

test('a plain relay on an administrator account is narrowed to the administrators', async () => {
  const w = world({ relay: 'a2', admin: true });
  const r = await hunt(w.env, { hideable: ids(20), fixed: ['a1', 'a2'] });
  assert.equal(r.result, 'among-fixed');
  assert.deepEqual(r.suspects, ['a1', 'a2']);
});

test('a relay that stops on any change is reported as such, not blamed on a member', async () => {
  const w = world({ relay: '5', kind: 'any' });
  const r = await hunt(w.env, { hideable: ids(16), fixed: [] });
  assert.equal(r.result, 'stops-on-any-change');
});

test('a relay that never comes back is reported with the group that silenced it', async () => {
  const w = world({ relay: '3', kind: 'own', pauseMs: 1e12 });
  const r = await hunt(w.env, { hideable: ids(8), fixed: [] });
  assert.equal(r.result, 'quiet');
  assert.ok(r.suspects.includes('3'));
});

test('missed canaries do not send the hunt after the wrong member', async () => {
  for (const missEvery of [2, 3, 4, 5]) {
    for (const at of ['1', '9', '16']) {
      const w = world({ relay: at, missEvery });
      const r = await hunt(w.env, { hideable: ids(16), fixed: [] });
      assert.deepEqual([r.result, r.id], ['found', at], `missEvery=${missEvery} at=${at}`);
    }
  }
});

test('no member is left hidden when the hunt is stopped or fails', async () => {
  const w = world({ relay: '2' });
  let n = 0;
  w.env.cancelled = () => ++n > 6;
  await assert.rejects(hunt(w.env, { hideable: ids(32), fixed: [] }), HuntStopped);
  assert.equal(w.calls.apply, w.calls.restore);

  const w2 = world({ relay: '2' });
  const probe = w2.env.probe;
  let k = 0;
  w2.env.probe = async () => (++k === 3 ? 'nofetch' : probe());
  await assert.rejects(hunt(w2.env, { hideable: ids(32), fixed: [] }), /did not fetch/);
  assert.equal(w2.calls.apply, w2.calls.restore);
});

test('a relay that happens to stop during a round does not get an innocent member named', async () => {
  for (const glitchOnApply of [1, 2, 3]) {
    // on an administrator account, protecting itself: found, and never one of the ordinary members
    const w = world({ relay: 'a1', kind: 'own', admin: true, glitchOnApply });
    const r = await hunt(w.env, { hideable: ids(4), fixed: ['a1', 'a2'] });
    assert.deepEqual([r.result, r.id], ['found', 'a1'], `glitch in round ${glitchOnApply}`);
    // a plain relay among the members: still found
    const w2 = world({ relay: '3', glitchOnApply });
    const r2 = await hunt(w2.env, { hideable: ids(8), fixed: [] });
    assert.deepEqual([r2.result, r2.id], ['found', '3'], `glitch in round ${glitchOnApply}`);
    // a plain relay on an administrator account: narrowed to the administrators, nobody named
    const w3 = world({ relay: 'a2', admin: true, glitchOnApply });
    const r3 = await hunt(w3.env, { hideable: ids(4), fixed: ['a1', 'a2'] });
    assert.ok(r3.result !== 'found', `glitch in round ${glitchOnApply}: ${r3.result} ${r3.id || ''}`);
  }
});
