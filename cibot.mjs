#!/usr/bin/env node
// CI Bot: finds relays and leakers in a Discord server.
//   node --env-file=.env cibot.mjs        (settings: see README.md)
import crypto from 'node:crypto';
import { Rest, Gateway, INTENT, sleep } from './src/discord.mjs';
import { Canary } from './src/canary.mjs';
import { Store } from './src/store.mjs';
import { hunt, HuntStopped } from './src/hunt.mjs';
import { P, channelPerms, viewers, withOverwrites } from './src/perms.mjs';
import { COMMAND, optionsOf } from './src/commands.mjs';
import { stamp, span, displayName, memberCard, snowflakeMs } from './src/cards.mjs';
import { Ledger, SIGN } from './src/ledger.mjs';
import { refCode, markBits, watermark, plain, trace } from './src/gate.mjs';

const env = process.env;
const TOKEN = env.CIBOT_TOKEN;
if (!TOKEN) { console.error('CIBOT_TOKEN is not set.'); process.exit(2); }
const CANARY_BASE = (env.CANARY_BASE || '').trim();
const PORT = Number(env.PORT || 8895);
const ONLY_GUILDS = (env.GUILD_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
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

function textChannel(guild, id, name) {
  const byId = id && guild.channels.get(id);
  if (byId) return byId;
  return [...guild.channels.values()].find((c) => c.type === 0 && c.name === name) || null;
}
const joinChannel = (guild) => textChannel(guild, settings(guild.id).joins, 'system-messages');
const logChannel = (guild) => textChannel(guild, settings(guild.id).log, 'ci-log') || joinChannel(guild);
async function report(guild, payload) {
  const ch = logChannel(guild);
  if (!ch) return log(`no channel to report in for ${guild.name}: use /ci set`);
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
    return `**Relayed.** <#${channel.id}> is being copied: ${how} was posted again somewhere else on Discord ${(r.delayMs / 1000).toFixed(1)} s after I posted it. Run \`/ci hunt\` there to find the account.`;
  }
  if (r.verdict === 'nofetch') return `**No result.** Discord never fetched the canary from <#${channel.id}>, so the canary address (${CANARY_BASE}) is not reachable from the internet.`;
  return `**No copy seen** in <#${channel.id}>. Nothing reposted the canaries within ${Math.round(PROBE_WINDOW_MS / 1000)} s. A relay that strips links and embed images cannot be seen this way (use \`/ci hunt\` with mode manual if you can see where copies go); a slower copy will be reported when it happens.`;
}

// A canary fetched outside a running probe: somebody (or something) posted it again later, or took it elsewhere.
function onCanaryHit(id, c, rec, nth) {
  if (rec.c === 'view' || rec.c === 'browser') return;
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
if (canary) canary.onHit(onCanaryHit);

// ---------------------------------------------------------------------------------------------- hunts

const hunts = new Map(); // server id -> { channel, cancelled, waiting, lines, message }

async function putOverwrites(channelId, overwrites, reason) {
  return rest.call('PATCH', `/channels/${channelId}`, { permission_overwrites: overwrites }, reason);
}

async function restorePending() {
  for (const [cid, original] of Object.entries(d0.restore)) {
    try {
      await putOverwrites(cid, original, 'CI Bot: putting permissions back after an interrupted hunt');
      log(`restored the permissions of channel ${cid} after an interrupted hunt`);
    } catch (e) { log(`could not restore channel ${cid}: ${e.message}`); if (e.status !== 404) continue; }
    delete d0.restore[cid];
  }
  store.flush();
}

const RESULT_TEXT = {
  'no-relay': 'No copy seen, so there is nothing to hunt: no relay is copying this channel through links or embed images right now. If you can see where copies end up, run the hunt again with mode manual.',
  'among-fixed': 'Still copied with the channel hidden from every member it can be hidden from. The relay is on an account that sees every channel whatever the permissions say (the owner or an administrator), and it does not react to permission changes. Take Administrator away from the accounts that do not need it and hunt again.',
  'stops-on-any-change': 'The relay stops copying whenever the permissions of the channel change, whoever they concern, so halving cannot single out its account. It is one of the accounts below. Use mode manual with a long gap between rounds, or move suspects out by role.',
  quiet: 'The relay stopped copying when the permissions of the group below were changed, and it had not started again when I gave up waiting. If it only watches its own account it is one of them; if it stops on any change it can be anyone who sees the channel.',
  inconclusive: 'The canaries gave contradicting answers three times, so I stopped rather than guess. The relay may be going on and off by itself, or more than one relay is copying the channel.',
  'not-found': 'The canary was still copied with the channel hidden from every member in turn. More than one relay is copying it, or the copy is made by something that is not a member (a followed announcement channel, a webhook or an integration).',
};

function huntReport(guild, channel, r) {
  const lines = [];
  if (r.result === 'found') {
    const m = guild.members.get(r.id);
    lines.push(`**Relay account found in <#${channel.id}>: <@${r.id}>** (${m ? displayName(m) : 'left the server'}, id ${r.id})`);
    lines.push(r.how === 'hidden'
      ? 'The canaries stopped being copied when the channel was hidden from this account, and were copied again when it could see the channel.'
      : 'The relay stopped copying the moment a permission overwrite named this account, carried on when only other members were changed, and stopped again when this account was named a second time. That is a relay protecting itself, and it is how it gave itself away.');
  } else {
    lines.push(`**Hunt in <#${channel.id}>: ${r.result === 'no-relay' ? 'nothing to find' : 'not narrowed to one account'}**`);
    lines.push(RESULT_TEXT[r.result]);
    if (r.suspects && r.suspects.length) lines.push(`Accounts: ${r.suspects.slice(0, 40).map((id) => `<@${id}>`).join(' ')}${r.suspects.length > 40 ? ` and ${r.suspects.length - 40} more` : ''}`);
  }
  if (r.rounds.length) lines.push('', ...r.rounds.map((x) => `${x.n}. ${x.label}: ${x.result === 'copied' ? 'still copied' : 'not copied'}`));
  return lines.join('\n').slice(0, 1900);
}

async function startHunt(guild, channel, { mode, roleId, quietDays, reportIn }) {
  if (hunts.has(guild.id)) throw new Error('A hunt is already running in this server. `/ci stop` ends it.');
  const me = guild.members.get(gw.user.id);
  const mine = me ? channelPerms(guild, channel, me) : 0n;
  if (!(mine & P.MANAGE_ROLES)) throw new Error(`I need Manage Permissions in #${channel.name} to hide it from members.`);
  let { hideable, fixed } = viewers(guild, channel, [gw.user.id]);
  if (roleId) {
    const has = (id) => guild.members.get(id).roles.includes(roleId);
    hideable = hideable.filter(has);
    fixed = fixed.filter(has);
  }
  if (quietDays) {
    const q = new Set(ledger.quiet(guild.id, [...hideable, ...fixed], quietDays).quiet);
    hideable = hideable.filter((id) => q.has(id));
    fixed = fixed.filter((id) => q.has(id));
  }
  if (!hideable.length && !fixed.length) throw new Error('Nobody to test: no member who matches can see the channel.');
  const fresh = await rest.call('GET', `/channels/${channel.id}`);
  const original = fresh.permission_overwrites.map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny }));
  const manual = mode === 'manual';
  const h = { channel: channel.id, cancelled: false, waiting: null, lines: [], message: null, editing: Promise.resolve() };
  hunts.set(guild.id, h);

  const note = (text) => {
    log(`hunt #${channel.name}: ${text}`);
    h.lines.push(text);
    const content = `**Hunt in <#${channel.id}>** (${manual ? 'manual' : 'automatic'})\n${h.lines.slice(-14).join('\n')}`.slice(0, 1900);
    h.editing = h.editing.then(async () => {
      if (!h.message) h.message = await send(reportIn, { content });
      else await rest.call('PATCH', `/channels/${reportIn}/messages/${h.message.id}`, { content });
    }).catch((e) => log('hunt note: ' + e.message));
  };

  const askOperator = async () => {
    const code = crypto.randomBytes(3).toString('hex').toUpperCase();
    const line = settings(guild.id).text || DEFAULT_TEXT;
    const mark = await send(channel.id, { content: `${line} \`${code}\`` });
    const ask = await send(reportIn, {
      content: `Check \`${code}\` is now in <#${channel.id}>. Did it show up on the relay's side?`,
      components: [{ type: 1, components: [
        { type: 2, style: 3, label: 'Seen there', custom_id: `ci:ans:${guild.id}:1` },
        { type: 2, style: 2, label: 'Not seen', custom_id: `ci:ans:${guild.id}:0` },
      ] }],
    });
    try {
      const seen = await new Promise((resolve, reject) => { h.waiting = { resolve, reject }; });
      await rest.call('PATCH', `/channels/${reportIn}/messages/${ask.id}`, { content: `Check \`${code}\`: ${seen ? 'seen on the relay' : 'not seen'}.`, components: [] });
      return seen ? 'copied' : 'clean';
    } finally {
      h.waiting = null;
      remove(channel.id, mark.id);
    }
  };

  const world = {
    probe: manual ? askOperator : async () => (await probe(guild, channel, { why: 'hunt' })).verdict,
    apply: async (ids, how) => {
      d0.restore[channel.id] = original;
      store.flush();
      let next;
      if (how === 'touch') { // a change that concerns no suspect: flip Add Reactions on my own overwrite
        next = withOverwrites(original, [gw.user.id], 'mark');
        const own = next.find((o) => o.type === 1 && o.id === gw.user.id);
        own.allow = String(BigInt(own.allow) ^ (1n << 6n));
      } else next = withOverwrites(original, ids, how);
      await putOverwrites(channel.id, next, 'CI Bot: relay hunt round');
    },
    restore: () => putOverwrites(channel.id, original, 'CI Bot: relay hunt round over'),
    sleep: async (ms) => { // long waits end early when the hunt is stopped
      const until = Date.now() + ms;
      while (Date.now() < until && !h.cancelled) await sleep(Math.min(1000, until - Date.now()));
    },
    now: () => Date.now(),
    note,
    cancelled: () => h.cancelled,
  };

  (async () => {
    let text;
    try {
      const r = await hunt(world, { hideable, fixed }, manual ? { cleanRepeats: 1 } : {});
      text = huntReport(guild, channel, r);
      const s = settings(guild.id);
      (s.hunts ||= []).push({ at: Date.now(), c: channel.id, result: r.result, id: r.id || null, how: r.how || null });
      s.hunts = s.hunts.slice(-20);
    } catch (e) {
      text = e instanceof HuntStopped ? `**Hunt in <#${channel.id}> stopped.** Permissions are back as they were.` : `**Hunt in <#${channel.id}> failed:** ${e.message}`;
    }
    try {
      if (d0.restore[channel.id]) await putOverwrites(channel.id, original, 'CI Bot: relay hunt over');
      delete d0.restore[channel.id];
    } catch (e) { text += `\n**Could not put the permissions of <#${channel.id}> back: ${e.message}**`; }
    store.flush();
    hunts.delete(guild.id);
    log(`hunt #${channel.name} over: ${text.split('\n')[0]}`);
    await h.editing;
    await send(reportIn, { content: text }).catch((e) => log('hunt report: ' + e.message));
  })();
  return { hideable: hideable.length, fixed: fixed.length };
}

function stopHunt(gid) {
  const h = hunts.get(gid);
  if (!h) return false;
  h.cancelled = true;
  if (h.waiting) h.waiting.reject(new HuntStopped('stopped'));
  return true;
}

// ---------------------------------------------------------------------------------------------- sentinel

let sentinelBusy = false;
async function sentinelTick() {
  if (sentinelBusy || !canary) return;
  sentinelBusy = true;
  try {
    for (const guild of gw.guilds.values()) {
      if (!guild.ready || hunts.has(guild.id)) continue;
      for (const [cid, s] of Object.entries(settings(guild.id).sentinel || {})) {
        if (Date.now() < s.next) continue;
        s.next = Date.now() + s.hours * 3600000 * (0.7 + Math.random() * 0.6); // never on the dot
        store.save();
        const channel = guild.channels.get(cid);
        if (!channel) { delete settings(guild.id).sentinel[cid]; continue; }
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
// Two tells of an account that is being run by a program, both visible to a bot:
//   - a desktop or web session that stays "online" for many hours and never once goes idle (the real apps go
//     idle after a few minutes without input);
//   - a web session active while the same account's desktop app sits idle (a second session left open).

const presence = new Map(); // user id -> { desktop: {s, since}, web: {...}, mobile: {...}, flagged: {} }
const listed = new Map(); // server id -> user ids in the member list Discord is sending right now

// The member list after a (re)connect names everyone who is online. Whoever it leaves out went offline while
// the bot was not looking, and must not keep an old "online since".
function presenceSynced(gid) {
  const guild = gw.guilds.get(gid);
  const seen = listed.get(gid) || new Set();
  listed.delete(gid);
  if (!guild) return;
  for (const [uid, p] of presence) {
    if (seen.has(uid) || !guild.members.has(uid)) continue;
    for (const platform of ['desktop', 'web', 'mobile']) if (p[platform] && p[platform].s !== 'offline') p[platform] = { s: 'offline', since: Date.now() };
    p.flagged = {};
  }
}

function onPresence(d) {
  const guild = gw.guilds.get(d.guild_id);
  const m = guild && guild.members.get(d.user.id);
  if (d.chunk) { if (!listed.has(d.guild_id)) listed.set(d.guild_id, new Set()); listed.get(d.guild_id).add(d.user.id); }
  if (!m || m.bot) return;
  const now = Date.now();
  const p = presence.get(d.user.id) || { flagged: {} };
  presence.set(d.user.id, p);
  const cs = d.client_status || {};
  for (const platform of ['desktop', 'web', 'mobile']) {
    const s = cs[platform] || 'offline';
    if (!p[platform] || p[platform].s !== s) {
      if (!d.chunk && p[platform] && p[platform].s === 'online' && s === 'idle') ledger.note(guild.id, m.id, SIGN.idle);
      p[platform] = { s, since: now };
      delete p.flagged[platform];
    }
  }
  if (!d.chunk && p.web.s === 'online' && p.desktop.s === 'idle' && now - (p.flagged.split || 0) > 86400000) {
    p.flagged.split = now;
    report(guild, `**Two sessions.** <@${m.id}> (${displayName(m)}) is active on the web app while their desktop app is idle: a second session is open on that account.`).catch(() => {});
  }
}

function presenceTick() {
  const now = Date.now();
  for (const [uid, p] of presence) {
    for (const platform of ['desktop', 'web']) {
      const s = p[platform];
      if (!s || s.s !== 'online' || now - s.since < ALWAYS_ON_MS || p.flagged[platform]) continue;
      p.flagged[platform] = now;
      for (const guild of gw.guilds.values()) {
        const m = guild.members.get(uid);
        if (!m || !allowed(guild.id)) continue;
        report(guild, `**Never idle.** <@${uid}> (${displayName(m)}) has been online on ${platform} for ${span(now - s.since)} without going idle once. Discord's own apps go idle after a few minutes without input; a program holding the session does not.`).catch(() => {});
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------- commands

const respond = (i, type, data) => rest.call('POST', `/interactions/${i.id}/${i.token}/callback`, { type, data });
const answer = (i, content) => rest.call('PATCH', `/webhooks/${gw.appId}/${i.token}/messages/@original`, { ...quiet, ...(typeof content === 'string' ? { content: content.slice(0, 1990) } : content) });

async function registerCommand(gid) {
  const want = crypto.createHash('sha256').update(JSON.stringify(COMMAND)).digest('hex').slice(0, 16);
  const path = `/applications/${gw.appId}/guilds/${gid}/commands`;
  // One command, added or updated by itself: other commands of the same application are left alone.
  const have = (await rest.call('GET', path)).find((c) => c.name === COMMAND.name);
  if (!have) await rest.call('POST', path, COMMAND);
  else if (settings(gid).cmd !== want) await rest.call('PATCH', `${path}/${have.id}`, COMMAND);
  if (settings(gid).cmd !== want) { settings(gid).cmd = want; store.save(); }
}

async function eveLookup(id) {
  if (!/^\d{1,12}$/.test(id)) return 'A character id is a number.';
  const get = async (url) => {
    const r = await fetch(url, { headers: { 'user-agent': 'cibot (github.com/jacob-dash/DiscordIntelBot)' }, signal: AbortSignal.timeout(10000) });
    return r.ok ? r.json() : null;
  };
  const ch = await get(`https://esi.evetech.net/latest/characters/${id}/`);
  if (!ch) return 'No character with that id.';
  const [corp, ally, zk] = await Promise.all([
    get(`https://esi.evetech.net/latest/corporations/${ch.corporation_id}/`),
    ch.alliance_id ? get(`https://esi.evetech.net/latest/alliances/${ch.alliance_id}/`) : null,
    get(`https://zkillboard.com/api/stats/characterID/${id}/`).catch(() => null),
  ]);
  const blacklist = (env.EVE_BLACKLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const listed = blacklist.includes(ch.name.toLowerCase());
  const lines = [`**${ch.name}**: born ${ch.birthday.slice(0, 10)} (${corp ? corp.name : 'unknown corporation'} in ${ally ? ally.name : 'no alliance'})`];
  if (zk && (zk.shipsDestroyed != null || zk.shipsLost != null)) {
    const kills = zk.shipsDestroyed || 0;
    const losses = zk.shipsLost || 0;
    lines.push(`**Kills**: ${kills} **Losses**: ${losses}`, `**Recruitable**: ${!listed && kills + losses > 30 ? 'yes' : 'no'}`);
  }
  if (listed) lines.push('**Blacklisted**: yes');
  return lines.join('\n');
}

function statusText(guild) {
  const s = settings(guild.id);
  const lines = [];
  const j = joinChannel(guild);
  const l = logChannel(guild);
  lines.push(`Joins and leaves go to ${j ? `<#${j.id}>` : 'nowhere (no #system-messages; use `/ci set`)'}, alerts to ${l ? `<#${l.id}>` : 'nowhere'}.`);
  lines.push(canary ? `Canary address: ${CANARY_BASE}` : 'No canary address (CANARY_BASE is not set): probes and automatic hunts are off.');
  lines.push(gw.intents & INTENT.PRESENCES ? `Presence watch: on (${presence.size} accounts seen).` : 'Presence watch: off.');
  const h = hunts.get(guild.id);
  if (h) lines.push(`A hunt is running in <#${h.channel}>.`);
  const sent = Object.entries(s.sentinel || {});
  if (sent.length) lines.push('Scheduled probes: ' + sent.map(([cid, x]) => `<#${cid}> about every ${x.hours} h (next ${stamp(x.next, 'R')})`).join(', '));
  if (canary) {
    const mine = Object.values(d0.canaries).filter((c) => c.g === guild.id);
    const again = mine.filter((c) => c.hits.filter((x) => x.c === 'discord').length > 1);
    const out = mine.filter((c) => c.hits.some((x) => !['discord', 'view', 'browser'].includes(x.c)));
    const opened = mine.filter((c) => c.hits.some((x) => x.c === 'browser'));
    lines.push(`Canaries in the last ${Math.round(canary.retainMs / 86400000)} days: ${mine.length} posted, ${again.length} posted again somewhere, ${out.length} fetched from outside Discord, ${opened.length} opened in a browser.`);
    for (const c of again.slice(-5)) lines.push(`- <#${c.c}> ${stamp(c.at, 'R')} (${c.why}): posted ${c.hits.filter((x) => x.c === 'discord').length - 1} more time(s)`);
  }
  const gates = Object.values(d0.gates).filter((x) => x.g === guild.id);
  if (gates.length) lines.push(`Click-to-view messages: ${gates.length} (\`/ci gates\`).`);
  for (const x of (s.hunts || []).slice(-3)) lines.push(`- Hunt in <#${x.c}> ${stamp(x.at, 'R')}: ${x.result}${x.id ? ` <@${x.id}>` : ''}`);
  return lines.join('\n');
}

// Runs one /ci subcommand and returns what to tell the person who asked (text, or a message payload).
async function runCommand(guild, sub, opt, hereId) {
  const chan = (key) => guild.channels.get(opt[key] || hereId) || guild.channels.get(hereId);
  switch (sub) {
    case 'probe': {
      const channel = chan('channel');
      if (!channel) throw new Error('No such channel.');
      const r = await probe(guild, channel, { text: opt.text, keep: Boolean(opt.keep) });
      return probeText(channel, r) + (opt.keep ? '\nThe canary messages were kept: any later repost of them will be reported.' : '');
    }
    case 'hunt': {
      const channel = chan('channel');
      if (!channel) throw new Error('No such channel.');
      const where = (logChannel(guild) || { id: hereId }).id;
      const mode = opt.mode || 'auto';
      if (mode === 'auto' && !canary) throw new Error('CANARY_BASE is not set: only mode manual works.');
      const n = await startHunt(guild, channel, { mode, roleId: opt.role, quietDays: opt.quiet_days, reportIn: where });
      return `Hunt started in <#${channel.id}>: ${n.hideable} member(s) to halve, ${n.fixed} the channel cannot be hidden from. Progress and the result go to <#${where}>. Each round hides the channel from some members for up to ${Math.round(PROBE_WINDOW_MS * 3 / 1000)} s.`;
    }
    case 'stop': return stopHunt(guild.id) ? 'Stopping: permissions are being put back.' : 'No hunt is running.';
    case 'status': return statusText(guild);
    case 'sentinel': {
      const s = settings(guild.id);
      s.sentinel ||= {};
      if (opt.hours > 0) s.sentinel[opt.channel] = { hours: opt.hours, next: Date.now() + opt.hours * 3600000 * Math.random() };
      else delete s.sentinel[opt.channel];
      store.save();
      return opt.hours > 0 ? `<#${opt.channel}> will be probed about every ${opt.hours} h, at uneven times. Only a copy is reported.` : `Scheduled probes of <#${opt.channel}> are off.`;
    }
    case 'set': {
      const s = settings(guild.id);
      if (opt.log) s.log = opt.log;
      if (opt.joins) s.joins = opt.joins;
      if (opt.text) s.text = opt.text.slice(0, 300);
      store.save();
      return statusText(guild);
    }
    case 'whois': {
      const m = guild.members.get(opt.user);
      if (!m) return 'That account is not in this server.';
      const card = memberCard(guild, m, { title: 'Member', src: await joinSource(guild.id, m.id), before: null, newDays: NEW_DAYS });
      const p = presence.get(m.id);
      if (p) card.fields.push({ name: 'Sessions seen', value: ['desktop', 'web', 'mobile'].map((k) => `${k}: ${p[k].s}${p[k].s === 'offline' ? '' : ` since ${stamp(p[k].since, 'R')}`}`).join('\n') });
      const life = ledger.get(guild.id, m.id);
      card.fields.push({ name: 'Signs of life', value: life ? `${life.count}, last ${stamp(life.last, 'R')} (${life.kinds.join(', ')})` : `None in the ${span(Date.now() - ledger.guild(guild.id).since)} I have watched` });
      const found = (settings(guild.id).hunts || []).filter((x) => x.id === m.id);
      if (found.length) card.fields.push({ name: 'Hunts', value: found.map((x) => `Named as the relay in <#${x.c}> ${stamp(x.at, 'R')}`).join('\n') });
      return { embeds: [card] };
    }
    case 'search': {
      const needle = String(opt.text).toLowerCase();
      const hits = [...guild.members.values()].filter((m) => `${displayName(m)} ${m.username}`.toLowerCase().includes(needle));
      const rows = hits.slice(0, 60).map((m) => {
        const top = m.roles.map((id) => guild.roles.get(id)).filter(Boolean).sort((a, b) => b.position - a.position).slice(0, 3).map((r) => r.name);
        return `${displayName(m)} (\`${m.username}\`)${top.length ? `: ${top.join(', ')}` : ''}`;
      });
      return hits.length ? `${hits.length} member(s) with "${opt.text}" in their name:\n${rows.join('\n')}` : `No member has "${opt.text}" in their name.`;
    }
    case 'copyperms': {
      const from = await rest.call('GET', `/channels/${opt.source}`);
      await putOverwrites(opt.target, from.permission_overwrites.map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })), 'CI Bot: copyperms');
      return `Permissions of <#${opt.source}> copied to <#${opt.target}> (${from.permission_overwrites.length} overwrites).`;
    }
    case 'lurkers': {
      const channel = chan('channel');
      if (!channel) throw new Error('No such channel.');
      const days = opt.days || 30;
      const { hideable, fixed } = viewers(guild, channel, [gw.user.id]);
      const people = [...hideable, ...fixed].filter((id) => !guild.members.get(id).bot);
      const q = ledger.quiet(guild.id, people, days);
      const rows = q.quiet.map((id) => guild.members.get(id))
        .sort((a, b) => Date.parse(b.joined_at || 0) - Date.parse(a.joined_at || 0)).slice(0, 40)
        .map((m) => `<@${m.id}> ${displayName(m)}: joined ${m.joined_at ? stamp(Date.parse(m.joined_at), 'R') : 'unknown'}, account made ${stamp(snowflakeMs(m.id), 'R')}${m.avatar ? '' : ', no picture'}`);
      return [
        `**${q.quiet.length} of ${people.length}** members who can read <#${channel.id}> have shown no sign of life in the ${span(q.watchedMs)} I have watched: no message, typing, reaction, voice, command, and their app never went idle by itself.`,
        ...rows,
        q.quiet.length > 40 ? `and ${q.quiet.length - 40} more` : '',
        q.quiet.length ? `\`/ci hunt quiet_days:${days}\` tests only these accounts.` : '',
      ].filter(Boolean).join('\n').slice(0, 1990);
    }
    case 'gate': {
      const channel = chan('channel');
      if (!channel) throw new Error('No such channel.');
      const text = plain(opt.text).slice(0, 1800);
      if (!text) throw new Error('No text.');
      const id = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x');
      const msg = await send(channel.id, {
        content: opt.title ? plain(opt.title).slice(0, 300) : 'A message for this channel only. Press the button to read it.',
        components: [{ type: 1, components: [{ type: 2, style: 2, label: 'View', custom_id: `ci:gate:${id}` }] }],
      });
      d0.gates[id] = { g: guild.id, c: channel.id, m: msg.id, at: Date.now(), text, presses: {}, alerted: {} };
      store.save();
      return `Posted in <#${channel.id}>. Whoever presses View gets the text marked as their own copy. \`/ci gates\` shows who pressed and how often; \`/ci trace\` says whose copy a leaked text is.`;
    }
    case 'gates': {
      const mine = Object.entries(d0.gates).filter(([, x]) => x.g === guild.id).sort((a, b) => b[1].at - a[1].at).slice(0, 8);
      if (!mine.length) return 'No click-to-view messages yet. `/ci gate` posts one.';
      return mine.map(([, x]) => {
        const who = Object.entries(x.presses).sort((a, b) => b[1].length - a[1].length);
        const often = who.filter(([, t]) => t.length > 1).slice(0, 8).map(([uid, t]) => `<@${uid}> ${t.length} times`).join(', ');
        return `<#${x.c}> ${stamp(x.at, 'R')}: read by ${who.length} account(s)${often ? `; more than once: ${often}` : ''}\n> ${x.text.slice(0, 80)}${x.text.length > 80 ? '...' : ''}`;
      }).join('\n').slice(0, 1990);
    }
    case 'trace': {
      const mine = Object.fromEntries(Object.entries(d0.gates).filter(([, x]) => x.g === guild.id));
      const hits = trace(d0.secret, mine, opt.found);
      if (!hits.length) return 'No match. Paste the reference code under the text (six characters), or at least the first dozen words of the leaked text exactly as it was copied, spaces included.';
      return hits.slice(0, 10).map((x) => `<@${x.user}>: their copy of the message in <#${mine[x.gate].c}> ${stamp(mine[x.gate].at, 'R')} (matched by ${x.by})`).join('\n');
    }
    case 'lookup': return eveLookup(String(opt.character_id));
    default: return 'Unknown command.';
  }
}

async function onCommand(i) {
  const guild = gw.guilds.get(i.guild_id);
  const perms = BigInt((i.member && i.member.permissions) || 0);
  if (!guild || !allowed(guild.id)) return respond(i, 4, { content: 'Not set up for this server.', flags: 64 });
  if (!(perms & P.ADMIN)) return respond(i, 4, { content: 'Administrators only.', flags: 64 });
  const { sub, opt } = optionsOf(i);
  await respond(i, 5, { flags: 64 }); // "thinking", seen only by the person who asked
  const out = await runCommand(guild, sub, opt, i.channel_id).catch((e) => `**Could not do that:** ${e.message}`);
  return answer(i, out).catch((e) => log(`answer /ci ${sub}: ${e.message}`));
}

// Test hook, off unless CIBOT_DEBUG=1: runs a subcommand from this machine without Discord's command UI.
//   POST http://127.0.0.1:<port>/debug/ci  {"guild": "...", "channel": "...", "sub": "probe", "opt": {}}
// With {"sub": "answer", "seen": true} it presses a manual hunt's button.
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
    if (q.sub === 'answer') {
      const h = hunts.get(guild.id);
      if (!h || !h.waiting) throw new Error('no check is waiting');
      h.waiting.resolve(Boolean(q.seen));
      out = 'answered';
    } else if (q.sub === 'join' || q.sub === 'leave') { // replays a member's join or leave card
      const m = guild.members.get(q.user);
      if (!m) throw new Error('no such member');
      const d = { guild_id: guild.id, user: { id: m.id, username: m.username }, joined_at: m.joined_at, was: m };
      await (q.sub === 'join' ? onJoin(d) : onLeave(d));
      out = 'posted';
    } else out = await runCommand(guild, q.sub, q.opt || {}, q.channel);
  } catch (e) { out = `**Could not do that:** ${e.message}`; }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ out }));
  return true;
}

// A press on a click-to-view message: show the text, marked as this reader's copy, and keep count.
async function onGatePress(i, id) {
  const gate = d0.gates[id];
  if (!gate) return respond(i, 4, { content: 'This message is no longer available.', flags: 64 });
  const uid = i.member.user.id;
  const now = Date.now();
  const times = (gate.presses[uid] ||= []);
  times.push(now);
  if (times.length > 100) times.shift();
  store.save();
  await respond(i, 4, { ...quiet, flags: 64, content: `${watermark(gate.text, markBits(d0.secret, id, uid))}\n-# Ref ${refCode(d0.secret, id, uid)}` });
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
  const m = /^ci:ans:(\d+):([01])$/.exec(id);
  if (!m) return; // not ours (the application may have other buttons)
  const h = hunts.get(m[1]);
  if (!(BigInt((i.member && i.member.permissions) || 0) & P.ADMIN)) return respond(i, 4, { content: 'Administrators only.', flags: 64 });
  if (!h || !h.waiting) return respond(i, 4, { content: 'That check is over.', flags: 64 });
  await respond(i, 6);
  h.waiting.resolve(m[2] === '1');
}

// ---------------------------------------------------------------------------------------------- wiring

async function onEvent(t, d) {
  switch (t) {
    case 'READY':
      gw.appId = d.application.id;
      log(`connected as ${d.user.username} (${d.user.id}), ${d.guilds.length} server(s)`);
      break;
    case 'GUILD_CREATE':
      if (!d.unavailable && allowed(d.id)) await registerCommand(d.id).catch((e) => log(`could not add /ci in ${d.name}: ${e.message}`));
      break;
    case 'GUILD_READY': if (gw.intents & INTENT.PRESENCES) presenceSynced(d.guild_id); break;
    case 'GUILD_MEMBER_ADD': if (allowed(d.guild_id)) await onJoin(d); break;
    case 'GUILD_MEMBER_REMOVE': if (allowed(d.guild_id)) { ledger.forget(d.guild_id, d.user.id); await onLeave(d); } break;
    case 'MESSAGE_CREATE': if (d.guild_id && !d.webhook_id && d.author && !d.author.bot) ledger.note(d.guild_id, d.author.id, SIGN.message); break;
    case 'TYPING_START': if (d.guild_id) ledger.note(d.guild_id, d.user_id, SIGN.typing); break;
    case 'MESSAGE_REACTION_ADD': if (d.guild_id) ledger.note(d.guild_id, d.user_id, SIGN.reaction); break;
    case 'VOICE_STATE_UPDATE': if (d.guild_id && d.channel_id) ledger.note(d.guild_id, d.user_id, SIGN.voice); break;
    case 'PRESENCE_UPDATE': if (allowed(d.guild_id)) onPresence(d); break;
    case 'INTERACTION_CREATE':
      // Pressing a click-to-view button is not a sign of life: a relay that mirrors buttons does it too.
      if (d.guild_id && d.member && !/^ci:gate:/.test((d.data && d.data.custom_id) || '')) ledger.note(d.guild_id, d.member.user.id, SIGN.command);
      if (d.type === 2 && d.data.name === COMMAND.name) await onCommand(d);
      else if (d.type === 3) await onButton(d);
      break;
    default:
  }
}

async function main() {
  if (canary) {
    canary.route = debugRoute;
    canary.health = () => ({ discord: gw.session ? 'connected' : 'connecting', servers: gw.guilds.size });
    await canary.listen(PORT, env.BIND || '0.0.0.0');
    log(`canary server on port ${PORT}, public address ${CANARY_BASE}`);
    canary.prune();
    setInterval(() => canary.prune(), 6 * 3600000).unref();
  } else log('CANARY_BASE is not set: joins, leaves, presence and manual hunts only');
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
  for (const gid of hunts.keys()) stopHunt(gid);
  for (let n = 0; hunts.size && n < 80; n++) await sleep(100); // let a running round put permissions back
  gw.stop();
  if (canary) canary.close();
  store.flush();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('unhandledRejection', (e) => log('unhandled: ' + (e && e.message)));

main().catch((e) => { log('fatal: ' + e.message); process.exit(1); });
