// The whole bot against a fake Discord (test/fake-discord.mjs): no commands, the old /ci removed, the trace
// reached through the internal API, and alerts sent by themselves. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { G, CH, USERS, APP } from './fake-discord.mjs';

const KEY = 'test-key-0123456789abcdef0123456789';
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const wait = async (what, fn, ms = 8000) => {
  const until = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

let bot;
let port;
let dir;
const rest = [];
let out = '';

test.before(async () => {
  port = await freePort();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibot-test-'));
  bot = fork(path.resolve('cibot.mjs'), [], {
    execArgv: ['--import', new URL('./fake-discord.mjs', import.meta.url).href],
    env: {
      PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
      CIBOT_TOKEN: 'fake', DATA_DIR: dir, PORT: String(port), BIND: '127.0.0.1', CANARY_BASE: `http://127.0.0.1:${port}`,
      CIBOT_API_KEY: KEY, LOG_CHANNEL: CH.log, SHOWN_WAIT_SECONDS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  bot.stdout.on('data', (b) => { out += b; });
  bot.stderr.on('data', (b) => { out += b; });
  bot.on('message', (m) => { if (m.rest) rest.push(m.rest); });
  await wait('the bot to connect', () => out.includes('connected as cibot'));
  await wait('the member list', () => rest.some((r) => r.method === 'DELETE'));
});

test.after(async () => {
  if (bot && bot.exitCode == null) { bot.kill(); await new Promise((r) => bot.once('exit', r)); }
  fs.rmSync(dir, { recursive: true, force: true });
});

const api = (method, p, body, headers = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
  method, headers: { authorization: `Bearer ${KEY}`, ...headers }, body: body && JSON.stringify(body),
});

test('the old /ci is deleted once, nothing else is touched and no command is added', async () => {
  const apps = rest.filter((r) => r.path.startsWith('/applications/'));
  assert.deepEqual(apps.map((r) => `${r.method} ${r.path}`), [
    `GET /applications/${APP}/guilds/${G}/commands`,
    `DELETE /applications/${APP}/guilds/${G}/commands/6002`,
  ]);
  assert.match(out, /removed the old \/ci command in Test Server/);
  bot.send({ reconnect: true });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(rest.filter((r) => r.path.startsWith('/applications/')).length, 2, 'not asked again after a reconnect');
});

test('a stale /ci gets a short answer and runs nothing', async () => {
  const before = rest.length;
  bot.send({ dispatch: { t: 'INTERACTION_CREATE', d: { id: '700000000000000001', token: 'tok1', type: 2, guild_id: G, channel_id: CH.general, data: { name: 'ci', options: [{ name: 'probe', options: [] }] }, member: { user: { id: USERS.anna }, permissions: '8' } } } });
  const r = await wait('the answer', () => rest.slice(before).find((x) => x.path.startsWith('/interactions/')));
  assert.equal(r.body.type, 4);
  assert.equal(r.body.data.flags, 64);
  assert.match(r.body.data.content, /no commands/);
  await new Promise((res) => setTimeout(res, 200));
  assert.ok(!rest.slice(before).some((x) => x.path.startsWith('/channels/')), 'nothing posted');
});

test('the API is closed to the public host and to a wrong key', async () => {
  assert.equal((await api('GET', '/api/v1/gates', null, { 'cf-connecting-ip': '203.0.113.7' })).status, 404);
  assert.equal((await api('GET', '/api/v1/gates', null, { authorization: 'Bearer nope' })).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
});

test('a click-to-view message posted through the API, pressed, and traced back to the reader', async () => {
  const posted = await api('POST', '/api/v1/gate', { channel: CH.general, text: 'Fleet {forms|goes up} at 19:00 in the usual place, bring the {cheap|budget} fits and do not share this.' });
  assert.equal(posted.status, 200, await posted.clone().text());
  const gate = await posted.json();
  const post = rest.find((r) => r.method === 'POST' && r.path === `/channels/${CH.general}/messages` && r.body.components);
  assert.equal(post.body.components[0].components[0].custom_id, `ci:gate:${gate.id}`);
  assert.equal((await api('POST', '/api/v1/gate', { channel: '299999999999999999', text: 'x' })).status, 400);

  const before = rest.length;
  bot.send({ dispatch: { t: 'INTERACTION_CREATE', d: { id: '700000000000000002', token: 'tok2', type: 3, guild_id: G, channel_id: CH.general, data: { custom_id: `ci:gate:${gate.id}` }, member: { user: { id: USERS.anna }, permissions: '0' } } } });
  const press = await wait('the reader\'s copy', () => rest.slice(before).find((x) => x.path === '/interactions/700000000000000002/tok2/callback'));
  const copy = press.body.data.content;
  const ref = press.body.data.embeds[0].footer.text;
  assert.match(ref, /^Ref [A-Z2-9]{6}$/);

  for (const found of [ref, copy, copy.replace(/ +/g, ' ')]) {
    const r = await api('POST', '/api/v1/trace', { found });
    assert.equal(r.status, 200);
    const { hits } = await r.json();
    assert.ok(hits.some((h) => h.user === USERS.anna && h.userName === 'anna' && h.channelName === 'general' && h.gate === gate.id), `traced from ${found.slice(0, 30)}`);
  }
  assert.equal((await api('POST', '/api/v1/trace', {})).status, 400);

  const list = await (await api('GET', '/api/v1/gates')).json();
  assert.equal(list.gates[0].id, gate.id);
  assert.equal(list.gates[0].readers, 1);

  // Nobody's app drew the answer (no fetch of its receipt): reported by itself in the LOG_CHANNEL channel.
  const alert = await wait('the alert', () => rest.find((x) => x.path === `/channels/${CH.log}/messages` && /Pressed, never shown/.test(x.body.content || '')), 5000);
  assert.match(alert.body.content, new RegExp(`<@${USERS.anna}>`));
});
