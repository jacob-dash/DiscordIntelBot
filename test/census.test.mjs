import test from 'node:test';
import assert from 'node:assert/strict';
import { summary, firstView } from '../src/census.mjs';
import { Canary } from '../src/canary.mjs';

test('a census sorts accounts into opened, not opened, unreachable and still to send', () => {
  const census = { at: 1000, t: {
    a: { sent: 1100, err: null, r: 'x', seen: 1500 },
    b: { sent: 1200, err: null, r: 'y', seen: null },
    c: { sent: null, err: 'Cannot send messages to this user', r: null, seen: null },
    d: { sent: null, err: null, r: null, seen: null },
  } };
  const r = summary(census, 5000);
  assert.deepEqual(r.opened, ['a']);
  assert.deepEqual(r.unopened, ['b']);
  assert.deepEqual(r.unreachable, ['c']);
  assert.deepEqual(r.waiting, ['d']);
  assert.equal(r.age, 4000);
  assert.deepEqual(summary(null).opened, []);
});

test('only the first draw of a message counts as the receipt', () => {
  const c = { hits: [{ c: 'discord' }, { c: 'view' }] };
  assert.equal(firstView(c, { c: 'view' }), true);
  c.hits.push({ c: 'view' });
  assert.equal(firstView(c, { c: 'view' }), false);
  assert.equal(firstView({ hits: [{ c: 'discord' }] }, { c: 'discord' }), false);
});

test('a receipt address is answered with a picture, and a fetch without Accept counts as a draw', async () => {
  const data = {};
  const canary = new Canary({ data, save() {} }, { base: 'https://x.test' });
  const made = canary.create('r', { g: '1', c: '2', why: 'press', u: '3' });
  assert.match(made.url, /^https:\/\/x\.test\/r\/[A-Za-z0-9]{17}$/);
  const seen = [];
  canary.onHit((id, c, rec) => seen.push(rec.c));
  const res = { status: 0, head: {}, body: null, writeHead(s, h) { this.status = s; this.head = h; }, end(b) { this.body = b; } };
  const req = { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' }, socket: { remoteAddress: '127.0.0.1' }, url: new URL(made.url).pathname };
  await canary.handle(req, res);
  assert.equal(res.status, 200);
  assert.equal(res.head['content-type'], 'image/png');
  assert.deepEqual(seen, ['view']);
});
