// Canary links: URLs only this bot hands out, each posted exactly once. Discord fetches a link (or an embed
// image) when a message carrying it is posted, so a second fetch means the message was posted again somewhere.
//
// Two facts about Discord make this work (measured December 2026):
//   1. Discord remembers the answer to a link for 25 to 40 minutes, but it does not share a fetch that is still
//      waiting. While the first fetch hangs, every other post of the same URL sends its own fetch.
//   2. A fetch that never gets an answer is forgotten after about three minutes, so a URL that never answers is
//      fetched again by every later post, however much later.
// So a canary never answers Discord. Browsers and other services get an ordinary page straight away.
//
// Discord fetches an embed image twice over: once when the message is posted (the request has an Accept
// header) and again whenever somebody's app shows it in a new size (no Accept header). Only the first kind
// counts as a post.

import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const HOLD_MS = { v: 6000, m: 12000 }; // Discord gives up on a page after about 4.5 s, on an image after about 10 s
const MAX_HELD = 300;
const MAX_HITS = 40;

function png(width, height, [r, g, b]) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, 4 + body.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const IMAGE = png(96, 54, [0x2a, 0x29, 0x26]);
const DOT = png(32, 32, [0xd9, 0x77, 0x57]);

// Who is asking. `discord` = a message with this URL was posted; `view` = somebody's Discord app showed the image.
export function classify(kind, headers) {
  const ua = String(headers['user-agent'] || '');
  if (/Discordbot/i.test(ua)) return kind !== 'v' && !headers.accept ? 'view' : 'discord';
  const named = [
    [/TelegramBot/i, 'Telegram'], [/Slackbot|Slack-ImgProxy/i, 'Slack'], [/WhatsApp/i, 'WhatsApp'], [/facebookexternalhit|Facebot/i, 'Facebook'],
    [/Twitterbot/i, 'Twitter'], [/SkypeUriPreview/i, 'Skype'], [/Mastodon|Akkoma|Pleroma|Misskey/i, 'Fediverse'], [/Synapse|Matrix/i, 'Matrix'],
    [/LinkedInBot/i, 'LinkedIn'], [/Signal/i, 'Signal'], [/GuildedBot|Revolt|Stoat/i, 'Chat app'], [/Iframely|Embedly/i, 'Embed service'],
  ].find(([re]) => re.test(ua));
  if (named) return named[1];
  if (!ua || /bot|crawl|spider|preview|curl|wget|python|go-http|axios|node|okhttp|java|libwww|fetch/i.test(ua)) return 'Script';
  return 'browser';
}

export class Canary {
  // store: the bot's Store; base: the public address of this server, e.g. https://example.com
  constructor(store, { base, retainDays = 30, title = 'Notice', log = () => {} }) {
    this.store = store;
    this.base = base.replace(/\/+$/, '');
    this.retainMs = retainDays * 86400000;
    this.title = title;
    this.log = log;
    this.listeners = new Set();
    this.held = 0;
    const d = store.data;
    if (!d.secret) { d.secret = crypto.randomBytes(32).toString('base64url'); store.save(); }
    if (!d.canaries) d.canaries = {};
    this.secret = d.secret;
  }

  sign(kind, id) {
    return crypto.createHmac('sha256', this.secret).update(kind + id).digest('base64url').replace(/[-_]/g, '').slice(0, 6);
  }

  // A new canary. meta: { g: server, c: channel, why: "probe" | "sentinel" | "reader" | "press" }
  create(kind, meta) {
    const id = crypto.randomBytes(8).toString('base64url').replace(/[-_]/g, 'x');
    this.store.data.canaries[id] = { k: kind, at: Date.now(), hits: [], ...meta };
    this.store.save();
    return { id, url: `${this.base}/${kind}/${id}${this.sign(kind, id)}` };
  }

  get(id) { return this.store.data.canaries[id] || null; }

  // Fetches that mean "a message with this URL was posted". The first one is our own post.
  posts(id) {
    const c = this.get(id);
    return c ? c.hits.filter((h) => h.c === 'discord') : [];
  }

  prune(now = Date.now()) {
    const all = this.store.data.canaries;
    let dropped = 0;
    for (const [id, c] of Object.entries(all)) if (now - c.at > this.retainMs) { delete all[id]; dropped++; }
    if (dropped) this.store.save();
    return dropped;
  }

  onHit(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  parse(path) {
    const m = /^\/([vmr])\/([A-Za-z0-9]{11})([A-Za-z0-9]{6})$/.exec(path);
    if (!m || this.sign(m[1], m[2]) !== m[3]) return null;
    const c = this.get(m[2]);
    return c && c.k === m[1] ? { kind: m[1], id: m[2], c } : null;
  }

  async handle(req, res) {
    const path = (req.url || '/').split('?')[0];
    if (this.route && (await this.route(req, res, path))) return undefined;
    if (path === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: true, ...(this.health ? this.health() : {}) }));
    }
    const hit = (req.method === 'GET' || req.method === 'HEAD') && this.parse(path);
    if (!hit) {
      res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return res.end('not found\n');
    }
    const cls = classify(hit.kind, req.headers);
    const rec = { t: Date.now(), c: cls };
    if (cls !== 'discord' && cls !== 'view') {
      rec.ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '');
      rec.cc = String(req.headers['cf-ipcountry'] || '');
      rec.ua = String(req.headers['user-agent'] || '').slice(0, 120);
    }
    if (hit.c.hits.length < MAX_HITS) hit.c.hits.push(rec);
    else hit.c.more = (hit.c.more || 0) + 1;
    this.store.save();
    const nth = hit.c.hits.filter((h) => h.c === cls).length;
    for (const fn of this.listeners) { try { fn(hit.id, hit.c, rec, nth); } catch (e) { this.log('canary listener: ' + e.message); } }

    if (hit.kind === 'r') { // a receipt: always answered, so the picture shows and every fetch is seen
      res.writeHead(200, { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'content-type': 'image/png', 'content-length': DOT.length });
      return res.end(req.method === 'HEAD' ? undefined : DOT);
    }
    if (cls === 'discord' && this.held < MAX_HELD) {
      // Never answered: Discord gives up, keeps nothing, and asks again for every later post.
      this.held++;
      const timer = setTimeout(() => res.destroy(), HOLD_MS[hit.kind]);
      res.on('close', () => { clearTimeout(timer); this.held--; });
      return undefined;
    }
    const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
    if (hit.kind === 'm') {
      res.writeHead(200, { ...headers, 'content-type': 'image/png', 'content-length': IMAGE.length });
      return res.end(req.method === 'HEAD' ? undefined : IMAGE);
    }
    const title = this.title.replace(/[<>&"]/g, '');
    res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${title}</title><meta property="og:title" content="${title}"><body style="background:#1b1a18;color:#ece8e1;font:16px Segoe UI,sans-serif;padding:2em">${title}</body>\n`);
  }

  listen(port, host = '0.0.0.0') {
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((e) => { this.log('canary: ' + e.message); try { res.destroy(); } catch { /* gone */ } });
    });
    this.server.requestTimeout = 30000;
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => resolve(this.server.address().port));
    });
  }

  close() { if (this.server) { this.server.closeAllConnections(); this.server.close(); } }
}
