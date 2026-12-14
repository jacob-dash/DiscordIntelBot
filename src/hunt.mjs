// Finding which account relays a channel, by halving.
//
// Each round hides the channel from half of the remaining suspects and posts a canary. If the canary is still
// copied, the relay is in the half that could see it. If it is not, the relay is in the hidden half, or it has
// stopped: many relays switch themselves off for a while when the permissions of their own account change. A
// control canary (everybody can see it) tells the two apart, and a relay that stops gives itself away just as
// well: it is in the group whose change silenced it.
//
// The engine knows nothing about Discord. `env` does the work:
//   probe()            -> 'copied' | 'clean' | 'nofetch'   post a canary, say whether a copy was seen
//   apply(ids, mode)   -> hide the channel from ids ('hide'), add an empty overwrite for them ('mark'), or
//                         change something that concerns none of them ('touch')
//   restore()          -> put the channel's permissions back
//   sleep(ms), now() -> ms, note(text), cancelled() -> bool

export class HuntStopped extends Error {}

const DEFAULTS = {
  cleanRepeats: 3, // a missed copy is possible, a false copy is not: "clean" needs this many clean canaries
  settleMs: 1500, // time for a permission change to reach every client
  quietPollMs: 5 * 60000,
  quietMaxMs: 90 * 60000,
  maxGroup: 400, // overwrites added in one round (Discord caps the overwrites of a channel)
};

export async function hunt(env, { hideable, fixed }, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const rounds = [];
  let flakes = 0;

  const check = () => { if (env.cancelled()) throw new HuntStopped('stopped'); };

  // 'copied' on the first copy; 'clean' only after cleanRepeats canaries without one.
  const canaries = async () => {
    for (let i = 0; i < o.cleanRepeats; i++) {
      check();
      const r = await env.probe();
      if (r === 'copied') return 'copied';
      if (r === 'nofetch') throw new Error('Discord did not fetch the canary at all: is the canary address reachable from the internet?');
    }
    return 'clean';
  };

  const round = async (ids, mode, label) => {
    check();
    await env.apply(ids, mode);
    let result;
    try {
      await env.sleep(o.settleMs);
      result = await canaries();
    } finally {
      await env.restore();
    }
    await env.sleep(o.settleMs);
    rounds.push({ n: rounds.length + 1, mode, size: ids.length, result, label });
    env.note(`Round ${rounds.length}: ${label}: ${result === 'copied' ? 'still copied' : 'not copied'}`);
    return result;
  };

  const alive = async () => (await canaries()) === 'copied';

  const waitAlive = async () => {
    const until = env.now() + o.quietMaxMs;
    env.note(`The relay has stopped copying. Checking again every ${Math.round(o.quietPollMs / 60000)} min until it is back.`);
    while (env.now() < until) {
      await env.sleep(o.quietPollMs);
      check();
      if (await alive()) { env.note('The relay is copying again.'); return true; }
    }
    return false;
  };

  const half = (list) => {
    const a = list.slice(0, Math.min(Math.ceil(list.length / 2), o.maxGroup));
    return [a, list.slice(a.length)];
  };

  // After a group's change silenced the relay: does it stop for any change, or only for its own account?
  // true: only its own (changing other members left it copying); false: any change; null: cannot tell.
  const crossCheck = async (others, mode) => {
    const r = others.length
      ? await round(others.slice(0, o.maxGroup), mode, `cross-check, ${mode === 'hide' ? 'channel hidden from' : 'marked'} ${others.length} other member(s)`)
      : await round([], 'touch', 'cross-check, a change that concerns nobody');
    if (r === 'copied') return true;
    return (await alive()) ? null : false;
  };

  // Halves `list` until one account is left. canHide: the channel can be hidden from these members; if not
  // (owner, administrators) they are only marked, which still silences a relay that watches its own account.
  const search = async (list, canHide, noun) => {
    const mode = canHide ? 'hide' : 'mark';
    const verb = canHide ? 'channel hidden from' : 'marked';
    let pool = list.slice();
    let tentative = false; // narrowed on a silence, which can be a coincidence
    for (;;) {
      if (!pool.length) {
        if (!tentative) return null;
        // The silence led nowhere: the relay had stopped for a reason of its own. Start over.
        if (++flakes > 2) return { result: 'inconclusive', suspects: list };
        pool = list.slice();
        tentative = false;
        continue;
      }
      const [a, b] = half(pool);
      const r = await round(a, mode, `${verb} ${a.length} of ${pool.length} ${noun}(s)`);
      if (r === 'copied') { pool = b; continue; }
      if (await alive()) {
        // Not copied while they could not see it, copied again once they can: the relay is among them.
        // After a mark, which hides nothing, the same pattern is only a missed canary.
        if (!canHide) {
          if (++flakes > 2) return { result: 'inconclusive', suspects: pool };
          continue;
        }
      } else {
        if (!(await waitAlive())) return { result: 'quiet', suspects: a };
        const own = await crossCheck(b, mode);
        if (own === false) {
          await waitAlive();
          return { result: 'stops-on-any-change', suspects: [...hideable, ...fixed] };
        }
        if (own === null) {
          if (++flakes > 2) return { result: 'inconclusive', suspects: pool };
          continue;
        }
        tentative = true;
      }
      if (a.length > 1) { pool = a; continue; }
      // One account left. Before it is named, the decisive round is run once more: one silence can be a
      // coincidence (the relay restarting, or protecting itself because of something else in the server).
      const again = await round(a, mode, `confirming, ${verb} the suspect alone`);
      if (again === 'clean') {
        const back = await alive();
        if (canHide || !back) return { result: 'found', id: a[0], how: back ? 'hidden' : 'reacted' };
        if (++flakes > 2) return { result: 'inconclusive', suspects: pool };
        continue;
      }
      pool = b; // copied with the suspect hidden or marked: not this account after all
      tentative = true;
    }
  };

  env.note(`Checking that the channel is being copied (${hideable.length} member(s) can be hidden, ${fixed.length} cannot).`);
  if (!(await alive())) return { result: 'no-relay', rounds };

  const found = (await search(hideable, true, 'member')) || (await search(fixed, false, 'administrator'));
  if (found) return { ...found, rounds };

  // Copied in every round: an account the channel cannot be hidden from, running a relay that ignores changes.
  if (fixed.length) return { result: 'among-fixed', suspects: fixed, rounds };
  return { result: 'not-found', rounds };
}
