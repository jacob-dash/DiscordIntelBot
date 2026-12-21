// Discord REST and gateway for a bot account, with no packages (Node 22: fetch and WebSocket are built in).
// Keeps what the bot needs in memory: servers, roles, channels and members.

const API = 'https://discord.com/api/v10';
const UA = 'DiscordBot (https://github.com/jacob-dash/DiscordIntelBot, 3.0)';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const INTENT = { GUILDS: 1 << 0, MEMBERS: 1 << 1, VOICE: 1 << 7, PRESENCES: 1 << 8, MESSAGES: 1 << 9, REACTIONS: 1 << 10, TYPING: 1 << 11 };

export class DiscordError extends Error {
  constructor(status, body, what) {
    super(`${what} -> ${status} ${typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body).slice(0, 300)}`);
    this.status = status;
    this.code = body && body.code;
  }
}

export class Rest {
  constructor(token) {
    this.token = token;
    this.lanes = new Map(); // one request at a time per route, so a rate limit is never raced
  }

  // The route a rate limit belongs to: ids after the first are folded, as Discord does.
  static lane(method, path) {
    let first = true;
    const clean = path.split('?')[0].replace(/\/\d{15,}/g, (m) => { if (!first) return '/:id'; first = false; return m; });
    return method + ' ' + clean;
  }

  call(method, path, body, reason) {
    const key = Rest.lane(method, path);
    const prev = this.lanes.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => this.once(method, path, body, reason));
    this.lanes.set(key, run);
    run.catch(() => {}).finally(() => { if (this.lanes.get(key) === run) this.lanes.delete(key); });
    return run;
  }

  async once(method, path, body, reason) {
    const headers = { 'user-agent': UA };
    if (this.token) headers.authorization = 'Bot ' + this.token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (reason) headers['x-audit-log-reason'] = encodeURIComponent(reason).slice(0, 500);
    const what = `${method} ${path.replace(/(\/(?:webhooks|interactions)\/\d+\/)[^/?]+/, '$1..')}`;
    for (let attempt = 0; ; attempt++) {
      let r;
      try {
        r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      } catch (e) {
        if (attempt >= 3) throw new Error(`${what}: ${e.message}`);
        await sleep(500 * (attempt + 1));
        continue;
      }
      const text = await r.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = text; }
      if (r.status === 429 && attempt < 6) {
        await sleep(Math.min(60, Number(json && json.retry_after) || 1) * 1000 + 50);
        continue;
      }
      if (r.status >= 500 && attempt < 3) { await sleep(700 * (attempt + 1)); continue; }
      if (!r.ok) throw new DiscordError(r.status, json, what);
      // The lane is used up: wait here so the next call on it does not hit a 429.
      if (r.headers.get('x-ratelimit-remaining') === '0') await sleep(Math.min(15, Number(r.headers.get('x-ratelimit-reset-after')) || 0) * 1000);
      return json;
    }
  }
}

// What the bot remembers about a member. `user` and member objects come in several shapes; this takes them all.
export function memberOf(m, old) {
  const u = m.user || {};
  return {
    id: u.id || (old && old.id),
    username: u.username ?? (old && old.username) ?? '',
    global_name: u.global_name ?? (old && old.global_name) ?? null,
    avatar: u.avatar ?? (old && old.avatar) ?? null,
    bot: u.bot ?? (old && old.bot) ?? false,
    tag: (u.primary_guild && u.primary_guild.tag) ?? (old && old.tag) ?? null,
    tag_guild: (u.primary_guild && u.primary_guild.identity_guild_id) ?? (old && old.tag_guild) ?? null,
    nick: m.nick !== undefined ? m.nick : (old && old.nick) ?? null,
    roles: m.roles || (old && old.roles) || [],
    joined_at: m.joined_at || (old && old.joined_at) || null,
    flags: m.flags ?? (old && old.flags) ?? 0,
    pending: m.pending ?? (old && old.pending) ?? false,
  };
}

export class Gateway {
  // handlers: { event(type, data), fatal(text), log(text) }
  constructor(token, intents, handlers) {
    this.token = token;
    this.intents = intents;
    this.h = handlers;
    this.guilds = new Map(); // id -> { id, name, owner_id, roles: Map, channels: Map, members: Map, ready }
    this.user = null;
    this.seq = null;
    this.session = null;
    this.resumeUrl = null;
    this.ws = null;
    this.beat = null;
    this.acked = true;
    this.stopped = false;
    this.tries = 0;
  }

  start() { this.connect(); }

  stop() {
    this.stopped = true;
    clearInterval(this.beat);
    try { this.ws && this.ws.close(1000); } catch { /* already closed */ }
  }

  send(op, d) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ op, d }));
  }

  connect() {
    if (this.stopped) return;
    clearInterval(this.beat);
    const base = (this.session && this.resumeUrl) || 'wss://gateway.discord.gg';
    const ws = new WebSocket(base + '/?v=10&encoding=json');
    this.ws = ws;
    ws.onmessage = (ev) => { if (this.ws === ws) this.packet(JSON.parse(ev.data)); };
    ws.onerror = () => {};
    ws.onclose = (ev) => { if (this.ws === ws) this.closed(ev.code); };
  }

  closed(code) {
    clearInterval(this.beat);
    if (this.stopped) return;
    if (code === 4004) return this.h.fatal('Discord refused the bot token.');
    if (code === 4014) {
      // An intent that is not switched on for this application. Presence is optional; members is not.
      if (this.intents & INTENT.PRESENCES) {
        this.intents &= ~INTENT.PRESENCES;
        this.h.log('Presence intent is not enabled for this bot: the presence watch is off.');
      } else {
        return this.h.fatal('The Server Members intent is not enabled for this bot (Developer Portal -> Bot -> Privileged Gateway Intents).');
      }
      this.session = null;
    }
    if ([4010, 4011, 4012, 4013].includes(code)) return this.h.fatal(`Discord closed the connection for good (code ${code}).`);
    if ([4007, 4009].includes(code)) this.session = null;
    this.tries++;
    setTimeout(() => this.connect(), Math.min(30000, 1000 * 2 ** Math.min(this.tries, 5)) * (0.5 + Math.random() / 2));
  }

  packet(p) {
    if (p.s != null) this.seq = p.s;
    switch (p.op) {
      case 10: { // hello
        const every = p.d.heartbeat_interval;
        this.acked = true;
        clearInterval(this.beat);
        const beat = () => {
          if (!this.acked) { try { this.ws.close(4000); } catch { /* gone */ } return; }
          this.acked = false;
          this.send(1, this.seq);
        };
        setTimeout(() => { if (this.ws && this.ws.readyState === 1) beat(); }, every * Math.random());
        this.beat = setInterval(beat, every);
        if (this.session) this.send(6, { token: this.token, session_id: this.session, seq: this.seq });
        else this.send(2, { token: this.token, intents: this.intents, properties: { os: process.platform, browser: 'cibot', device: 'cibot' } });
        break;
      }
      case 11: this.acked = true; break;
      case 1: this.send(1, this.seq); break;
      case 7: try { this.ws.close(4000); } catch { /* gone */ } break;
      case 9: // invalid session
        if (!p.d) { this.session = null; this.seq = null; }
        setTimeout(() => { try { this.ws.close(4000); } catch { /* gone */ } }, 1000 + Math.random() * 4000);
        break;
      case 0: this.dispatch(p.t, p.d); break;
      default:
    }
  }

  dispatch(t, d) {
    const g = d && d.guild_id ? this.guilds.get(d.guild_id) : null;
    switch (t) {
      case 'READY':
        this.user = d.user;
        this.session = d.session_id;
        this.resumeUrl = d.resume_gateway_url;
        this.tries = 0;
        break;
      case 'RESUMED': this.tries = 0; break;
      case 'GUILD_CREATE': {
        if (d.unavailable) break;
        const guild = {
          id: d.id, name: d.name, owner_id: d.owner_id, member_count: d.member_count, ready: false,
          roles: new Map(d.roles.map((r) => [r.id, r])),
          channels: new Map(d.channels.map((c) => [c.id, c])),
          members: new Map((d.members || []).map((m) => [m.user.id, memberOf(m)])),
        };
        this.guilds.set(d.id, guild);
        this.send(8, { guild_id: d.id, query: '', limit: 0, presences: Boolean(this.intents & INTENT.PRESENCES) });
        break;
      }
      case 'GUILD_UPDATE': if (this.guilds.has(d.id)) Object.assign(this.guilds.get(d.id), { name: d.name, owner_id: d.owner_id }); break;
      case 'GUILD_DELETE': if (!d.unavailable) this.guilds.delete(d.id); break;
      case 'GUILD_MEMBERS_CHUNK':
        if (g) {
          for (const m of d.members) g.members.set(m.user.id, memberOf(m, g.members.get(m.user.id)));
          for (const p of d.presences || []) this.h.event('PRESENCE_UPDATE', { ...p, guild_id: d.guild_id, chunk: true });
          if (d.chunk_index === d.chunk_count - 1) { g.ready = true; this.h.event('GUILD_READY', { guild_id: d.guild_id }); }
        }
        return;
      case 'GUILD_MEMBER_ADD': if (g) { g.members.set(d.user.id, memberOf(d)); g.member_count++; } break;
      case 'GUILD_MEMBER_UPDATE': if (g) g.members.set(d.user.id, memberOf(d, g.members.get(d.user.id))); break;
      case 'GUILD_MEMBER_REMOVE':
        if (g) {
          d.was = g.members.get(d.user.id) || null; // handed to the handler before it is forgotten
          g.members.delete(d.user.id);
          g.member_count--;
        }
        break;
      case 'GUILD_ROLE_CREATE': case 'GUILD_ROLE_UPDATE': if (g) g.roles.set(d.role.id, d.role); break;
      case 'GUILD_ROLE_DELETE': if (g) g.roles.delete(d.role_id); break;
      case 'CHANNEL_CREATE': case 'CHANNEL_UPDATE': if (g) g.channels.set(d.id, d); break;
      case 'CHANNEL_DELETE': if (g) g.channels.delete(d.id); break;
      default:
    }
    this.h.event(t, d);
  }
}
