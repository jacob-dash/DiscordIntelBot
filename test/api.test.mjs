// The internal API another service (the relays page) uses for the click-to-view trace. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { apiRoute, ApiError, traceRows, gateRows } from '../src/api.mjs';
import { refCode, markBits, watermark } from '../src/gate.mjs';

const KEY = 'k'.repeat(40);

function ask(route, method, path, { body, headers = {} } = {}) {
  const req = Readable.from(body ? [body] : []);
  Object.assign(req, { method, headers, socket: {} });
  return new Promise((resolve, reject) => {
    const res = { writeHead(code, h) { this.code = code; this.headers = h; }, end(text) { resolve({ code: this.code, headers: this.headers, json: text ? JSON.parse(text) : null }); } };
    route(req, res, path).then((handled) => { if (!handled) resolve(null); }, reject);
  });
}

const auth = { authorization: `Bearer ${KEY}` };
const routes = {
  'GET /api/v1/gates': async () => ({ gates: [1, 2] }),
  'POST /api/v1/trace': async (body) => { if (!body.found) throw new ApiError(400, 'found is required'); return { hits: [body.found] }; },
};

test('without a key the API does not exist', async () => {
  const route = apiRoute({ key: '', routes });
  assert.equal(await ask(route, 'GET', '/api/v1/gates', { headers: auth }), null);
});

test('requests that came through the public host are not answered, whatever key they carry', async () => {
  const route = apiRoute({ key: KEY, routes });
  for (const h of [{ 'cf-connecting-ip': '203.0.113.7' }, { 'x-sphere-auth': 'v2.x' }, { 'x-forwarded-for': '203.0.113.7' }]) {
    assert.equal(await ask(route, 'GET', '/api/v1/gates', { headers: { ...auth, ...h } }), null, JSON.stringify(h));
  }
});

test('the key is required and checked', async () => {
  const route = apiRoute({ key: KEY, routes });
  assert.equal((await ask(route, 'GET', '/api/v1/gates')).code, 401);
  assert.equal((await ask(route, 'GET', '/api/v1/gates', { headers: { authorization: `Bearer ${KEY}x` } })).code, 401);
  assert.equal((await ask(route, 'GET', '/api/v1/gates', { headers: { authorization: KEY } })).code, 401);
  const ok = await ask(route, 'GET', '/api/v1/gates', { headers: auth });
  assert.deepEqual([ok.code, ok.json], [200, { gates: [1, 2] }]);
  assert.equal(ok.headers['cache-control'], 'no-store');
});

test('bodies, unknown routes and handler errors', async () => {
  const route = apiRoute({ key: KEY, routes });
  assert.equal(await ask(route, 'GET', '/v/abc', { headers: auth }), null, 'canary paths are not the API\'s');
  assert.equal((await ask(route, 'GET', '/api/v1/nope', { headers: auth })).code, 404);
  assert.equal((await ask(route, 'GET', '/api/v1/trace', { headers: auth })).code, 404, 'method is part of the route');
  const hit = await ask(route, 'POST', '/api/v1/trace', { headers: auth, body: '{"found":"ABCDEF"}' });
  assert.deepEqual([hit.code, hit.json], [200, { hits: ['ABCDEF'] }]);
  const missing = await ask(route, 'POST', '/api/v1/trace', { headers: auth, body: '{}' });
  assert.deepEqual([missing.code, missing.json], [400, { error: 'found is required' }]);
  assert.equal((await ask(route, 'POST', '/api/v1/trace', { headers: auth, body: 'not json' })).code, 400);
  assert.equal((await ask(route, 'POST', '/api/v1/trace', { headers: auth, body: 'x'.repeat(70000) })).code, 413);
  const boom = apiRoute({ key: KEY, routes: { 'GET /api/v1/x': async () => { throw new Error('secret detail'); } }, log: () => {} });
  const r = await ask(boom, 'GET', '/api/v1/x', { headers: auth });
  assert.deepEqual([r.code, r.json], [500, { error: 'internal error' }], 'internal errors are not passed on');
});

const secret = 'test-secret';
const look = {
  guild: (g) => ({ 1: 'Home' })[g] || null,
  channel: (g, c) => ({ 2: 'fleet-pings' })[c] || null,
  member: (g, u) => ({ 1001: 'Anna' })[u] || null,
};
const text = 'Form up on the titan in the staging system at 19:00, doctrine is on the pinned sheet, bring two spare hulls and do not post this anywhere else.';
const gates = { g1: { g: '1', c: '2', at: 5000, text, presses: { 1001: [1], 1002: [1, 2, 3, 4, 5] }, off: { 1002: 1 }, blind: { 1002: 2 } } };

test('a trace names the reader, where the message was and how it matched', () => {
  const [byCode] = traceRows(secret, gates, `Ref ${refCode(secret, 'g1', '1001')}`, look);
  assert.deepEqual(byCode, { gate: 'g1', user: '1001', userName: 'Anna', guild: '1', guildName: 'Home', channel: '2', channelName: 'fleet-pings', at: 5000, by: 'code' });
  const bySpacing = traceRows(secret, gates, watermark(text, markBits(secret, 'g1', '1002')), look);
  assert.ok(bySpacing.some((r) => r.user === '1002' && r.userName === null && /^spacing/.test(r.by)), 'spacing, and a reader who left has no name');
  assert.deepEqual(traceRows(secret, gates, 'nothing like it', look), []);
  assert.deepEqual(traceRows(secret, gates, '', look), []);
});

test('the gate list says who read, who read many times, and whose answer was never shown', () => {
  const [row] = gateRows(gates, look);
  assert.equal(row.id, 'g1');
  assert.equal(row.channelName, 'fleet-pings');
  assert.equal(row.readers, 2);
  assert.deepEqual(row.repeat, [{ user: '1002', userName: null, presses: 5 }]);
  assert.deepEqual(row.offline, ['1002']);
  assert.deepEqual(row.neverShown, [{ user: '1002', times: 2 }]);
  assert.equal(row.text, text, 'the stored text, so the page can show it');
});
