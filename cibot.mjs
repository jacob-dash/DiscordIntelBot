#!/usr/bin/env node
// CI Bot: finds relays and leakers in a Discord server. It has no commands: it probes on a schedule, watches
// joins, sessions and click-to-view presses, and reports by itself. Settings come from the environment.
//   node --env-file=.env cibot.mjs        (settings: see README.md)
import crypto from 'node:crypto';
import { Rest, Gateway, INTENT, sleep } from './src/discord.mjs';
import { Canary } from './src/canary.mjs';
import { Store } from './src/store.mjs';
import { Sessions, PLATFORMS } from './src/presence.mjs';
import { Verify } from './src/verify.mjs';
import { firstView } from './src/census.mjs';
import { P, channelPerms } from './src/perms.mjs';
import { LEGACY_COMMAND, removeLegacyCommand } from './src/commands.mjs';
import { ids, sentinels, syncSentinels } from './src/config.mjs';
import { apiRoute, ApiError, traceRows, gateRows } from './src/api.mjs';
import { stamp, span, displayName, memberCard } from './src/cards.mjs';
import { Ledger, SIGN } from './src/ledger.mjs';
import { refCode, personal, plain } from './src/gate.mjs';

const env = process.env;
const TOKEN = env.CIBOT_TOKEN;
if (!TOKEN) { console.error('CIBOT_TOKEN is not set.'); process.exit(2); }
const CANARY_BASE = (env.CANARY_BASE || '').trim();
const PORT = Number(env.PORT || 8895);
const ONLY_GUILDS = ids(env.GUILD_IDS);
const LOG_CHANNELS = ids(env.LOG_CHANNEL);
const JOIN_CHANNELS = ids(env.JOIN_CHANNEL);
const SENTINELS = sentinels(env.SENTINELS);
const VERIFY_ROLES = ids(env.VERIFY_ROLE);
const VERIFY_WATCH = env.VERIFY_WATCH != null ? ids(env.VERIFY_WATCH) : null;
const NEW_DAYS = Number(env.NEW_ACCOUNT_DAYS || 90);
const ALWAYS_ON_MS = Number(env.ALWAYS_ON_HOURS || 12) * 3600000;
const DEFAULT_TEXT = env.PROBE_TEXT || 'Routine check, nothing to do here.';
const GATE_REPEATS = Number(env.GATE_REPEATS || 4); // presses of one click-to-view message by one account in a day
const PROBE_WINDOW_MS = 11000; // Discord gives up on a page after about 4.5 s and on an image after about 10 s

const log = (text) => console.log(`${new Date().toISOString()} ${text}`);
const store = new Store(env.DATA_DIR || './data');
const rest = new Rest(TOKEN);
const canary = CANARY_BASE ? new Canary(store, { base: CANARY_BASE, retainDays: Number(env.CANARY_DAYS || 30), title: env.CANARY_TITLE || 'Notice', log }) : null;
const d0 = store.data;
d0.guilds ||= {};
d0.restore ||= {};
d0.gates ||= {};
if (!d0.secret) d0.secret = crypto.randomBytes(32).toString('base64url');
const ledger = new Ledger(store);

const SIGNS = INTENT.VOICE | INTENT.MESSAGES | INTENT.REACTIONS | INTENT.TYPING; // who did what, never what was said
const gw = new Gateway(TOKEN, INTENT.GUILDS | INTENT.MEMBERS | SIGNS | (env.WATCH_PRESENCE === '0' ? 0 : INTENT.PRESENCES), {
  event: (t, d) => { Promise.resolve(onEvent(t, d)).catch((e) => log(`${t}: ${e.message}`)); },
  fatal: (text) => { log('fatal: ' + text); store.flush(); process.exit(1); },
  log,
});

const settings = (gid) => (d0.guilds[gid] ||= {});
const allowed = (gid) => !ONLY_GUILDS.length || ONLY_GUILDS.includes(gid);
const quiet = { allowed_mentions: { parse: [] } };
const send = (cid, payload) => rest.call('POST', `/channels/${cid}/messages`, { ...quiet, ...payload });
const remove = (cid, mid) => rest.call('DELETE', `/channels/${cid}/messages/${mid}`).catch(() => {});

// The first of these that is a channel of this server: a set id (setting, then the one saved earlier by the
// old /ci set), else a text channel with the usual name.
function textChannel(guild, wanted, name) {
  for (const id of wanted) if (id && guild.channels.has(id)) return guild.channels.get(id);
  return [...guild.channels.values()].find((c) => c.type === 0 && c.name === name) || null;
}
const joinChannel = (guild) => textChannel(guild, [...JOIN_CHANNELS, settings(guild.id).joins], 'system-messages');
const logChannel = (guild) => textChannel(guild, [...LOG_CHANNELS, settings(guild.id).log], 'ci-log') || joinChannel(guild);
async function report(guild, payload) {
  const ch = logChannel(guild);
  if (!ch) return log(`no channel to report in for ${guild.name}: set LOG_CHANNEL`);
  return send(ch.id, typeof payload === 'string' ? { content: payload } : payload);
}

// ---------------------------------------------------------------------------------------------- canaries

const active = new Set(); // canaries a running probe is watching: their copies are that probe's result, not news
const alerted = new Map();

// Posts two canaries in the channel (a link, and an embed image for relays that break links but copy embeds)
// and waits to see whether either is posted again somewhere else.
async function probe(guild, channel, { text, keep = false, why = 'probe' } = {}) {
  if (!canary) throw new Error('CANARY_BASE is not set, so this bot has no canary address to post.');
  const me = guild.members.get(gw.user.id);
  const mine = me ? channelPerms(guild, channel, me) : 0n;
  const need = P.VIEW | P.SEND | P.EMBED_LINKS;
  if ((mine & need) !== need) throw new Error(`I need View Channel, Send Messages and Embed Links in #${channel.name}.`);
  const line = text || settings(guild.id).text || DEFAULT_TEXT;
  const meta = { g: guild.id, c: channel.id, why };
  const link = canary.create('v', meta);
  const image = canary.create('m', meta);
  const ids = [link.id, image.id];
  let copied;
  const firstCopy = new Promise((resolve) => { copied = resolve; });
  const off = canary.onHit((id, c, rec, nth) => { if (ids.includes(id) && rec.c === 'discord' && nth >= 2) copied(); });
  ids.forEach((id) => active.add(id));
  const sent = [];
  try {
    sent.push(await send(channel.id, { content: `${line} ${link.url}` }));
    sent.push(await send(channel.id, { embeds: [{ description: line, image: { url: image.url } }] }));
    canary.get(link.id).m = sent[0].id;
    canary.get(image.id).m = sent[1].id;
    await Promise.race([sleep(PROBE_WINDOW_MS), firstCopy.then(() => sleep(700))]);
  } finally {
    off();
    setTimeout(() => ids.forEach((id) => active.delete(id)), 2000);
    if (!keep) for (const m of sent) remove(channel.id, m.id);
  }
  const posts = ids.map((id) => canary.posts(id));
  const copies = posts.map((p) => Math.max(0, p.length - 1));
  const delays = posts.filter((p) => p.length > 1).map((p) => p[1].t - p[0].t);
  const out = {
    verdict: copies[0] + copies[1] > 0 ? 'copied' : posts.every((p) => p.length === 0) ? 'nofetch' : 'clean',
    link: copies[0], image: copies[1], delayMs: delays.length ? Math.min(...delays) : null,
  };
  log(`probe #${channel.name} (${why}): ${out.verdict} link+${out.link} image+${out.image}`);
  return out;
}

function probeText(channel, r) {
  if (r.verdict === 'copied') {
    const how = [r.link && 'the link', r.image && 'the embed image'].filter(Boolean).join(' and ');
    return `**Relayed.** <#${channel.id}> is being copied: ${how} was posted again somewhere else on Discord ${(r.delayMs / 1000).toFixed(1)} s after I posted it.`;
  }
  if (r.verdict === 'nofetch') return `**No result.** Discord never fetched the canary from <#${channel.id}>, so the canary address (${CANARY_BASE}) is not reachable from the internet.`;
  return `**No copy seen** in <#${channel.id}>. Nothing reposted the canaries within ${Math.round(PROBE_WINDOW_MS / 1000)} s. A relay that strips links and embed images cannot be seen this way; a slower copy will be reported when it happens.`;
}

// A canary fetched outside a running probe: somebody (or something) posted it again later, or took it elsewhere.
function onCanaryHit(id, c, rec, nth) {
  if (c.k === 'r') return onReceipt(id, c, rec);
  if (rec.c === 'view' || rec.c === 'browser') return;
  if (c.u) return onReaderLinkHit(id, c, rec);
  if (rec.c === 'discord' && (nth < 2 || active.has(id))) return;
  const key = id + rec.c;
  if (Date.now() - (alerted.get(key) || 0) < 600000) return;
  if (alerted.size > 2000) alerted.clear();
  alerted.set(key, Date.now());
  const guild = gw.guilds.get(c.g);
  if (!guild) return;
  const where = `The canary I posted in <#${c.c}> ${stamp(c.at, 'R')}`;
  const text = rec.c === 'discord'
    ? `**Canary posted again.** ${where} was posted again somewhere on Discord (post ${nth}, ${span(rec.t - c.at)} after mine). Somebody or something copied that message out of the channel.`
    : `**Canary left Discord.** ${where} was fetched by ${rec.c === 'Script' ? 'a script or bot' : rec.c}${rec.cc ? ` from ${rec.cc}` : ''} (address ${rec.ip || 'unknown'}, agent \`${(rec.ua || 'none').replace(/`/g, "'")}\`).`;
  report(guild, text).catch((e) => log('alert: ' + e.message));
}
// The link in one reader's copy of a click-to-view message. The copy is shown with link previews off, so Discord
// does not fetch the link for the reader: a fetch by Discord means that copy was posted somewhere, even seconds
// later, and a fetch by another service means it left Discord.
// A read receipt (src/census.mjs): the footer picture of one message, fetched the first time an app drew it.
function onReceipt(id, c, rec) {
  if (rec.c === 'discord') return;
  if (rec.c !== 'view') return onReaderLinkHit(id, c, rec); // fetched straight from here, not through Discord
  if (!firstView(c, rec)) return;
  const guild = gw.guilds.get(c.g);
  if (guild && guild.members.has(c.u)) ledger.note(guild.id, c.u, SIGN.seen);
  if (c.why === 'press') {
    const gate = d0.gates[c.gate];
    if (gate) (gate.shown ||= {})[c.u] = (gate.shown[c.u] || 0) + 1;
  }
  store.save();
}

function onReaderLinkHit(id, c, rec) {
  const key = id + rec.c;
  if (Date.now() - (alerted.get(key) || 0) < 600000) return;
  alerted.set(key, Date.now());
  const guild = gw.guilds.get(c.g);
  if (!guild) return;
  const m = guild.members.get(c.u);
  const whose = `<@${c.u}> (${m ? displayName(m) : c.u})`;
  const text = rec.c === 'discord'
    ? `**A reader's copy was posted again.** ${c.k === 'r' ? 'A picture' : 'The link'} in ${whose}'s copy of the click-to-view message in <#${c.c}> was posted somewhere on Discord ${span(rec.t - c.at)} after they read it. Only that account was ever shown this link.`
    : `**A reader's copy left Discord.** ${c.k === 'r' ? 'A picture' : 'The link'} in ${whose}'s copy of the click-to-view message in <#${c.c}> was fetched by ${rec.c === 'Script' ? 'a script or bot' : rec.c}${rec.cc ? ` from ${rec.cc}` : ''} (address ${rec.ip || 'unknown'}, agent \`${(rec.ua || 'none').replace(/`/g, "'")}\`). Only that account was ever shown this link.`;
  report(guild, text).catch((e) => log('alert: ' + e.message));
}
if (canary) canary.onHit(onCanaryHit);

// ---------------------------------------------------------------------------------------------- saved permissions
// Hunts (which changed a channel's permissions) are gone with the commands. A channel whose permissions an old
// hunt saved before it was interrupted still gets them back at startup.

async function restorePending() {
  for (const [cid, original] of Object.entries(d0.restore)) {
    try {
      await rest.call('PATCH', `/channels/${cid}`, { permission_overwrites: original }, 'CI Bot: putting permissions back after an interrupted hunt');
      log(`restored the permissions of channel ${cid} after an interrupted hunt`);
    } catch (e) { log(`could not restore channel ${cid}: ${e.message}`); if (e.status !== 404) continue; }
    delete d0.restore[cid];
  }
  store.flush();
}

// ---------------------------------------------------------------------------------------------- sentinel
// Channels in SENTINELS are probed about every so many hours, at uneven times. Only a copy is reported.

let sentinelBusy = false;
async function sentinelTick() {
  if (sentinelBusy || !canary) return;
  sentinelBusy = true;
  try {
    for (const guild of gw.guilds.values()) {
      if (!guild.ready || !allowed(guild.id)) continue;
      const s = settings(guild.id);
      const synced = syncSentinels(s.sentinel, SENTINELS, (cid) => guild.channels.has(cid));
      if (JSON.stringify(synced) !== JSON.stringify(s.sentinel || {})) { s.sentinel = synced; store.save(); }
      for (const [cid, x] of Object.entries(s.sentinel || {})) {
        if (Date.now() < x.next) continue;
        x.next = Date.now() + x.hours * 3600000 * (0.7 + Math.random() * 0.6); // never on the dot
        store.save();
        const channel = guild.channels.get(cid);
        try {
          const r = await probe(guild, channel, { why: 'sentinel' });
          if (r.verdict !== 'clean') await report(guild, probeText(channel, r));
        } catch (e) { log(`sentinel #${channel.name}: ${e.message}`); }
      }
    }
  } finally { sentinelBusy = false; }
}

// ---------------------------------------------------------------------------------------------- joins and leaves

async function joinSource(gid, uid) {
  try {
    const r = await rest.call('POST', `/guilds/${gid}/members-search`, { and_query: { user_id: { or_query: [uid] } }, limit: 1 });
    return (r.members || [])[0] || null;
  } catch { return null; } // needs Manage Server; the card is still worth posting without it
}

async function onJoin(d) {
  const guild = gw.guilds.get(d.guild_id);
  if (!guild) return;
  const seen = (settings(guild.id).seen ||= {});
  const before = seen[d.user.id] || null;
  seen[d.user.id] = { n: ((before && before.n) || 0) + 1, left: before ? before.left : null };
  store.save();
  const ch = joinChannel(guild);
  if (!ch) return;
  let src = null;
  for (const wait of [1200, 4000]) { // the search index is a moment behind the join
    await sleep(wait);
    src = await joinSource(guild.id, d.user.id);
    if (src && src.join_source_type != null) break;
  }
  const m = guild.members.get(d.user.id) || { id: d.user.id, username: d.user.username, roles: [], joined_at: d.joined_at };
  await send(ch.id, { embeds: [memberCard(guild, m, { title: 'Member joined', src, before, newDays: NEW_DAYS })] });
}

async function onLeave(d) {
  const guild = gw.guilds.get(d.guild_id);
  if (!guild) return;
  const seen = (settings(guild.id).seen ||= {});
  (seen[d.user.id] ||= { n: 1 }).left = Date.now();
  store.save();
  const ch = joinChannel(guild);
  if (!ch) return;
  const was = d.was;
  const roles = was ? was.roles.map((id) => guild.roles.get(id)).filter(Boolean).map((r) => r.name) : [];
  const stayed = was && was.joined_at ? `, in the server for ${span(Date.now() - Date.parse(was.joined_at))}` : '';
  await send(ch.id, { embeds: [{
    color: 0x3a3834,
    description: `**Member left:** <@${d.user.id}> **${was ? displayName(was) : d.user.username}** (\`${d.user.username}\`, id ${d.user.id})${stayed}`
      + (roles.length ? `\nRoles: ${roles.join(', ').slice(0, 900)}` : ''),
  }] });
}

// ---------------------------------------------------------------------------------------------- presence watch
// The one thing a silent relay cannot avoid showing: its session. See src/presence.mjs.

const sessions = new Sessions(d0.sessions);
const listed = new Map(); // server id -> user ids in the member list Discord is sending right now

function presenceSynced(gid) {
  const guild = gw.guilds.get(gid);
  const seen = listed.get(gid) || new Set();
  listed.delete(gid);
  if (!guild) return;
  // Whoever the list leaves out went offline while the bot was not looking.
  const present = new Set(seen);
  for (const uid of sessions.users.keys()) if (!guild.members.has(uid)) present.add(uid);
  sessions.missing(present);
}

function onPresence(d) {
  const guild = gw.guilds.get(d.guild_id);
  const m = guild && guild.members.get(d.user.id);
  if (d.chunk) { if (!listed.has(d.guild_id)) listed.set(d.guild_id, new Set()); listed.get(d.guild_id).add(d.user.id); }
  if (!m || m.bot) return;
  const saw = sessions.see(m.id, d.client_status, Date.now(), Boolean(d.chunk));
  if (saw.idle) ledger.note(guild.id, m.id, SIGN.idle);
  if (saw.split) report(guild, `**Two sessions.** <@${m.id}> (${displayName(m)}) is active on the web app while their desktop app is idle: a second session is open on that account.`).catch(() => {});
}

function sessionLine(guild, row) {
  const m = guild.members.get(row.uid);
  const life = ledger.get(guild.id, row.uid);
  return `<@${row.uid}> ${displayName(m)}: ${row.platform}, ${row.running ? `online for ${span(row.ms)} and counting` : `was online for ${span(row.ms)}`}`
    + (row.blips ? `, ${row.blips} reconnect(s) of a few seconds` : '')
    + (life ? '' : ', no other sign of life');
}

function presenceTick() {
  for (const row of sessions.due(ALWAYS_ON_MS)) {
    for (const guild of gw.guilds.values()) {
      const m = guild.members.get(row.uid);
      if (!m || !allowed(guild.id)) continue;
      report(guild, `**Never idle.** <@${row.uid}> (${displayName(m)}) has been online on ${row.platform} for ${span(row.ms)} without going idle once${row.blips ? `, with ${row.blips} reconnect(s) of a few seconds` : ''}. Discord's own apps go idle after a few minutes without input and go offline when closed; a program holding the session does neither, whatever status the owner picked.`).catch(() => {});
    }
  }
  d0.sessions = sessions.toJSON();
  store.save();
}

// ---------------------------------------------------------------------------------------------- verification
// A member signs in with Discord on the bot's page (src/verify.mjs). The bot then knows which other servers the
// account is in and which accounts came from the same browser, gives the role, and reports what stands out.
// The role is VERIFY_ROLE (or the one saved earlier by the old /ci verify); members reach the page through a link
// to <CANARY_BASE>/verify?g=<server id> posted anywhere in the server.

const verifyRole = (guild) => VERIFY_ROLES.find((id) => guild.roles.has(id)) || settings(guild.id).verifyRole || null;
const watchList = (gid) => VERIFY_WATCH || settings(gid).watch || [];

const verify = canary ? new Verify(store, {
  base: CANARY_BASE,
  appId: () => gw.appId,
  known: (gid) => gw.guilds.has(gid) && allowed(gid) && Boolean(verifyRole(gw.guilds.get(gid))),
  onDone: onVerified,
}) : null;

const mentionList = (guild, list) => list.slice(0, 10).map((id) => { const m = guild.members.get(id); return `<@${id}>${m ? ` (${displayName(m)})` : ' (not in this server)'}`; }).join(', ');

async function onVerified(v) {
  const guild = gw.guilds.get(v.gid);
  const m = guild && guild.members.get(v.uid);
  if (!m) { verify.forget(v.gid, v.uid); return 'This account is not a member of the server. Join first, then verify.'; }
  ledger.note(guild.id, m.id, SIGN.command);
  let role = '';
  try {
    await rest.call('PUT', `/guilds/${guild.id}/members/${m.id}/roles/${verifyRole(guild)}`, undefined, 'CI Bot: verified');
  } catch (e) { role = ` I could not give the role (${e.message}): it must be below my own role, and I need Manage Roles.`; }
  const watched = watchList(guild.id).filter((id) => v.rec.guilds[id]).map((id) => `**${v.rec.guilds[id]}** (${id})`);
  const lines = [];
  if (watched.length) lines.push(`**In a watched server.** <@${m.id}> (${displayName(m)}) is also a member of ${watched.join(', ')}.`);
  if (v.sameDevice.length) lines.push(`**Same browser.** <@${m.id}> (${displayName(m)}) verified from the browser that ${mentionList(guild, v.sameDevice)} verified from: one person, several accounts.`);
  if (v.sameAddress.length) lines.push(`**Same address.** <@${m.id}> (${displayName(m)}) verified from the internet address that ${mentionList(guild, v.sameAddress)} used. One household, one office, or one person.`);
  if (role) lines.push(`**Verified, role not given.** <@${m.id}>.${role}`);
  if (lines.length) await report(guild, lines.join('\n')).catch((e) => log('alert: ' + e.message));
  return role ? 'Verified. The staff has been told to give you access.' : 'Verified. You can close this page and go back to Discord.';
}

// ---------------------------------------------------------------------------------------------- no commands
// The bot has no slash commands. Its old /ci is deleted from each server once (src/commands.mjs); what the
// commands showed is reported by itself, and the click-to-view trace is for the relays page (internal API below).

const respond = (i, type, data) => rest.call('POST', `/interactions/${i.id}/${i.token}/callback`, { type, data });

async function dropLegacyCommand(guild) {
  const s = settings(guild.id);
  if (s.cmdGone) return;
  const removed = await removeLegacyCommand(rest, gw.appId, guild.id);
  if (removed) log(`removed the old /${LEGACY_COMMAND} command in ${guild.name}`);
  delete s.cmd;
  s.cmdGone = true;
  store.save();
}

// ---------------------------------------------------------------------------------------------- internal API
// For the relays page: click-to-view messages, posting one, and whose copy a leaked text is (src/api.mjs).

const look = {
  guild: (gid) => { const g = gw.guilds.get(gid); return g ? g.name : null; },
  channel: (gid, cid) => { const c = gw.guilds.get(gid) && gw.guilds.get(gid).channels.get(cid); return c ? c.name : null; },
  member: (gid, uid) => { const m = gw.guilds.get(gid) && gw.guilds.get(gid).members.get(uid); return m ? displayName(m) : null; },
};
const myGates = () => Object.fromEntries(Object.entries(d0.gates).filter(([, x]) => allowed(x.g)));

// Posts a click-to-view message. Each reader who presses View gets a copy marked as theirs: wording ({one|other}
// in the text), spacing and a reference code, and with `link` a canary address of their own.
async function postGate({ channel: cid, text: raw, title, link }) {
  const guild = [...gw.guilds.values()].find((g) => allowed(g.id) && g.channels.has(String(cid)));
  if (!guild) throw new ApiError(400, 'channel is not a channel of a server this bot works in');
  const channel = guild.channels.get(String(cid));
  const text = plain(raw || '').slice(0, 1800);
  if (!text) throw new ApiError(400, 'text is required');
  const me = guild.members.get(gw.user.id);
  if (!me || (channelPerms(guild, channel, me) & (P.VIEW | P.SEND)) !== (P.VIEW | P.SEND)) throw new ApiError(400, `the bot cannot post in #${channel.name}`);
  const id = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x');
  const msg = await send(channel.id, {
    content: title ? plain(title).slice(0, 300) : 'A message for this channel only. Press the button to read it.',
    components: [{ type: 1, components: [{ type: 2, style: 2, label: 'View', custom_id: `ci:gate:${id}` }] }],
  });
  d0.gates[id] = { g: guild.id, c: channel.id, m: msg.id, at: Date.now(), text, presses: {}, alerted: {}, link: Boolean(link && canary) };
  store.save();
  return { id, guild: guild.id, channel: channel.id, message: msg.id, link: d0.gates[id].link };
}

const api = apiRoute({
  key: (env.CIBOT_API_KEY || '').trim(),
  log,
  routes: {
    'GET /api/v1/gates': async () => ({ gates: gateRows(myGates(), look) }),
    'POST /api/v1/trace': async (body) => {
      if (typeof body.found !== 'string' || !body.found.trim()) throw new ApiError(400, 'found is required: a reference code or the leaked text');
      return { hits: traceRows(d0.secret, myGates(), body.found.slice(0, 4000), look) };
    },
    'POST /api/v1/gate': postGate,
  },
});

// Test hook, off unless CIBOT_DEBUG=1: plays Discord's side from this machine.
//   POST http://127.0.0.1:<port>/debug/ci  {"guild": "...", "channel": "...", "sub": "probe"}
// Subs: probe (one probe of the channel), draw (an app showing a press's answer: {"gate", "user"}),
// join / leave (replays a member's card: {"user"}).
async function debugRoute(req, res, path) {
  if (env.CIBOT_DEBUG !== '1' || path !== '/debug/ci' || req.method !== 'POST') return false;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) || req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) return false;
  let body = '';
  for await (const chunk of req) body += chunk;
  let out;
  try {
    const q = JSON.parse(body);
    const guild = gw.guilds.get(q.guild);
    if (!guild) throw new Error('no such server');
    if (q.sub === 'probe') {
      const channel = guild.channels.get(q.channel);
      if (!channel) throw new Error('no such channel');
      out = probeText(channel, await probe(guild, channel, { why: 'probe' }));
    } else if (q.sub === 'draw') { // what an app does when it shows the message: ask Discord's proxy for the footer picture
      const msg = await rest.call('GET', `/webhooks/${gw.appId}/${lastPress.get(`${q.gate}:${q.user}`)}/messages/@original`);
      const r = await fetch(msg.embeds[0].footer.proxy_icon_url);
      out = `proxy answered ${r.status}`;
    } else if (q.sub === 'join' || q.sub === 'leave') {
      const m = guild.members.get(q.user);
      if (!m) throw new Error('no such member');
      const d = { guild_id: guild.id, user: { id: m.id, username: m.username }, joined_at: m.joined_at, was: m };
      await (q.sub === 'join' ? onJoin(d) : onLeave(d));
      out = 'posted';
    } else throw new Error('unknown sub');
  } catch (e) { out = `**Could not do that:** ${e.message}`; }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ out }));
  return true;
}

// A press on a click-to-view message: show the text, marked as this reader's copy, and keep count.
// With `link` on, each reader's copy ends with an address made for that reader alone.
function readerLink(gate, id, uid) {
  if (!gate.link || !canary) return '';
  gate.links ||= {};
  if (!gate.links[uid] || !canary.get(gate.links[uid].id)) gate.links[uid] = canary.create('v', { g: gate.g, c: gate.c, why: 'reader', u: uid, gate: id });
  // In angle brackets: Discord never previews such a link, so it fetches it only when a copy is posted bare.
  return `\n<${gate.links[uid].url}>`;
}

// A person's app draws the answer within a second or two of the press. Nothing drawn after a while means no app
// was there to draw it: a program pressed. (A person who turned embeds off in their settings looks the same,
// which is rare and is said in the alert.)
const SHOWN_WAIT_MS = Number(env.SHOWN_WAIT_SECONDS || 45) * 1000;
const lastPress = new Map(); // test hook only: the last press's token per gate and account

async function pressNotShown(id, uid, receiptId) {
  const gate = d0.gates[id];
  const c = canary.get(receiptId);
  if (!gate || !c || c.hits.some((h) => h.c === 'view')) return;
  const n = ((gate.blind ||= {})[uid] = (gate.blind[uid] || 0) + 1);
  store.save();
  const guild = gw.guilds.get(gate.g);
  if (!guild || n !== 1) return;
  const m = guild.members.get(uid);
  const life = ledger.get(gate.g, uid);
  await report(guild, `**Pressed, never shown.** <@${uid}> (${m ? displayName(m) : uid}) pressed View on the click-to-view message in <#${gate.c}>, and no Discord app displayed the answer in the ${span(SHOWN_WAIT_MS)} after. A person's app shows it at once; a program that presses for an account shows nothing. ${life && life.kinds.includes('opened a message in their app') ? 'This account has displayed other messages before, so it may be a person with embeds turned off.' : 'I have never seen this account display a message.'}`);
}

async function onGatePress(i, id) {
  const gate = d0.gates[id];
  if (!gate) return respond(i, 4, { content: 'This message is no longer available.', flags: 64 });
  const uid = i.member.user.id;
  const now = Date.now();
  const times = (gate.presses[uid] ||= []);
  times.push(now);
  // An account that reads while it shows as offline: invisible, or a session that hides itself.
  const p = sessions.get(uid);
  if ((gw.intents & INTENT.PRESENCES) && (!p || PLATFORMS.every((k) => !p[k] || p[k].s === 'offline'))) (gate.off ||= {})[uid] = (gate.off[uid] || 0) + 1;
  if (times.length > 100) times.shift();
  store.save();
  // The reference code sits in an embed footer whose picture is this press's read receipt.
  const receipt = canary ? canary.create('r', { g: gate.g, c: gate.c, why: 'press', u: uid, gate: id }) : null;
  const ref = `Ref ${refCode(d0.secret, id, uid)}`;
  // The reader's own link is in the text in angle brackets (no preview, so Discord does not fetch it for them). A
  // follow-up message with previews turned off was fetched all the same (measured), which named every reader.
  await respond(i, 4, { ...quiet, flags: 64, content: personal(d0.secret, id, uid, gate.text) + readerLink(gate, id, uid) + (receipt ? '' : `\n-# ${ref}`), embeds: receipt ? [{ color: 0x3a3834, footer: { text: ref, icon_url: receipt.url } }] : [] });
  if (receipt) {
    if (env.CIBOT_DEBUG === '1') lastPress.set(`${id}:${uid}`, i.token);
    setTimeout(() => pressNotShown(id, uid, receipt.id).catch((e) => log('receipt: ' + e.message)), SHOWN_WAIT_MS).unref();
  }
  const today = times.filter((t) => now - t < 86400000).length;
  const guild = gw.guilds.get(gate.g);
  if (guild && today >= GATE_REPEATS && today >= (gate.alerted[uid] || 0) * 3) {
    gate.alerted[uid] = today;
    const m = guild.members.get(uid);
    await report(guild, `**One account, many readers.** <@${uid}> (${m ? displayName(m) : uid}) has pressed View on the click-to-view message in <#${gate.c}> ${today} times in ${span(now - times[times.length - today])}. A person presses once or twice. A relay that mirrors buttons presses once for every reader on its side.`);
  }
  return undefined;
}

async function onButton(i) {
  const id = (i.data && i.data.custom_id) || '';
  const g = /^ci:gate:([A-Za-z0-9]+)$/.exec(id);
  if (g) return onGatePress(i, g[1]);
  return undefined; // not ours (the application may have other buttons)
}

// ---------------------------------------------------------------------------------------------- wiring

async function onEvent(t, d) {
  switch (t) {
    case 'READY':
      gw.appId = d.application.id;
      log(`connected as ${d.user.username} (${d.user.id}), ${d.guilds.length} server(s)`);
      break;
    case 'GUILD_CREATE':
      if (!d.unavailable) await dropLegacyCommand(d).catch((e) => log(`could not remove the old /${LEGACY_COMMAND} in ${d.name}: ${e.message}`));
      break;
    case 'GUILD_READY': if (gw.intents & INTENT.PRESENCES) presenceSynced(d.guild_id); break;
    case 'GUILD_MEMBER_ADD': if (allowed(d.guild_id)) await onJoin(d); break;
    case 'GUILD_MEMBER_REMOVE': if (allowed(d.guild_id)) { ledger.forget(d.guild_id, d.user.id); if (![...gw.guilds.values()].some((g) => g.id !== d.guild_id && g.members.has(d.user.id))) sessions.forget(d.user.id); await onLeave(d); } break;
    case 'MESSAGE_CREATE': if (d.guild_id && !d.webhook_id && d.author && !d.author.bot) ledger.note(d.guild_id, d.author.id, SIGN.message); break;
    case 'TYPING_START': if (d.guild_id) ledger.note(d.guild_id, d.user_id, SIGN.typing); break;
    case 'MESSAGE_REACTION_ADD': if (d.guild_id) ledger.note(d.guild_id, d.user_id, SIGN.reaction); break;
    case 'VOICE_STATE_UPDATE': if (d.guild_id && d.channel_id) ledger.note(d.guild_id, d.user_id, SIGN.voice); break;
    case 'PRESENCE_UPDATE': if (allowed(d.guild_id)) onPresence(d); break;
    case 'INTERACTION_CREATE':
      // Pressing a click-to-view button is not a sign of life: a relay that mirrors buttons does it too.
      if (d.guild_id && d.member && !/^ci:gate:/.test((d.data && d.data.custom_id) || '')) ledger.note(d.guild_id, d.member.user.id, SIGN.command);
      // Discord may still offer the old /ci for a moment after it is deleted.
      if (d.type === 2 && d.data.name === LEGACY_COMMAND) await respond(d, 4, { content: 'This bot has no commands any more: it reports by itself.', flags: 64 });
      else if (d.type === 3) await onButton(d);
      break;
    default:
  }
}

async function main() {
  if (canary) {
    canary.route = async (req, res, path) => (await api(req, res, path)) || (await verify.route(req, res, path)) || debugRoute(req, res, path);
    canary.health = () => ({ discord: gw.session ? 'connected' : 'connecting', servers: gw.guilds.size });
    await canary.listen(PORT, env.BIND || '0.0.0.0');
    log(`canary server on port ${PORT}, public address ${CANARY_BASE}`);
    canary.prune();
    setInterval(() => canary.prune(), 6 * 3600000).unref();
  } else log('CANARY_BASE is not set: joins, leaves and presence only');
  const pruneGates = () => {
    const keep = Number(env.CANARY_DAYS || 30) * 86400000;
    for (const [id, x] of Object.entries(d0.gates)) if (Date.now() - x.at > keep) delete d0.gates[id];
    store.save();
  };
  pruneGates();
  setInterval(pruneGates, 6 * 3600000).unref();
  await restorePending();
  gw.start();
  setInterval(() => sentinelTick().catch((e) => log('sentinel: ' + e.message)), 60000).unref();
  setInterval(presenceTick, 5 * 60000).unref();
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  gw.stop();
  if (canary) canary.close();
  d0.sessions = sessions.toJSON();
  store.flush();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('unhandledRejection', (e) => log('unhandled: ' + (e && e.message)));

main().catch((e) => { log('fatal: ' + e.message); process.exit(1); });
