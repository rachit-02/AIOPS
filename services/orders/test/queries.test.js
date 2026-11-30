import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timelineFor, mergeRecommendations } from '../src/queries.js';

const T0 = '2026-12-01T10:00:00.000Z';

test('timeline: Placed is created_at; steps done up to the current status, with times when recorded', () => {
  const t = timelineFor({ status: 'packed', created_at: T0 }, [
    { status: 'paid', at: '2026-12-01T10:00:05Z' }, { status: 'packed', at: '2026-12-01T10:00:25Z' }]);
  assert.equal(t.simulated, true);
  assert.deepEqual(t.steps.map((s) => [s.label, s.done]), [['Placed', true], ['Paid', true], ['Packed', true], ['Shipped', false], ['Delivered', false]]);
  assert.equal(t.steps[0].at, T0);
  assert.equal(t.steps[2].at, '2026-12-01T10:00:25Z');
  assert.equal(t.steps[3].at, null);
});

test('timeline without events (before the migration) still renders from the status alone', () => {
  const t = timelineFor({ status: 'pending', created_at: T0 });
  assert.deepEqual(t.steps.map((s) => s.done), [true, false, false, false, false]);
});

test('refunded keeps the steps it reached and adds a terminal step - history is not rewritten', () => {
  const t = timelineFor({ status: 'refunded', created_at: T0 }, [
    { status: 'paid', at: 'a' }, { status: 'packed', at: 'b' }, { status: 'refunded', at: 'c' }]);
  assert.deepEqual(t.steps.map((s) => [s.label, s.done]), [['Placed', true], ['Paid', true], ['Packed', true], ['Shipped', false], ['Delivered', false], ['Refunded', true]]);
  assert.equal(t.steps.at(-1).at, 'c');
});

test('recommendations: bought-together first, never itself or duplicates; bestsellers as the fallback', () => {
  const r = mergeRecommendations(5, [{ product_id: 7, together: 9 }, { product_id: 5, together: 99 }, { product_id: 2, together: 3 }],
    [{ product_id: 7, units: 50 }, { product_id: 5, units: 40 }, { product_id: 9, units: 30 }], 4);
  assert.deepEqual(r.items.map((i) => i.product_id), [7, 2]);
  assert.deepEqual(r.fallback.map((i) => i.product_id), [9]);
  assert.equal(r.items[0].reason, 'bought_together');
  assert.equal(r.fallback[0].reason, 'popular');
});
