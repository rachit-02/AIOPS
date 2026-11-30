// Product service: catalogue + stock ownership. Only this service may change stock.
import { createService, createPool, asyncHandler as ah } from '../../_shared/index.js';

import { latencyMiddleware, latencyMsFromEnv } from './fault.js';
import { COLUMNS, parseFilters, buildQuery, blendedRating } from './catalogue.js';

const pool = createPool();
const { app, start, log } = createService({ name: 'product', pool });

// SEEDED FAULT F2 (off unless SEED_PRODUCT_LATENCY_MS is set) - see ./fault.js.
// Registered before the routes; when off, nothing is installed.
const seededDelay = latencyMiddleware(latencyMsFromEnv());
if (seededDelay) app.use(seededDelay);

// Search, filter and sort happen HERE, in one parameterised query (see
// ./catalogue.js). With no query string this is the original "all products,
// by id" list, so existing callers are unaffected.
app.get('/products', ah(async (req, res) => {
  const { sql, params } = buildQuery(parseFilters(req.query));
  const { rows } = await pool.query(sql, params);
  res.json(rows);
}));

// Normalise [{productId, qty}] -> merged, sorted, validated. Sorting means every
// transaction locks rows in the same order, which prevents deadlocks between
// two orders that contain the same products.
function normaliseItems(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const merged = new Map();
  for (const it of items) {
    const id = Number(it?.productId);
    const qty = Number(it?.qty);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty <= 0) return null;
    merged.set(id, (merged.get(id) || 0) + qty);
  }
  return [...merged].sort(([a], [b]) => a - b);
}

// INTERNAL (Order -> Product). Atomically decrements stock and returns the
// authoritative prices. The price comes from HERE, never from the client, so
// a user cannot buy a monitor for 1 cent.
// `AND stock >= qty` in the UPDATE makes check+decrement one atomic statement:
// no race between "is there stock?" and "take it".
app.post('/products/reserve', ah(async (req, res) => {
  const items = normaliseItems(req.body?.items);
  if (!items) return res.status(400).json({ error: 'items: [{productId, qty}] required' });

  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    const priced = [];
    for (const [productId, qty] of items) {
      const { rows } = await conn.query(
        'UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING id, name, price_cents',
        [productId, qty],
      );
      if (!rows[0]) {
        await conn.query('ROLLBACK');
        res.locals.error = `insufficient_stock_or_unknown_product:${productId}`;
        return res.status(409).json({ error: `product ${productId} unknown or insufficient stock` });
      }
      priced.push({ productId, qty, unitPriceCents: rows[0].price_cents, name: rows[0].name });
    }
    await conn.query('COMMIT');
    res.json({ items: priced });
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}));

// INTERNAL. Compensating action: returns stock when an order fails or is cancelled.
app.post('/products/release', ah(async (req, res) => {
  const items = normaliseItems(req.body?.items);
  if (!items) return res.status(400).json({ error: 'items: [{productId, qty}] required' });
  for (const [productId, qty] of items) {
    await pool.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [productId, qty]);
  }
  res.json({ released: true });
}));

// INTERNAL (Order -> Product). A verified review was written: recompute the
// live rating from the seed plus the review totals the order service sends.
app.put('/products/:id/review-summary', ah(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const reviewSum = Number(req.body?.sum);
  const reviewCount = Number(req.body?.count);
  if (!Number.isFinite(reviewSum) || !Number.isInteger(reviewCount) || reviewCount < 0) {
    return res.status(400).json({ error: 'sum and count required' });
  }
  const { rows } = await pool.query('SELECT base_rating, base_review_count FROM products WHERE id = $1', [id]);
  if (!rows[0]) return res.status(404).json({ error: 'product not found' });
  const live = blendedRating({
    baseRating: rows[0].base_rating ?? 0, baseCount: rows[0].base_review_count ?? 0, reviewSum, reviewCount,
  });
  await pool.query('UPDATE products SET rating = $2, review_count = $3 WHERE id = $1', [id, live.rating, live.review_count]);
  res.json({ id, ...live });
}));

// ADMIN (the gateway enforces the admin role). Restock = add units.
app.post('/admin/products/:id/restock', ah(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const qty = Number(req.body?.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 1000) return res.status(400).json({ error: 'qty must be 1-1000' });
  const { rows } = await pool.query(`UPDATE products SET stock = stock + $2 WHERE id = $1 RETURNING ${COLUMNS}`, [id, qty]);
  if (!rows[0]) return res.status(404).json({ error: 'product not found' });
  log.info({ product_id: id, qty, stock: rows[0].stock, actor: req.headers['x-user-id'] ?? null }, 'admin_restock');
  res.json(rows[0]);
}));

app.get('/products/:id', ah(async (req, res) => {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM products WHERE id = $1`, [Number(req.params.id) || 0]);
  if (!rows[0]) return res.status(404).json({ error: 'product not found' });
  res.json(rows[0]);
}));

start();
