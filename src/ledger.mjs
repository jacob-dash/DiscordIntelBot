// Signs of life. A relay that strips links cannot be seen from the outside, but the account running it is
// usually one nobody uses: it never writes, types, reacts, joins voice, presses anything or goes idle. The bot
// keeps, per member, when it last saw any of those, so the members who can read a channel and have never shown
// a sign of life can be listed, and a hunt can start with them.

export const SIGN = { message: 1, typing: 2, reaction: 4, voice: 8, command: 16, idle: 32, seen: 64 };
const NAMES = { 1: 'wrote', 2: 'typed', 4: 'reacted', 8: 'voice', 16: 'used a command or button', 32: 'app went idle by itself', 64: 'opened a message in their app' };

export class Ledger {
  constructor(store) {
    this.store = store;
    store.data.life ||= {};
  }

  guild(gid) {
    return (this.store.data.life[gid] ||= { since: Date.now(), m: {} });
  }

  // m[user] = [last seen ms, kinds seen (bits), how many signs]
  note(gid, uid, kind, now = Date.now()) {
    const g = this.guild(gid);
    const row = (g.m[uid] ||= [0, 0, 0]);
    row[0] = now;
    row[1] |= kind;
    row[2]++;
    this.store.save();
  }

  forget(gid, uid) {
    delete this.guild(gid).m[uid];
    this.store.save();
  }

  get(gid, uid) {
    const row = this.guild(gid).m[uid];
    return row ? { last: row[0], kinds: Object.entries(NAMES).filter(([bit]) => row[1] & Number(bit)).map(([, name]) => name), count: row[2] } : null;
  }

  // Of `ids`, those with no sign of life in the last `days` (or ever, if the bot has watched for less).
  // Returns { watchedMs, quiet: [id] }.
  quiet(gid, ids, days, now = Date.now()) {
    const g = this.guild(gid);
    const from = Math.max(g.since, now - days * 86400000);
    return { watchedMs: now - from, quiet: ids.filter((id) => !g.m[id] || g.m[id][0] < from) };
  }
}
