// Orders service: the READ path (history, listings, reviews, recommendations,
// admin reporting). Connects with the aiops_orders DB role, which has
// SELECT-only on order_svc - enforced by Postgres, so even a bug here cannot
// alter an order.
import { createService, createPool, asyncHandler as ah } from '../../_shared/index.js';
import { timelineFor, ALSO_BOUGHT_SQL, BESTSELLERS_SQL, SALES_BY_DAY_SQL, mergeRecommendations } from './queries.js';

const pool = createPool();
const { app, start } = createService({ name: 'orders', pool });

const userIdOf = (req) => Number(req.headers['x-user-id']) || null;
const ORDER_COLS = `id, status, subtotal_cents, discount_cents, total_cents, promo_code,
             currency, fx_rate, charged_amount, shipping_address, created_at`;

/**
 * Status events for a set of orders, grouped by order. Fail-soft: before the
 * schema migration (no events table) history still loads, with the timeline
 * derived from the current status alone.
 */
async function eventsFor(ids) {
  if (!ids.length) return new Map();
  try {
    const { rows } = await pool.query(
      'SELECT order_id, status, at FROM order_status_events WHERE order_id = ANY($1::int[]) ORDER BY at, id', [ids]);
    const m = new Map();
    for (const r of rows) m.set(r.order_id, [...(m.get(r.order_id) ?? []), { status: r.status, at: r.at }]);
    return m;
  } catch {
    return new Map();
  }
}

app.get('/orders', ah(async (req, res) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ error: 'unauthenticated' });
  // Bounded page size: an unbounded list is a latency incident waiting to happen.
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const { rows } = await pool.query(
    `SELECT ${ORDER_COLS}
      FROM orders WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
    [userId, limit, offset],
  );
  const events = await eventsFor(rows.map((o) => o.id));
  res.json({ orders: rows.map((o) => ({ ...o, timeline: timelineFor(o, events.get(o.id)) })), limit, offset });
}));

app.get('/orders/:id', ah(async (req, res) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ error: 'unauthenticated' });
  const id = Number(req.params.id) || 0;
  const { rows } = await pool.query(`SELECT ${ORDER_COLS} FROM orders WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!rows[0]) return res.status(404).json({ error: 'order not found' });
  const { rows: items } = await pool.query(
    'SELECT product_id, qty, unit_price_cents FROM order_items WHERE order_id = $1 ORDER BY id', [id]);
  const events = await eventsFor([id]);
  res.json({ ...rows[0], items, timeline: timelineFor(rows[0], events.get(id)) });
}));

// ---- Reviews (public read; `can_review` only when the caller is signed in) ----
app.get('/products/:id/reviews', ah(async (req, res) => {
  const productId = Number(req.params.id) || 0;
  const userId = userIdOf(req);
  const { rows } = await pool.query(
    `SELECT id, rating, title, body, author, created_at, (user_id = $2) AS mine
       FROM reviews WHERE product_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [productId, userId ?? 0],
  );
  let canReview = false;
  if (userId) {
    const { rows: b } = await pool.query(
      `SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.user_id = $1 AND oi.product_id = $2 AND o.status NOT IN ('cancelled','refunded') LIMIT 1`,
      [userId, productId]);
    canReview = Boolean(b[0]);
  }
  const { rows: sum } = await pool.query(
    'SELECT COUNT(*)::int AS count, ROUND(AVG(rating), 1)::float AS average FROM reviews WHERE product_id = $1', [productId]);
  // `verified`: the average of real verified-buyer reviews only (the product's
  // displayed rating blends these with the seeded catalogue rating).
  res.json({ reviews: rows, can_review: canReview, verified: { count: sum[0].count, average: sum[0].average } });
}));

// "Customers also bought": plain SQL over real orders (co-occurrence), plus
// bestsellers as the fallback. No model involved.
app.get('/products/:id/also-bought', ah(async (req, res) => {
  const productId = Number(req.params.id) || 0;
  const [also, best] = await Promise.all([
    pool.query(ALSO_BOUGHT_SQL, [productId, 6]),
    pool.query(BESTSELLERS_SQL, [12]),
  ]);
  res.json(mergeRecommendations(productId, also.rows, best.rows, 4));
}));

// ---- Admin (the gateway enforces the admin role) -------------------------------
app.get('/admin/orders', ah(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 25, 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const status = typeof req.query.status === 'string' && /^[a-z]{3,12}$/.test(req.query.status) ? req.query.status : null;
  const { rows } = await pool.query(
    `SELECT id, user_id, status, total_cents, currency, charged_amount, promo_code, created_at,
            (SELECT COALESCE(SUM(qty), 0)::int FROM order_items oi WHERE oi.order_id = o.id) AS units
       FROM orders o WHERE ($1::text IS NULL OR status = $1)
      ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
    [status, limit, offset],
  );
  res.json({ orders: rows, limit, offset });
}));

app.get('/admin/stats', ah(async (req, res) => {
  const [days, totals, byStatus] = await Promise.all([
    pool.query(SALES_BY_DAY_SQL, [14]),
    pool.query(`SELECT COUNT(*)::int AS orders,
                       COALESCE(SUM(total_cents) FILTER (WHERE status NOT IN ('cancelled','refunded')), 0)::bigint AS revenue_cents,
                       COALESCE(SUM(total_cents) FILTER (WHERE status = 'refunded'), 0)::bigint AS refunded_cents
                  FROM orders WHERE created_at > now() - interval '14 days'`),
    pool.query('SELECT status, COUNT(*)::int AS n FROM orders GROUP BY status ORDER BY status'),
  ]);
  const t = totals.rows[0];
  res.json({
    days: days.rows.map((d) => ({ day: d.day, orders: d.orders, revenue_cents: Number(d.revenue_cents) })),
    totals: {
      orders: t.orders,
      revenue_cents: Number(t.revenue_cents),
      refunded_cents: Number(t.refunded_cents),
      avg_order_cents: t.orders ? Math.round(Number(t.revenue_cents) / t.orders) : 0,
    },
    by_status: Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n])),
  });
}));

start();
