// Session watch: which accounts are held online by a program.
//
// Discord's own apps report "idle" after a few minutes without input and drop offline when they close. A
// selfbot library signs in as "online" and stays that way, whatever status the owner picked (invisible too) and
// whether or not the owner's real app is open. So the account's desktop or web session never goes idle, day and
// night. A restart of the program shows as a gap of a few seconds; that does not end the streak, it is counted.
//
// State per account and platform: { s: status, since, on: streak start, blips }. Kept across restarts of the bot
// when the bot was away for less than `gapMs`.

export const PLATFORMS = ['desktop', 'web', 'mobile'];
const WATCHED = ['desktop', 'web']; // phone apps stay "online" while open, so they prove nothing

export class Sessions {
  constructor(saved, { gapMs = 5 * 60000, now = Date.now() } = {}) {
    this.gapMs = gapMs;
    this.users = new Map();
    this.since = now; // when watching began without a break
    if (saved && saved.at && now - saved.at <= gapMs) {
      this.since = saved.since ?? now;
      for (const [uid, p] of Object.entries(saved.users || {})) this.users.set(uid, p);
    }
  }

  // One presence update. Returns what it showed: { idle: true } when an app went idle by itself, and
  // { split: true } when the web app is active while the desktop app sits idle.
  see(uid, clientStatus, now = Date.now(), fromList = false) {
    const p = this.users.get(uid) || { flagged: {} };
    this.users.set(uid, p);
    const out = {};
    for (const platform of PLATFORMS) {
      const s = (clientStatus && clientStatus[platform]) || 'offline';
      const cur = p[platform];
      if (cur && cur.s === s) continue;
      const next = { s, since: now };
      if (s === 'online') {
        if (cur && cur.s === 'offline' && cur.on != null && now - cur.since <= this.gapMs) {
          next.on = cur.on; // back within the gap: the same streak, one restart more
          next.blips = (cur.blips || 0) + 1;
        } else {
          next.on = now;
          next.blips = 0;
          delete p.flagged[platform];
        }
      } else if (s === 'offline' && cur && cur.s === 'online') {
        this.close(p, platform, now);
        next.on = cur.on; // kept in case it is back in a moment
        next.blips = cur.blips || 0;
      } else {
        if (cur && cur.s === 'online') {
          this.close(p, platform, now);
          if (!fromList && s === 'idle') out.idle = true;
        }
        delete p.flagged[platform];
      }
      p[platform] = next;
    }
    if (!fromList && p.web.s === 'online' && p.desktop.s === 'idle' && (!p.flagged.split || now - p.flagged.split > 86400000)) {
      p.flagged.split = now || 1;
      out.split = true;
    }
    return out;
  }

  // The longest streak is remembered after it ends.
  close(p, platform, now) {
    const cur = p[platform];
    const ms = now - cur.on;
    if (!p.best || ms > p.best.ms) p.best = { ms, platform, end: now };
  }

  // After a (re)connect Discord lists everyone who is online: whoever is missing went offline unseen.
  missing(present, now = Date.now()) {
    for (const [uid, p] of this.users) {
      if (present.has(uid)) continue;
      this.see(uid, {}, now, true);
    }
  }

  streak(p, platform, now) {
    const cur = p[platform];
    if (!cur || cur.on == null) return 0;
    if (cur.s === 'online') return now - cur.on;
    if (cur.s === 'offline' && now - cur.since <= this.gapMs) return cur.since - cur.on;
    return 0;
  }

  // Streaks that have just passed `minMs`: each is returned once.
  due(minMs, now = Date.now()) {
    const out = [];
    for (const [uid, p] of this.users) {
      for (const platform of WATCHED) {
        const cur = p[platform];
        if (!cur || cur.s !== 'online' || now - cur.on < minMs || p.flagged[platform]) continue;
        p.flagged[platform] = now;
        out.push({ uid, platform, ms: now - cur.on, blips: cur.blips || 0 });
      }
    }
    return out;
  }

  // Every account whose current or longest streak is at least `minMs`, longest first.
  list(minMs, now = Date.now()) {
    const out = [];
    for (const [uid, p] of this.users) {
      let row = null;
      for (const platform of WATCHED) {
        const ms = this.streak(p, platform, now);
        if (ms >= minMs && (!row || ms > row.ms)) row = { uid, platform, ms, blips: p[platform].blips || 0, running: p[platform].s === 'online' };
      }
      if (!row && p.best && p.best.ms >= minMs && WATCHED.includes(p.best.platform)) row = { uid, platform: p.best.platform, ms: p.best.ms, blips: 0, running: false, end: p.best.end };
      if (row) out.push(row);
    }
    return out.sort((a, b) => Number(b.running) - Number(a.running) || b.ms - a.ms);
  }

  get(uid) { return this.users.get(uid) || null; }

  forget(uid) { this.users.delete(uid); }

  // What is worth keeping: accounts with a session open or a streak on record.
  toJSON(now = Date.now()) {
    const users = {};
    for (const [uid, p] of this.users) {
      if (p.best || PLATFORMS.some((k) => p[k] && (p[k].s !== 'offline' || (p[k].on != null && now - p[k].since <= this.gapMs)))) users[uid] = p;
    }
    return { at: now, since: this.since, users };
  }
}
