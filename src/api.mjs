// Internal API: what the relays page needs to show click-to-view messages and trace a leaked copy.
//
// Reached only from inside the cluster with `Authorization: Bearer <CIBOT_API_KEY>`. A request that came through
// the public canary host (the tunnel and proxy in front of it add their headers) is never answered, with
// or without the key, and gets the same 404 as any unknown path. No key set: the API does not exist.
//
//   GET  /api/v1/gates   recent click-to-view messages, their readers and the signs of a relay
//   POST /api/v1/trace   {"found": "<reference code or leaked text>"} -> whose copy it is
//   POST /api/v1/gate    {"channel": "<id>", "text": "...", "title"?: "...", "link"?: bool} -> posts one
import crypto from 'node:crypto';
import { trace } from './gate.mjs';

const MAX_BODY = 64 * 1024;
const PUBLIC = ['cf-connecting-ip', 'x-sphere-auth', 'x-forwarded-for', 'x-real-ip'];

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

// routes: { 'GET /api/v1/gates': async (body) => object, ... }. Returns (req, res, path) => handled.
export function apiRoute({ key, routes, log = () => {} }) {
  const want = key ? digest(key) : null;
  return async (req, res, path) => {
    if (!want || !path.startsWith('/api/')) return false;
    if (PUBLIC.some((h) => req.headers[h])) return false;
    const reply = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(obj));
      return true;
    };
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
    if (!m || !crypto.timingSafeEqual(digest(m[1]), want)) return reply(401, { error: 'unauthorized' });
    const fn = routes[`${req.method} ${path}`];
    if (!fn) return reply(404, { error: 'not found' });
    let body = {};
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > MAX_BODY) return reply(413, { error: 'body too large' });
      }
      try { body = raw ? JSON.parse(raw) : {}; } catch { return reply(400, { error: 'body is not JSON' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { error: 'body must be an object' });
    }
    try {
      return reply(200, await fn(body));
    } catch (e) {
      if (e instanceof ApiError) return reply(e.status, { error: e.message });
      log(`api ${path}: ${e.message}`);
      return reply(500, { error: 'internal error' });
    }
  };
}

// look: { guild(gid) -> name | null, channel(gid, cid) -> name | null, member(gid, uid) -> name | null }

// Whose copy a found text or reference code is, most certain first.
export function traceRows(secret, gates, found, look) {
  if (!String(found || '').trim()) return [];
  return trace(secret, gates, String(found)).map((x) => {
    const g = gates[x.gate];
    return {
      gate: x.gate, user: x.user, userName: look.member(g.g, x.user),
      guild: g.g, guildName: look.guild(g.g), channel: g.c, channelName: look.channel(g.g, g.c), at: g.at, by: x.by,
    };
  });
}

// Click-to-view messages, newest first.
export function gateRows(gates, look) {
  return Object.entries(gates).sort((a, b) => b[1].at - a[1].at).map(([id, x]) => {
    const presses = Object.entries(x.presses || {});
    return {
      id, guild: x.g, guildName: look.guild(x.g), channel: x.c, channelName: look.channel(x.g, x.c), at: x.at,
      text: x.text, link: Boolean(x.link), readers: presses.length,
      repeat: presses.filter(([, t]) => t.length > 1).sort((a, b) => b[1].length - a[1].length)
        .map(([user, t]) => ({ user, userName: look.member(x.g, user), presses: t.length })),
      offline: Object.keys(x.off || {}),
      neverShown: Object.entries(x.blind || {}).map(([user, times]) => ({ user, times })),
    };
  });
}
