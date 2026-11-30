// Order service: the WRITE path (create / update status).
// Reads (history, listing) are served by the separate Orders service.
import { createService, createPool, callService, client, asyncHandler as ah } from '../../_shared/index.js';
import { applyPromo, authorizePayment, fxRate, isSupportedCurrency, promoCodeNames } from './commerce.js';
import { createIdempotency } from './idempotency.js';
import { createFulfilment } from './fulfilment.js';

const PRODUCT_URL = process.env.PRODUCT_SERVICE_URL || 'http://product:3000';
const pool = createPool();
const { app, start, log, registry } = createService({ name: 'order', pool });

// Allowed status transitions. Encoding the state machine here means the API
// cannot express nonsense like delivered -> pending. `packed` sits between
// paid and shipped; `refunded` is reachable only through the admin refund.
const TRANSITIONS = {
  pending: ['paid', 'cancelled'],
  paid: ['packed', 'shipped', 'cancelled'],
  packed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
  refunded: [],
};
/**
 * Statuses an admin may refund from: money was taken and not yet returned.
 * `pending` (shown as "Placed") included: payment is authorised BEFORE the
 * order row is written, so a just-placed order has already been charged.
 */
const REFUNDABLE = ['pending', 'paid', 'packed', 'shipped', 'delivered'];

const userIdOf = (req) => Number(req.headers['x-user-id']) || null;

/**
 * Compensating action for every path that aborts AFTER stock was reserved.
 *
 * There are now three such paths (unsupported currency, payment declined,
 * database failure). Each one that forgot to call this would leak stock
 * permanently - the items would be unavailable to everyone with no order to
 * show for it - so it lives in one place rather than being repeated.
 */
async function releaseStock(items, requestId) {
  await callService(PRODUCT_URL, '/products/release', {
    method: 'POST', body: { items }, requestId,
  }).catch((e) => log.error({ request_id: requestId, err: e.message }, 'stock_release_failed'));
}

// =============================================================================
// !!! SEEDED BUG - DELIBERATE, DO NOT "FIX" !!!
// Toggle: env SEED_BUG_NULL_SHIPPING=true  (docker-compose: default false)
//
// What it simulates: a "guest checkout" refactor that dropped the shipping-
// address validation. With the flag ON, POST /orders WITHOUT a shippingAddress
// crashes with an unhandled TypeError ("Cannot read properties of undefined
// (reading 'line1')") -> HTTP 500 for those requests only. Orders that DO
// include an address still succeed, so the failure is partial and shows up as
// an error-rate spike on the Order service, not a full outage.
//
// Why it exists: it is the realistic incident Kira diagnoses in Phase 6.
// The evidence trail she should correlate:
//   metrics : http_requests_total{job="order",route="/orders",status="500"} rising
//   logs    : level="error" "unhandled_error" with the TypeError stack pointing
//             at buildShipTo() in services/order/src/index.js
//   health  : pods stay Ready (the process doesn't crash) - which is the point:
//             health alone says "fine", metrics + logs reveal the problem.
// Human fix (Kira only diagnoses): validate the address (flag OFF path) or
// unset the env var.
// =============================================================================
const SEED_BUG_NULL_SHIPPING = process.env.SEED_BUG_NULL_SHIPPING === 'true';

// Correct behaviour: returns a clean address, or null when invalid.
function validateShipTo(a) {
  if (!a || typeof a !== 'object') return null;
  const { line1, city, postcode } = a;
  if ([line1, city, postcode].some((v) => typeof v !== 'string' || !v.trim())) return null;
  return { line1: line1.trim(), city: city.trim(), postcode: postcode.trim().toUpperCase() };
}

// BUGGY behaviour (only used when the flag is on): assumes the address exists.
function buildShipTo(a) {
  return { line1: a.line1.trim(), city: a.city.trim(), postcode: a.postcode.trim().toUpperCase() }; // <-- throws if `a` is undefined
}

// Duplicate-submit protection: see src/idempotency.js.
const idempotency = createIdempotency();

app.post('/orders', ah(async (req, res) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ error: 'unauthenticated' });

  // A repeat of an attempt that already created an order gets that order back
  // (201, header idempotent-replayed: true) rather than a second order.
  const idem = await idempotency.claim(userId, req.headers['idempotency-key'], res);
  if (idem?.replay) {
    res.set('idempotent-replayed', 'true');
    return res.status(201).json(idem.replay);
  }

  const items = req.body?.items;

  // Address handling happens BEFORE stock is reserved, so the seeded crash
  // can't leak reserved stock.
  let shipTo;
  if (SEED_BUG_NULL_SHIPPING) {
    shipTo = buildShipTo(req.body.shippingAddress); // unguarded: see SEEDED BUG above
  } else {
    shipTo = validateShipTo(req.body?.shippingAddress);
    if (!shipTo) return res.status(400).json({ error: 'shippingAddress {line1, city, postcode} required' });
  }

  // 1. Reserve stock + get authoritative prices from Product (409 if unavailable).
  let reserved;
  try {
    reserved = await callService(PRODUCT_URL, '/products/reserve', {
      method: 'POST', body: { items }, requestId: req.id,
    });
  } catch (err) {
    if (err.status === 400 || err.status === 409) return res.status(err.status).json({ error: err.message });
    throw err; // Product down/timeout -> 500 via the shared error handler
  }

  // 2. Money, computed HERE from the prices Product returned. The client sends
  //    a promo CODE and a currency, never an amount - anything the browser can
  //    edit is a suggestion, not a rule.
  const subtotalCents = reserved.items.reduce((sum, i) => sum + i.unitPriceCents * i.qty, 0);
  const promo = applyPromo(req.body?.promoCode, subtotalCents);
  const discountCents = promo?.discountCents ?? 0;
  const totalCents = subtotalCents - discountCents;

  const currency = String(req.body?.currency ?? 'USD').toUpperCase();
  if (!isSupportedCurrency(currency)) {
    await releaseStock(items, req.id);
    return res.status(400).json({ error: `unsupported currency "${currency}"` });
  }
  const rate = fxRate(currency);
  const chargedAmount = Number(((totalCents / 100) * rate).toFixed(2));

  // 3. Payment. A DEMO gate, but a real server-side decision: the storefront
  //    renders an actual 402 from this service rather than a scripted error.
  //    Runs after reservation, so a decline must hand the stock back.
  const payment = authorizePayment(req.body?.card);
  if (!payment.ok) {
    await releaseStock(items, req.id);
    // 402 rather than 400: the request was well-formed, the payment was refused.
    return res.status(402).json({
      error: 'payment_declined',
      decline_code: payment.code,
      message: payment.message,
      card_last4: payment.last4,
      request_id: req.id,
    });
  }

  // 4. Persist. If this fails we must give the stock back (compensation),
  //    otherwise stock leaks away on every failed order.
  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    const { rows } = await conn.query(
      `INSERT INTO orders
         (user_id, subtotal_cents, discount_cents, total_cents, promo_code,
          currency, fx_rate, charged_amount, shipping_address)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id, status, subtotal_cents, discount_cents, total_cents, promo_code,
                 currency, fx_rate, charged_amount, shipping_address, created_at`,
      [userId, subtotalCents, discountCents, totalCents, promo?.code ?? null,
       currency, rate, chargedAmount, shipTo],
    );
    for (const i of reserved.items) {
      await conn.query(
        'INSERT INTO order_items (order_id, product_id, qty, unit_price_cents) VALUES ($1, $2, $3, $4)',
        [rows[0].id, i.productId, i.qty, i.unitPriceCents],
      );
    }
    await conn.query('COMMIT');
    const created = { ...rows[0], items: reserved.items, promo_label: promo?.label ?? null };
    idem?.settle(created);
    res.status(201).json(created);
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {});
    await releaseStock(items, req.id);
    throw err;
  } finally {
    conn.release();
  }
}));

// Deliberately NOT /orders/promo-codes: that would collide with the gateway's
// GET /api/orders/:id rule and get routed to the READ service, which knows
// nothing about promo codes. Its own path keeps the two unambiguous.
app.get('/promo-codes', (req, res) => res.json({ codes: promoCodeNames }));

app.patch('/orders/:id/status', ah(async (req, res) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ error: 'unauthenticated' });
  const next = req.body?.status;
  const id = Number(req.params.id) || 0;

  // Filtering on user_id: you can only change your own orders. A foreign id
  // looks the same as a missing one (404), so ids can't be probed.
  const { rows } = await pool.query('SELECT id, status FROM orders WHERE id = $1 AND user_id = $2', [id, userId]);
  if (!rows[0]) return res.status(404).json({ error: 'order not found' });
  if (!TRANSITIONS[rows[0].status]?.includes(next)) {
    return res.status(409).json({ error: `cannot move order from ${rows[0].status} to ${next}` });
  }

  await pool.query('UPDATE orders SET status = $2 WHERE id = $1', [id, next]);
  await recordEvent(id, next, 'customer');
  if (next === 'cancelled') {
    const { rows: items } = await pool.query('SELECT product_id AS "productId", qty FROM order_items WHERE order_id = $1', [id]);
    await callService(PRODUCT_URL, '/products/release', { method: 'POST', body: { items }, requestId: req.id });
  }
  res.json({ id, status: next });
}));

/** Timeline entry. Best-effort: a missing timeline row must never fail the change itself. */
async function recordEvent(orderId, status, source) {
  await pool
    .query('INSERT INTO order_status_events (order_id, status, source) VALUES ($1, $2, $3)', [orderId, status, source])
    .catch((e) => log.warn({ order_id: orderId, err: { message: e.message } }, 'order_event_not_recorded'));
}

// ---- Metrics for the new flows (same /metrics endpoint, scraped by Prometheus) --
const advanced = new client.Counter({
  name: 'order_fulfilment_transitions_total',
  help: 'Orders moved to the next status by the simulated fulfilment worker',
  labelNames: ['to'],
  registers: [registry],
});
const refundsTotal = new client.Counter({
  name: 'order_refunds_total', help: 'Orders refunded by an admin', registers: [registry],
});
// ---- Reviews (verified buyers only) ------------------------------------------
// Lives here because "did this user buy it?" is an ORDER fact. After writing,
// the new totals go to Product, which owns the displayed rating.
app.post('/products/:id/reviews', ah(async (req, res) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ error: 'unauthenticated' });
  const productId = Number(req.params.id) || 0;
  const rating = Number(req.body?.rating);
  const title = String(req.body?.title ?? '').trim().slice(0, 120);
  const body = String(req.body?.body ?? '').trim().slice(0, 2000);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'rating must be 1-5' });

  const { rows: bought } = await pool.query(
    `SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.user_id = $1 AND oi.product_id = $2 AND o.status NOT IN ('cancelled', 'refunded') LIMIT 1`,
    [userId, productId],
  );
  if (!bought[0]) {
    res.locals.error = 'review_not_verified_buyer';
    return res.status(403).json({ error: 'only verified buyers can review this product' });
  }

  const { rows } = await pool.query(
    `INSERT INTO reviews (product_id, user_id, rating, title, body) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (product_id, user_id) DO UPDATE SET rating = EXCLUDED.rating, title = EXCLUDED.title,
       body = EXCLUDED.body, created_at = now()
     RETURNING id, product_id, rating, title, body, author, created_at`,
    [productId, userId, rating, title, body],
  );
  const { rows: totals } = await pool.query(
    'SELECT COALESCE(SUM(rating), 0)::int AS sum, COUNT(*)::int AS count FROM reviews WHERE product_id = $1', [productId]);
  // The review is saved either way; a failed push only delays the displayed average.
  const summary = await callService(PRODUCT_URL, `/products/${productId}/review-summary`, {
    method: 'PUT', body: totals[0], requestId: req.id,
  }).catch((e) => {
    log.warn({ request_id: req.id, product_id: productId, err: e.message }, 'review_summary_not_pushed');
    return null;
  });
  res.status(201).json({ review: rows[0], product: summary });
}));

// ---- Admin (the gateway enforces the admin role) ------------------------------
app.post('/admin/orders/:id/status', ah(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const next = req.body?.status;
  const { rows } = await pool.query('SELECT status FROM orders WHERE id = $1', [id]);
  if (!rows[0]) return res.status(404).json({ error: 'order not found' });
  if (!TRANSITIONS[rows[0].status]?.includes(next)) {
    return res.status(409).json({ error: `cannot move order from ${rows[0].status} to ${next}` });
  }
  await pool.query('UPDATE orders SET status = $2 WHERE id = $1 AND status = $3', [id, next, rows[0].status]);
  await recordEvent(id, next, 'admin');
  if (next === 'cancelled') {
    const { rows: items } = await pool.query('SELECT product_id AS "productId", qty FROM order_items WHERE order_id = $1', [id]);
    await callService(PRODUCT_URL, '/products/release', { method: 'POST', body: { items }, requestId: req.id });
  }
  log.info({ order_id: id, from: rows[0].status, to: next, actor: req.headers['x-user-id'] ?? null }, 'admin_status_change');
  res.json({ id, status: next });
}));

// Refund: money back (simulated - there is no real payment provider) and the
// units go back on the shelf. Conditional UPDATE, so a double click refunds once.
app.post('/admin/orders/:id/refund', ah(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const { rows } = await pool.query(
    `UPDATE orders SET status = 'refunded' WHERE id = $1 AND status = ANY($2::text[]) RETURNING id, total_cents, currency, charged_amount`,
    [id, REFUNDABLE],
  );
  if (!rows[0]) {
    const { rows: cur } = await pool.query('SELECT status FROM orders WHERE id = $1', [id]);
    if (!cur[0]) return res.status(404).json({ error: 'order not found' });
    return res.status(409).json({ error: `cannot refund an order that is ${cur[0].status}` });
  }
  await recordEvent(id, 'refunded', 'admin');
  const { rows: items } = await pool.query('SELECT product_id AS "productId", qty FROM order_items WHERE order_id = $1', [id]);
  await callService(PRODUCT_URL, '/products/release', { method: 'POST', body: { items }, requestId: req.id });
  refundsTotal.inc();
  log.info({ order_id: id, total_cents: rows[0].total_cents, actor: req.headers['x-user-id'] ?? null }, 'admin_refund');
  res.json({ id, status: 'refunded', restocked: items });
}));

// ---- Simulated fulfilment (see ./fulfilment.js) ------------------------------
const fulfilment = createFulfilment({
  pool, log, counter: advanced, intervalMs: Number(process.env.FULFILMENT_INTERVAL_MS) || 10000,
});
if (process.env.FULFILMENT_ENABLED !== 'false') fulfilment.start();

start();
