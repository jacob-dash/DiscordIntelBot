// Verification: the member signs in with Discord on the bot's own page and agrees to show their name and the
// list of servers they are in (Discord's consent screen says so). That answers two questions outright:
//   - Which members also sit in a given other server (the one the leaks turn up in, a rival's, a relay's home).
//   - Which accounts belong to the same person: two accounts verified from one browser, or from one address.
//
// Discord's "implicit grant" is used: the page gets a short-lived token straight from Discord and hands it to
// the bot, which reads the two things once and throws the token away. No client secret is needed or kept.
// What is stored per member: when, the servers (id and name), a random id of the browser, and a keyed hash
// of the address (enough to see that two are equal, not to read one back).
import crypto from 'node:crypto';

const API = 'https://discord.com/api/v10';
const COOKIE = 'civ';

export class Verify {
  // opts: { base, appId: () => id, known: (gid) => bool, onDone: async (result) => text, fetch, now }
  constructor(store, opts) {
    this.store = store;
    this.o = { fetch: globalThis.fetch, now: Date.now, ...opts };
    store.data.verify ||= {};
    this.recent = new Map(); // address -> times of recent attempts
  }

  get data() { return this.store.data.verify; }

  redirect() { return `${this.o.base}/verify`; }

  hash(ip) { return crypto.createHmac('sha256', this.store.data.secret).update('addr ' + ip).digest('base64url').slice(0, 12); }

  // Reads who the token belongs to and their servers, and files it. Throws an Error with a message for the member.
  async redeem(token, gid, { dev, ip, cc }) {
    if (!/^[A-Za-z0-9._-]{20,200}$/.test(String(token)) || !/^\d{5,20}$/.test(String(gid))) throw new Error('That did not come from Discord. Start again from the button in the server.');
    if (!this.o.known(gid)) throw new Error('This server is not set up for verification.');
    const get = async (path) => {
      const r = await this.o.fetch(API + path, { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error('Discord did not accept the sign-in. Start again from the button in the server.');
      return r.json();
    };
    const me = await get('/oauth2/@me');
    // A token made for another application proves nothing here.
    if (!me.application || me.application.id !== this.o.appId() || !me.user) throw new Error('That sign-in was not made for this bot.');
    if (!['identify', 'guilds'].every((s) => (me.scopes || []).includes(s))) throw new Error('The sign-in did not include your server list. Start again and leave both boxes ticked.');
    const guilds = await get('/users/@me/guilds');
    const rec = { at: this.o.now(), guilds: Object.fromEntries(guilds.slice(0, 200).map((g) => [g.id, String(g.name).slice(0, 100)])), dev: dev || null, ip: ip ? this.hash(ip) : null, cc: cc || null };
    (this.data[gid] ||= {})[me.user.id] = rec;
    this.store.save();
    return { gid, uid: me.user.id, username: me.user.username, rec, ...this.findings(gid, me.user.id) };
  }

  // Other accounts verified from the same browser or the same address, in any server this bot serves.
  findings(gid, uid) {
    const rec = (this.data[gid] || {})[uid];
    const sameDevice = new Set();
    const sameAddress = new Set();
    if (!rec) return { sameDevice: [], sameAddress: [] };
    for (const people of Object.values(this.data)) {
      for (const [other, r] of Object.entries(people)) {
        if (other === uid) continue;
        if (rec.dev && r.dev === rec.dev) sameDevice.add(other);
        else if (rec.ip && r.ip === rec.ip) sameAddress.add(other);
      }
    }
    return { sameDevice: [...sameDevice], sameAddress: [...sameAddress] };
  }

  get(gid, uid) { return (this.data[gid] || {})[uid] || null; }

  forget(gid, uid) { if (this.data[gid]) { delete this.data[gid][uid]; this.store.save(); } }

  // Members (of `ids`) whose server list has a server matching `needle` (an id, or part of a name).
  // Returns [{ id, name, members: [uid] }], most members first.
  overlap(gid, ids, needle) {
    const want = String(needle || '').trim().toLowerCase();
    const byGuild = new Map();
    for (const uid of ids) {
      const rec = this.get(gid, uid);
      if (!rec) continue;
      for (const [id, name] of Object.entries(rec.guilds)) {
        if (id === gid) continue;
        if (want && id !== want && !name.toLowerCase().includes(want)) continue;
        if (!byGuild.has(id)) byGuild.set(id, { id, name, members: [] });
        byGuild.get(id).members.push(uid);
      }
    }
    return [...byGuild.values()].filter((g) => want || g.members.length > 1).sort((a, b) => b.members.length - a.members.length);
  }

  page(gid) {
    const cfg = JSON.stringify({ app: this.o.appId(), redirect: this.redirect() });
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>Verify</title>
<style>body{background:#1b1a18;color:#ece8e1;font:16px/1.5 "Segoe UI",sans-serif;margin:0;display:grid;place-items:center;min-height:100vh}main{background:#22211e;border:1px solid #3a3834;border-radius:10px;padding:28px;max-width:440px;margin:16px}h1{font-size:20px;margin:0 0 12px}p{color:#b8b2a8;margin:0 0 14px}button{background:#d97757;color:#1b1a18;border:0;border-radius:999px;padding:10px 22px;font:inherit;font-weight:600;cursor:pointer}#out{color:#ece8e1}</style>
<main><h1>Verify your account</h1><p id="out">This server asks its members to sign in with Discord once. The server's staff will see your Discord name and the list of servers your account is in. Nothing can be posted or changed with it.</p><button id="go" type="button" hidden>Continue with Discord</button></main>
<script>
const C=${cfg},out=document.getElementById('out'),go=document.getElementById('go');
const q=new URLSearchParams(location.search),h=new URLSearchParams(location.hash.slice(1));
const say=(t)=>{out.textContent=t;go.hidden=true};
if(h.get('access_token')){
  history.replaceState(null,'',location.pathname);
  const st=(sessionStorage.getItem('civ')||'').split('.');
  sessionStorage.removeItem('civ');
  if(!st[0]||st[0]!==h.get('state'))say('This sign-in was not started here. Use the button in the server again.');
  else{say('Checking...');fetch('/verify/done',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:h.get('access_token'),g:st[1]})}).then((r)=>r.json()).then((j)=>say(j.text||'Something went wrong.')).catch(()=>say('Something went wrong. Try again.'))}
}else if(h.get('error'))say('Cancelled. Nothing was read.');
else if(/^\\d{5,20}$/.test(q.get('g')||'')){
  go.hidden=false;
  go.onclick=()=>{const s=[...crypto.getRandomValues(new Uint8Array(16))].map((b)=>b.toString(16).padStart(2,'0')).join('');sessionStorage.setItem('civ',s+'.'+q.get('g'));location.href='https://discord.com/oauth2/authorize?client_id='+C.app+'&response_type=token&scope=identify%20guilds&prompt=consent&state='+s+'&redirect_uri='+encodeURIComponent(C.redirect)};
}else say('Use the Verify button in the server to get here.');
</script></html>
`;
  }

  // GET /verify (the page) and POST /verify/done (the token from the page). Returns true when it answered.
  async route(req, res, path) {
    if (path !== '/verify' && path !== '/verify/done') return false;
    const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
    const cookies = Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((c) => c.length === 2));
    let dev = /^[A-Za-z0-9_-]{22}$/.test(cookies[COOKIE] || '') ? cookies[COOKIE] : null;
    if (path === '/verify' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!dev) {
        dev = crypto.randomBytes(16).toString('base64url');
        headers['set-cookie'] = `${COOKIE}=${dev}; Max-Age=63072000; Path=/verify; HttpOnly; Secure; SameSite=Lax`;
      }
      res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'" });
      res.end(req.method === 'HEAD' ? undefined : this.page());
      return true;
    }
    const reply = (code, text) => { res.writeHead(code, { ...headers, 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: code === 200, text })); return true; };
    if (path !== '/verify/done' || req.method !== 'POST') return reply(405, 'Not allowed.');
    const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '');
    const now = this.o.now();
    const times = (this.recent.get(ip) || []).filter((t) => now - t < 60000);
    if (times.length >= 6) return reply(429, 'Too many tries. Wait a minute.');
    times.push(now);
    if (this.recent.size > 5000) this.recent.clear();
    this.recent.set(ip, times);
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 4096) return reply(413, 'Too large.'); }
    try {
      const q = JSON.parse(body);
      const result = await this.redeem(q.token, q.g, { dev, ip, cc: String(req.headers['cf-ipcountry'] || '').slice(0, 2) });
      return reply(200, await this.o.onDone(result));
    } catch (e) {
      return reply(400, e instanceof SyntaxError ? 'Something went wrong. Try again.' : e.message);
    }
  }
}
