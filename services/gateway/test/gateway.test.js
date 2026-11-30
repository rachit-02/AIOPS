import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createAuth, stripIdentityHeaders } from '../src/auth.js';
import { createStatus } from '../src/status.js';

const SECRET = 'test-secret';
const { requireAuth, optionalAuth, requireAdmin } = createAuth(SECRET);
const tok = (claims, secret = SECRET) => `Bearer ${jwt.sign(claims, secret)}`;

function run(mw, headers) {
  const req = { headers: { ...headers } };
  const out = { status: 200, body: null, next: false };
  const res = { locals: {}, status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  mw(req, res, () => { out.next = true; });
  return { req, out };
}

test('forged identity headers are stripped before any route sees them', () => {
  const { req } = run(stripIdentityHeaders, { 'x-user-id': '1', 'x-user-role': 'admin' });
  assert.equal(req.headers['x-user-id'], undefined);
  assert.equal(req.headers['x-user-role'], undefined);
});

test('admin routes: no token 401, customer token 403, wrong signature 401, admin token passes', () => {
  assert.equal(run(requireAdmin, {}).out.status, 401);
  const customer = run(requireAdmin, { authorization: tok({ sub: '7', role: 'customer' }) });
  assert.equal(customer.out.status, 403);
  assert.equal(customer.out.next, false);
  // A token claiming admin but signed with another key is rejected.
  assert.equal(run(requireAdmin, { authorization: tok({ sub: '7', role: 'admin' }, 'attacker') }).out.status, 401);
  // Old tokens (before roles existed) have no role -> not admin.
  assert.equal(run(requireAdmin, { authorization: tok({ sub: '7' }) }).out.status, 403);
  const ok = run(requireAdmin, { authorization: tok({ sub: '1', role: 'admin' }) });
  assert.equal(ok.out.next, true);
  assert.equal(ok.req.headers['x-user-id'], '1');
});

test('requireAuth sets x-user-id from the token; optionalAuth tolerates no / bad tokens', () => {
  assert.equal(run(requireAuth, { authorization: tok({ sub: '42' }) }).req.headers['x-user-id'], '42');
  assert.equal(run(requireAuth, { authorization: 'Bearer junk' }).out.status, 401);
  const anon = run(optionalAuth, { authorization: 'Bearer junk' });
  assert.equal(anon.out.next, true);
  assert.equal(anon.req.headers['x-user-id'], undefined);
});

const URLS = { auth: 'http://auth', product: 'http://product', order: 'http://order', orders: 'http://orders', user: 'http://user' };
const fetchWith = (down = []) => async (url) => ({ ok: !down.some((d) => url.startsWith(`http://${d}/`)) });

test('status: all ready and no 5xx -> green', async () => {
  const s = createStatus({ urls: URLS, fetchImpl: fetchWith() });
  assert.deepEqual(await s.get().then((r) => [r.level, r.message]), ['green', 'All systems operational']);
});

test('status: orders not ready (F5) -> amber, Order history named, no internals', async () => {
  const s = createStatus({ urls: URLS, fetchImpl: fetchWith(['orders']) });
  const r = await s.get();
  assert.equal(r.level, 'amber');
  assert.match(r.message, /^Order history is having problems/);
  assert.doesNotMatch(JSON.stringify(r), /orders:|http:|postgres|service/i);
});

test('status: 5xx on order while pods stay Ready (F1) -> red (checkout is critical)', async () => {
  let t = 0;
  const s = createStatus({ urls: URLS, fetchImpl: fetchWith(), now: () => t });
  for (let i = 0; i < 10; i++) s.record('order', i < 4 ? 500 : 201);
  const r = await s.get();
  assert.equal(r.level, 'red');
  assert.deepEqual(r.features.filter((f) => !f.ok).map((f) => f.name), ['Checkout']);
  // The window slides: a minute later the errors are forgotten.
  t = 61_000;
  assert.equal(s.errorRatio('order'), 0);
});

test('status: fewer than 5 requests never flips the badge on one bad request', async () => {
  const s = createStatus({ urls: URLS, fetchImpl: fetchWith() });
  s.record('orders', 502);
  assert.equal((await s.get()).level, 'green');
});

test('status: cached, and an unreachable upstream (fetch throws) counts as down', async () => {
  let calls = 0;
  const s = createStatus({ urls: URLS, fetchImpl: async (u) => { calls++; if (u.includes('auth')) throw new Error('ECONNREFUSED'); return { ok: true }; } });
  const a = await s.get();
  const b = await s.get();
  assert.equal(a, b);
  assert.equal(calls, 5);
  assert.equal(a.level, 'amber');
  assert.deepEqual(a.features.filter((f) => !f.ok).map((f) => f.name), ['Sign-in']);
});
