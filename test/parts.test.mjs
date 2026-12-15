// Permissions, canary classification and tokens, click-to-view marks, the signs-of-life ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import { P, ALL, basePerms, channelPerms, viewers, withOverwrites } from '../src/perms.mjs';
import { Canary, classify } from '../src/canary.mjs';
import { Store } from '../src/store.mjs';
import { refCode, markBits, watermark, readMarks, plain, trace, groups, personal, readWording } from '../src/gate.mjs';
import { Ledger, SIGN } from '../src/ledger.mjs';
import { Rest } from '../src/discord.mjs';
import { span, sourceText, snowflakeMs } from '../src/cards.mjs';

const VIEW = String(P.VIEW);
function guildOf() {
  const roles = new Map([
    ['g', { id: 'g', permissions: VIEW }],
    ['admin', { id: 'admin', permissions: String(P.ADMIN) }],
    ['staff', { id: 'staff', permissions: '0' }],
    ['muted', { id: 'muted', permissions: '0' }],
  ]);
  const member = (id, r = []) => [id, { id, roles: r }];
  const members = new Map([member('owner'), member('adm', ['admin']), member('s1', ['staff']), member('s2', ['staff', 'muted']), member('plain'), member('guest'), member('bot')]);
  return { id: 'g', owner_id: 'owner', roles, members };
}

test('permissions follow Discord: everyone, then roles (allow beats deny), then the member', () => {
  const g = guildOf();
  const ch = { permission_overwrites: [
    { id: 'g', type: 0, allow: '0', deny: VIEW },
    { id: 'staff', type: 0, allow: VIEW, deny: '0' },
    { id: 'muted', type: 0, allow: '0', deny: VIEW },
    { id: 'guest', type: 1, allow: VIEW, deny: '0' },
  ] };
  const sees = (id) => Boolean(channelPerms(g, ch, g.members.get(id)) & P.VIEW);
  assert.deepEqual(['owner', 'adm', 's1', 's2', 'plain', 'guest'].map(sees), [true, true, true, true, false, true]);
  assert.equal(basePerms(g, g.members.get('adm')), ALL);
  const v = viewers(g, ch, ['bot']);
  assert.deepEqual(v.fixed.sort(), ['adm', 'owner']);
  assert.deepEqual(v.hideable.sort(), ['guest', 's1', 's2']);
});

test('hiding and marking keep every other overwrite as it was', () => {
  const original = [{ id: 'g', type: 0, allow: '0', deny: VIEW }, { id: 'guest', type: 1, allow: String(P.VIEW | P.SEND), deny: '0' }];
  const hidden = withOverwrites(original, ['guest', 's1'], 'hide');
  assert.deepEqual(hidden[0], original[0]);
  assert.deepEqual(hidden[1], { id: 'guest', type: 1, allow: String(P.SEND), deny: VIEW });
  assert.deepEqual(hidden[2], { id: 's1', type: 1, allow: '0', deny: VIEW });
  const g = guildOf();
  assert.equal(channelPerms(g, { permission_overwrites: hidden }, g.members.get('guest')) & P.VIEW, 0n);
  const marked = withOverwrites(original, ['guest', 's1'], 'mark');
  assert.deepEqual(marked[1], original[1]);
  assert.deepEqual(marked[2], { id: 's1', type: 1, allow: '0', deny: '0' });
  assert.equal(original.length, 2, 'the saved original is not touched');
});

test('fetches are told apart: a post, a viewer, another service, a browser', () => {
  const bot = 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';
  assert.equal(classify('v', { 'user-agent': bot, accept: '*/*' }), 'discord');
  assert.equal(classify('m', { 'user-agent': bot, accept: 'image/*' }), 'discord');
  assert.equal(classify('m', { 'user-agent': bot }), 'view');
  assert.equal(classify('v', { 'user-agent': 'TelegramBot (like TwitterBot)' }), 'Telegram');
  assert.equal(classify('v', { 'user-agent': 'Slackbot-LinkExpanding 1.0' }), 'Slack');
  assert.equal(classify('v', { 'user-agent': 'python-requests/2.32' }), 'Script');
  assert.equal(classify('v', {}), 'Script');
  assert.equal(classify('v', { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/140.0' }), 'browser');
});

test('canary addresses cannot be made up, and hits are counted per canary', async () => {
  const store = new Store(null);
  const canary = new Canary(store, { base: 'https://c.example/' });
  const port = await canary.listen(0, '127.0.0.1');
  const at = (url) => `http://127.0.0.1:${port}${new URL(url).pathname}`;
  try {
    const a = canary.create('v', { g: '1', c: '2', why: 'test' });
    const img = canary.create('m', { g: '1', c: '2', why: 'test' });
    assert.match(a.url, /^https:\/\/c\.example\/v\/[A-Za-z0-9]{17}$/);
    const seen = [];
    canary.onHit((id, c, rec, nth) => seen.push([id, rec.c, nth]));
    const forged = at(a.url).slice(0, -1) + (a.url.endsWith('A') ? 'B' : 'A');
    assert.equal((await fetch(forged)).status, 404);
    assert.equal((await fetch(at(a.url).replace('/v/', '/m/'))).status, 404, 'a page address is not an image address');
    const page = await fetch(at(a.url), { headers: { 'user-agent': 'Mozilla/5.0 Firefox/140.0' } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /og:title/);
    const view = await fetch(at(img.url), { headers: { 'user-agent': 'Discordbot/2.0', accept: '' } });
    assert.equal(view.headers.get('content-type'), 'image/png');
    // Discord's own fetch of a post is never answered
    const hung = fetch(at(a.url), { headers: { 'user-agent': 'Discordbot/2.0' }, signal: AbortSignal.timeout(400) });
    await assert.rejects(hung);
    assert.deepEqual(seen.map((s) => s.slice(1)), [['browser', 1], ['view', 1], ['discord', 1]]);
    assert.equal(canary.posts(a.id).length, 1);
    assert.equal(canary.posts(img.id).length, 0, 'a viewer is not a post');
    assert.equal(canary.get(a.id).hits[0].ua, 'Mozilla/5.0 Firefox/140.0');
    canary.get(a.id).at = Date.now() - 40 * 86400000;
    assert.equal(canary.prune(), 1);
    assert.equal((await fetch(at(a.url))).status, 404);
  } finally { canary.close(); }
});

test('click-to-view marks: every reader gets a different copy and a copy leads back to its reader', () => {
  const secret = 'test-secret';
  const text = 'Form up on the titan in  the staging system at 19:00, doctrine is on the pinned sheet, bring two spare hulls and do not post this anywhere else.';
  const gates = { g1: { presses: {} }, g2: { presses: { 9: [1] } } };
  const users = Array.from({ length: 300 }, (_, i) => String(1000 + i));
  for (const u of users) gates.g1.presses[u] = [1];
  const copies = new Map(users.map((u) => [u, watermark(text, markBits(secret, 'g1', u))]));
  assert.ok(new Set(copies.values()).size > 290, 'copies differ');
  for (const u of ['1000', '1123', '1299']) {
    const copy = copies.get(u);
    assert.equal(copy.replace(/ +/g, ' '), plain(text), 'only the spacing differs');
    assert.equal(readMarks(copy).count, 16);
    const who = trace(secret, gates, `**Leaker Bot**: ${copy}`.replace('**Leaker Bot**: ', ''));
    assert.ok(who.some((w) => w.user === u && w.gate === 'g1'), `traced ${u}`);
    assert.ok(who.length <= 2, 'and hardly anyone else');
    assert.deepEqual(trace(secret, gates, refCode(secret, 'g1', u).toLowerCase()), [{ gate: 'g1', user: u, by: 'code' }]);
    assert.deepEqual(trace(secret, gates, `Ref: ${refCode(secret, 'g1', u)}`), [{ gate: 'g1', user: u, by: 'code' }]);
  }
  assert.deepEqual(trace(secret, gates, 'too short to say'), []);
  assert.match(refCode(secret, 'g1', '1000'), /^[A-HJ-NP-Z2-9]{6}$/);
});

test('signs of life: who has been silent since the bot started watching', () => {
  const store = new Store(null);
  const ledger = new Ledger(store);
  const day = 86400000;
  const t0 = 1_800_000_000_000;
  ledger.guild('g').since = t0;
  ledger.note('g', 'talker', SIGN.message, t0 + day);
  ledger.note('g', 'talker', SIGN.typing, t0 + 9 * day);
  ledger.note('g', 'once', SIGN.reaction, t0 + day);
  const q = ledger.quiet('g', ['talker', 'once', 'ghost'], 5, t0 + 10 * day);
  assert.deepEqual(q.quiet, ['once', 'ghost']);
  assert.equal(q.watchedMs, 5 * day);
  assert.deepEqual(ledger.quiet('g', ['talker', 'once', 'ghost'], 30, t0 + 10 * day), { watchedMs: 10 * day, quiet: ['ghost'] });
  assert.deepEqual(ledger.get('g', 'talker'), { last: t0 + 9 * day, kinds: ['wrote', 'typed'], count: 2 });
  assert.equal(ledger.get('g', 'ghost'), null);
});

test('small helpers', () => {
  assert.equal(Rest.lane('PATCH', '/channels/123456789012345678/messages/223456789012345678'), 'PATCH /channels/123456789012345678/messages/:id');
  assert.equal(Rest.lane('GET', '/guilds/123456789012345678/members/223456789012345678?x=1'), 'GET /guilds/123456789012345678/members/:id');
  assert.equal(span(90061000), '1 day 1 hour');
  assert.equal(span(4000), '4 s');
  assert.equal(sourceText({ join_source_type: 5, source_invite_code: 'abc', inviter_id: '7' }), 'Invite `abc` made by <@7>');
  assert.equal(sourceText(null), null);
  assert.equal(new Date(snowflakeMs('175928847299117063')).toISOString().slice(0, 10), '2016-04-30');
});

test('wording marks survive a relay that cleans spacing, punctuation and invisible characters', () => {
  const secret = 'test-secret';
  const text = 'Fleet {forms|goes up|undocks} at {19:00|1900} in the staging system, {bring|pack} two spare hulls, {logi first|logi up front}, {the|our} titan {bridges|jumps us} at {once|the first ping}. {Do not|Don\'t} repost.';
  assert.equal(groups(text).length, 8);
  const gates = { g1: { text, presses: {} }, other: { text: 'Nothing {here|there} to see about fleets today.', presses: { 1000: [1] } } };
  const users = Array.from({ length: 40 }, (_, i) => String(1000 + i));
  for (const u of users) gates.g1.presses[u] = [1];
  // What a careful relay does to a copy before passing it on.
  const cleaned = (s) => s.replace(/ +/g, ' ').replace(/'/g, '\u2019').toUpperCase();
  const copies = users.map((u) => personal(secret, 'g1', u, text));
  assert.ok(new Set(copies.map(cleaned)).size >= 30, 'copies still differ after cleaning');
  assert.ok(!copies[0].includes('{') && !copies[0].includes('|'));
  for (const i of [0, 7, 39]) {
    const who = trace(secret, gates, `quoted on the other side: ${cleaned(copies[i])}`);
    assert.ok(who.some((w) => w.user === users[i] && w.gate === 'g1' && w.by.startsWith('wording (8 of 8')), `traced ${users[i]}`);
    assert.ok(who.length <= 3 && who.every((w) => w.gate === 'g1'), 'and hardly anyone else');
    // An untouched copy is matched by spacing first, and listed once.
    const exact = trace(secret, gates, copies[i]).filter((w) => w.user === users[i]);
    assert.equal(exact.length, 1);
    assert.match(exact[0].by, /^spacing/);
  }
  // Half a sentence still narrows it; unrelated text matches nobody.
  const part = trace(secret, gates, cleaned(copies[7]).split(',')[0] + ', bring whatever');
  assert.ok(part.some((w) => w.user === users[7]) && part.length < users.length);
  assert.equal(readWording(text, 'our fleet forms once the pizza is here'), null);
  assert.deepEqual(trace(secret, gates, 'our fleet forms once the pizza is here, bring snacks for the whole team'), []);
});
