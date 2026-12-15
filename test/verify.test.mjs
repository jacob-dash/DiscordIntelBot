// Verification: what is accepted, what is stored, and what it shows. Discord is played by a fake fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Verify } from '../src/verify.mjs';
import { Store } from '../src/store.mjs';

const APP = '900000000000000001';
const G = '100000000000000001';
const tok = (name) => `token-for-${name}-0123456789abcdef`;
const people = {
  anna: { id: '11111', guilds: [[G, 'Home'], ['777770', 'Rival Intel'], ['555550', 'Cats']] },
  bert: { id: '22222', guilds: [[G, 'Home'], ['777770', 'Rival Intel']] },
  cara: { id: '33333', guilds: [[G, 'Home'], ['555550', 'Cats'], ['444440', 'Private']] },
};

function setup() {
  const store = new Store(null);
  store.data.secret = 'test-secret';
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(url);
    const name = Object.keys(people).find((n) => init.headers.authorization === `Bearer ${tok(n)}`);
    const foreign = init.headers.authorization === `Bearer ${tok('other-app')}`;
    if (!name && !foreign) return { ok: false, json: async () => ({}) };
    if (url.endsWith('/oauth2/@me')) return { ok: true, json: async () => ({ application: { id: foreign ? '5' : APP }, scopes: ['identify', 'guilds'], user: { id: foreign ? '9' : people[name].id, username: name } }) };
    return { ok: true, json: async () => people[name].guilds.map(([id, n]) => ({ id, name: n })) };
  };
  const done = [];
  const v = new Verify(store, { base: 'https://ci.example', appId: () => APP, known: (gid) => gid === G, onDone: async (r) => { done.push(r); return 'Verified.'; }, fetch, now: () => 1000 });
  return { v, store, calls, done };
}

test('a sign-in is filed with the servers, the browser and a hash of the address', async () => {
  const { v, store } = setup();
  const r = await v.redeem(tok('anna'), G, { dev: 'browser-A', ip: '203.0.113.7', cc: 'DE' });
  assert.equal(r.uid, '11111');
  assert.deepEqual(r.rec.guilds, { [G]: 'Home', 777770: 'Rival Intel', 555550: 'Cats' });
  assert.equal(r.rec.dev, 'browser-A');
  assert.equal(r.rec.cc, 'DE');
  assert.ok(r.rec.ip && !JSON.stringify(store.data).includes('203.0.113.7'), 'the address itself is not kept');
  assert.ok(!JSON.stringify(store.data).includes(tok('anna')), 'nor the token');
});

test('tokens that prove nothing are refused before anything is stored', async () => {
  const { v, store } = setup();
  await assert.rejects(v.redeem(tok('other-app'), G, {}), /not made for this bot/);
  await assert.rejects(v.redeem('token-nobody-knows-0123456789', G, {}), /did not accept/);
  await assert.rejects(v.redeem(tok('anna'), '100000000000000002', {}), /not set up/);
  await assert.rejects(v.redeem('<script>', G, {}), /did not come from Discord/);
  assert.deepEqual(store.data.verify, {});
});

test('two accounts from one browser are linked, one address is the weaker link', async () => {
  const { v } = setup();
  await v.redeem(tok('anna'), G, { dev: 'browser-A', ip: '203.0.113.7' });
  const b = await v.redeem(tok('bert'), G, { dev: 'browser-A', ip: '198.51.100.9' });
  const c = await v.redeem(tok('cara'), G, { dev: 'browser-C', ip: '203.0.113.7' });
  assert.deepEqual(b.sameDevice, ['11111']);
  assert.deepEqual(b.sameAddress, []);
  assert.deepEqual(c.sameDevice, []);
  assert.deepEqual(c.sameAddress, ['11111']);
  assert.deepEqual(v.findings(G, '11111'), { sameDevice: ['22222'], sameAddress: ['33333'] });
});

test('overlap: who is in a named server, and which servers members share', async () => {
  const { v } = setup();
  for (const n of ['anna', 'bert', 'cara']) await v.redeem(tok(n), G, {});
  const ids = ['11111', '22222', '33333', '44444'];
  assert.deepEqual(v.overlap(G, ids, 'rival'), [{ id: '777770', name: 'Rival Intel', members: ['11111', '22222'] }]);
  assert.deepEqual(v.overlap(G, ids, '444440'), [{ id: '444440', name: 'Private', members: ['33333'] }]);
  assert.deepEqual(v.overlap(G, ids, 'nothing like it'), []);
  // Without a name: only servers that two or more share, and never this server itself.
  assert.deepEqual(v.overlap(G, ids).map((g) => g.name).sort(), ['Cats', 'Rival Intel']);
  assert.deepEqual(v.overlap(G, ['11111'], ''), []);
});

function ask(v, method, path, { body, cookie, ip = '203.0.113.7' } = {}) {
  const req = Readable.from(body ? [body] : []);
  Object.assign(req, { method, headers: { ...(cookie ? { cookie } : {}), 'cf-connecting-ip': ip, 'cf-ipcountry': 'DE' }, socket: {} });
  return new Promise((resolve) => {
    const res = { writeHead(code, headers) { this.code = code; this.headers = headers; }, end(text) { resolve({ code: this.code, headers: this.headers, text: text || '' }); } };
    v.route(req, res, path).then((handled) => { if (!handled) resolve(null); });
  });
}

test('the page hands out a browser id once, and the answer comes back through the same cookie', async () => {
  const { v, done } = setup();
  assert.equal(await ask(v, 'GET', '/v/abc'), null, 'other paths are not this module\'s');
  const page = await ask(v, 'GET', '/verify');
  const cookie = /civ=([A-Za-z0-9_-]{22});/.exec(page.headers['set-cookie']);
  assert.ok(cookie && /HttpOnly; Secure/.test(page.headers['set-cookie']));
  assert.match(page.text, /response_type=token&scope=identify%20guilds/);
  assert.ok(!(await ask(v, 'GET', '/verify', { cookie: `civ=${cookie[1]}` })).headers['set-cookie'], 'kept, not replaced');
  const ok = await ask(v, 'POST', '/verify/done', { body: JSON.stringify({ token: tok('anna'), g: G }), cookie: `civ=${cookie[1]}` });
  assert.deepEqual([ok.code, JSON.parse(ok.text)], [200, { ok: true, text: 'Verified.' }]);
  assert.equal(done[0].rec.dev, cookie[1]);
  const bad = await ask(v, 'POST', '/verify/done', { body: '{"token":"x","g":"1"}' });
  assert.equal(bad.code, 400);
  assert.equal((await ask(v, 'POST', '/verify/done', { body: 'not json' })).code, 400);
  assert.equal((await ask(v, 'GET', '/verify/done')).code, 405);
});

test('one address gets six tries a minute', async () => {
  const { v } = setup();
  const codes = [];
  for (let n = 0; n < 8; n++) codes.push((await ask(v, 'POST', '/verify/done', { body: '{}', ip: '198.51.100.1' })).code);
  assert.deepEqual(codes, [400, 400, 400, 400, 400, 400, 429, 429]);
  assert.equal((await ask(v, 'POST', '/verify/done', { body: '{}', ip: '198.51.100.2' })).code, 400);
});
