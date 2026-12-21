// Settings from the environment. The bot has no commands: where it reports and which channels it probes on a
// schedule are set here (see README.md, "Settings").

// Discord ids in any separated list: "1, 2;3 4".
export const ids = (s) => String(s || '').split(/[^0-9]+/).filter((x) => /^\d{5,20}$/.test(x));

// "channel:hours, channel:hours" -> Map(channel -> hours). Hours above 0 and at most 720; anything else is skipped.
export function sentinels(s) {
  const out = new Map();
  for (const part of String(s || '').split(/[,\s]+/)) {
    const m = /^(\d{5,20}):(\d+(?:\.\d+)?)$/.exec(part);
    const hours = m && Number(m[2]);
    if (m && hours > 0 && hours <= 720) out.set(m[1], hours);
  }
  return out;
}

// The stored schedule of one server brought in line with the setting. `here(id)`: the channel is in this server.
// A channel kept keeps its next time; a new one starts at a random point of its first interval, never on the dot.
export function syncSentinels(stored, want, here, now = Date.now(), rnd = Math.random) {
  const out = {};
  for (const [cid, hours] of want) {
    if (!here(cid)) continue;
    const had = stored && stored[cid];
    out[cid] = { hours, next: had ? had.next : now + hours * 3600000 * rnd() };
  }
  return out;
}
