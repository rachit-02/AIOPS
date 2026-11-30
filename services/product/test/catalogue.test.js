import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFilters, buildQuery, blendedRating, COLUMNS } from '../src/catalogue.js';

test('no query string = the original statement (traffic.sh, harness and e2e unaffected)', () => {
  assert.deepEqual(buildQuery(parseFilters({})), { sql: `SELECT ${COLUMNS} FROM products ORDER BY id`, params: [] });
});

test('every user value is a bind parameter; LIKE wildcards are escaped', () => {
  const { sql, params } = buildQuery(parseFilters({ q: "50%_off'; DROP TABLE products;--", category: 'home', minPrice: '1000', maxPrice: '5000', inStock: '1', minRating: '4', sort: 'price-asc' }));
  assert.equal(sql, `SELECT ${COLUMNS} FROM products WHERE (name ILIKE $1 OR description ILIKE $1 OR category ILIKE $1) AND category = $2 AND price_cents >= $3 AND price_cents <= $4 AND rating >= $5 AND stock > 0 ORDER BY price_cents ASC, id`);
  assert.deepEqual(params, ["%50\\%\\_off'; DROP TABLE products;--%", 'home', 1000, 5000, 4]);
});

test('junk is ignored, not an error; swapped price bounds are fixed', () => {
  const f = parseFilters({ category: 'Robert"); --', sort: 'id; DROP', minPrice: 'abc', minRating: 'x', inStock: 'maybe' });
  assert.deepEqual(f, { text: '', category: null, minPrice: null, maxPrice: null, minRating: null, inStock: false, sort: 'featured' });
  const g = parseFilters({ minPrice: '9000', maxPrice: '100', category: 'all' });
  assert.equal(g.minPrice, 100);
  assert.equal(g.maxPrice, 9000);
  assert.equal(g.category, null);
});

test('every sort key maps to a fixed ORDER BY', () => {
  for (const [sort, order] of [['rating', 'rating DESC, review_count DESC, id'], ['price-desc', 'price_cents DESC, id'], ['name', 'name ASC, id'], ['featured', 'id']]) {
    assert.ok(buildQuery(parseFilters({ sort })).sql.endsWith(`ORDER BY ${order}`), sort);
  }
});

test('blended rating: seed plus verified reviews, never compounding', () => {
  assert.deepEqual(blendedRating({ baseRating: 4.6, baseCount: 128, reviewSum: 0, reviewCount: 0 }), { rating: 4.6, review_count: 128 });
  assert.deepEqual(blendedRating({ baseRating: 4.0, baseCount: 1, reviewSum: 5, reviewCount: 1 }), { rating: 4.5, review_count: 2 });
  assert.deepEqual(blendedRating({ baseRating: 0, baseCount: 0, reviewSum: 3, reviewCount: 1 }), { rating: 3, review_count: 1 });
  assert.deepEqual(blendedRating({ baseRating: 0, baseCount: 0, reviewSum: 0, reviewCount: 0 }), { rating: 0, review_count: 0 });
});
