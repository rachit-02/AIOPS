import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFulfilment, STAGES, advanceSql } from '../src/fulfilment.js';

const quietLog = () => {
  const lines = [];
  const rec = (level) => (a, b) => lines.push({ level, msg: typeof a === 'string' ? a : b, data: typeof a === 'string' ? null : a });
  return { lines, info: rec('info'), warn: rec('warn'), error: rec('error') };
};

function fakePool({ schema = true, moved = {} } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('to_regclass')) return { rows: [{ t: schema ? 'order_svc.order_status_events' : null }] };
      return { rowCount: moved[params[1]] ?? 0, rows: [] };
    },
  };
}

test('stages: Placed (pending) -> paid -> packed -> shipped -> delivered, in increasing delay', () => {
  assert.deepEqual(STAGES.map((s) => `${s.from}>${s.to}`), ['pending>paid', 'paid>packed', 'packed>shipped', 'shipped>delivered']);
  for (let i = 1; i < STAGES.length; i++) assert.ok(STAGES[i].afterS > STAGES[i - 1].afterS);
});

test('latest stage first, so an order moves at most one stage per tick; counts and one info line', async () => {
  const pool = fakePool({ moved: { paid: 3, delivered: 1 } });
  const log = quietLog();
  const counted = [];
  const f = createFulfilment({ pool, log, counter: { inc: (l, n) => counted.push([l.to, n]) } });
  const moved = await f.tick();
  assert.deepEqual(moved, { delivered: 1, paid: 3 });
  const order = pool.calls.filter((c) => c.params).map((c) => c.params[1]);
  assert.deepEqual(order, ['delivered', 'shipped', 'packed', 'paid']);
  assert.deepEqual(counted, [['delivered', 1], ['paid', 3]]);
  assert.equal(log.lines.filter((l) => l.level === 'info').length, 1);
});

test('schema not migrated: idle, ONE info line, never an error (Kira reads error logs)', async () => {
  const pool = fakePool({ schema: false });
  const log = quietLog();
  const f = createFulfilment({ pool, log });
  await f.tick();
  await f.tick();
  assert.equal(pool.calls.filter((c) => c.params).length, 0);
  assert.deepEqual(log.lines.map((l) => `${l.level}:${l.msg}`), ['info:fulfilment_idle_schema_not_migrated']);
});

test('a failing query is a warning, not an error, and the tick resolves', async () => {
  const log = quietLog();
  const pool = { query: async (sql) => (sql.includes('to_regclass') ? { rows: [{ t: 'x' }] } : Promise.reject(new Error('db blip'))) };
  const f = createFulfilment({ pool, log });
  assert.deepEqual(await f.tick(), {});
  assert.deepEqual(log.lines.map((l) => l.level), ['warn']);
});

test('the statement re-checks status under the lock and writes the timeline in the same statement', () => {
  const sql = advanceSql();
  assert.match(sql, /AND status = \$1\s+RETURNING id/);
  assert.match(sql, /INSERT INTO order_status_events/);
  assert.match(sql, /LIMIT \$4/);
});

test('activity is summarised: at most one info line per minute, counts accumulated', async () => {
  let t = 0;
  const pool = fakePool({ moved: { paid: 2 } });
  const log = quietLog();
  const f = createFulfilment({ pool, log, now: () => t });
  await f.tick(); // first activity logs immediately
  t = 10_000;
  await f.tick();
  t = 20_000;
  await f.tick();
  assert.equal(log.lines.filter((l) => l.msg === 'fulfilment_advanced').length, 1);
  t = 61_000;
  await f.tick();
  const lines = log.lines.filter((l) => l.msg === 'fulfilment_advanced');
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[1].data.moved, { paid: 6 }); // the three ticks since the first line
});
