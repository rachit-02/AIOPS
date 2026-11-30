/** Pure helpers and SQL for the Orders read service (unit-tested). */

/** The customer-facing timeline, in order. `pending` is shown as "Placed". */
export const TIMELINE = [
  { status: 'pending', label: 'Placed' },
  { status: 'paid', label: 'Paid' },
  { status: 'packed', label: 'Packed' },
  { status: 'shipped', label: 'Shipped' },
  { status: 'delivered', label: 'Delivered' },
];
const RANK = Object.fromEntries(TIMELINE.map((s, i) => [s.status, i]));

/**
 * Steps with `done` and `at` (when known). Placed is always the order's
 * created_at. A cancelled / refunded order keeps the steps it reached and gets
 * a terminal step of its own, so history is never rewritten.
 */
export function timelineFor(order, events = []) {
  const at = new Map(events.map((e) => [e.status, e.at]));
  const terminal = order.status === 'cancelled' || order.status === 'refunded' ? order.status : null;
  // How far it got: the current status, or (for a terminal one) the last normal step it recorded.
  const reached = terminal
    ? Math.max(0, ...events.map((e) => RANK[e.status] ?? -1))
    : RANK[order.status] ?? 0;
  const steps = TIMELINE.map((s, i) => ({
    status: s.status,
    label: s.label,
    done: i <= reached,
    at: s.status === 'pending' ? order.created_at : at.get(s.status) ?? null,
  }));
  if (terminal) {
    steps.push({ status: terminal, label: terminal === 'refunded' ? 'Refunded' : 'Cancelled', done: true, at: at.get(terminal) ?? null });
  }
  return { current: order.status, simulated: true, steps };
}

/** Products bought in the same orders as $1, most frequent first. */
export const ALSO_BOUGHT_SQL = `
  SELECT other.product_id, COUNT(DISTINCT other.order_id)::int AS together
    FROM order_items mine
    JOIN order_items other ON other.order_id = mine.order_id AND other.product_id <> mine.product_id
    JOIN orders o ON o.id = mine.order_id AND o.status NOT IN ('cancelled', 'refunded')
   WHERE mine.product_id = $1
   GROUP BY other.product_id
   ORDER BY together DESC, other.product_id
   LIMIT $2`;

/** Overall bestsellers over the last 30 days (units sold). */
export const BESTSELLERS_SQL = `
  SELECT oi.product_id, SUM(oi.qty)::int AS units
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
   WHERE o.created_at > now() - interval '30 days' AND o.status NOT IN ('cancelled', 'refunded')
   GROUP BY oi.product_id
   ORDER BY units DESC, oi.product_id
   LIMIT $1`;

/** Orders and revenue per day for the last $1 days, including empty days. */
export const SALES_BY_DAY_SQL = `
  SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
         COUNT(o.id)::int AS orders,
         COALESCE(SUM(o.total_cents) FILTER (WHERE o.status NOT IN ('cancelled','refunded')), 0)::bigint AS revenue_cents
    FROM generate_series(date_trunc('day', now()) - make_interval(days => $1 - 1), date_trunc('day', now()), interval '1 day') AS d(day)
    LEFT JOIN orders o ON o.created_at >= d.day AND o.created_at < d.day + interval '1 day'
   GROUP BY d.day ORDER BY d.day`;

/**
 * `items`: up to `n` products really bought together with this one.
 * `fallback`: overall bestsellers (never the product itself or one already in
 * `items`). The storefront tops `items` up from `fallback`, preferring the
 * same category - it has the catalogue, this service does not.
 */
export function mergeRecommendations(productId, also, best, n = 4) {
  const out = [];
  const seen = new Set([productId]);
  for (const r of also) {
    if (out.length >= n || seen.has(r.product_id)) continue;
    seen.add(r.product_id);
    out.push({ product_id: r.product_id, reason: 'bought_together', score: r.together });
  }
  const fallback = best.filter((r) => !seen.has(r.product_id)).map((r) => ({ product_id: r.product_id, reason: 'popular', score: r.units }));
  return { product_id: productId, items: out, fallback };
}
