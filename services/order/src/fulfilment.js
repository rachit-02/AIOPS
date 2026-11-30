/**
 * SIMULATED fulfilment: advances orders Placed -> Paid -> Packed -> Shipped ->
 * Delivered on a timer, so the storefront's order timeline moves during a
 * demo. Nothing is really packed or shipped; docs and the UI say so.
 *
 * One UPDATE per stage per tick. Safe with several order replicas: the WHERE
 * clause is re-checked under the row lock (READ COMMITTED), so two workers
 * cannot move the same order twice or write duplicate timeline events.
 *
 * Fail-soft: until the schema migration has run (no order_status_events table)
 * the worker stays idle and says so ONCE at info level - it must never spray
 * error logs that Kira would read as an incident.
 */

/** Stage -> next stage, and how long after the order was placed it moves. */
export const STAGES = [
  { from: 'pending', to: 'paid', afterS: 5 },
  { from: 'paid', to: 'packed', afterS: 25 },
  { from: 'packed', to: 'shipped', afterS: 60 },
  { from: 'shipped', to: 'delivered', afterS: 150 },
];

/** Statement for one stage. Exported for tests. */
export function advanceSql() {
  return `WITH moved AS (
      UPDATE orders SET status = $2
       WHERE id IN (
         SELECT id FROM orders
          WHERE status = $1 AND created_at < now() - make_interval(secs => $3)
          ORDER BY created_at LIMIT $4)
         AND status = $1
      RETURNING id)
    INSERT INTO order_status_events (order_id, status, source)
    SELECT id, $2, 'system' FROM moved
    RETURNING order_id`;
}

export function createFulfilment({ pool, log, counter = null, intervalMs = 10000, batch = 500, stages = STAGES, logEveryMs = 60000, now = Date.now }) {
  let timer = null;
  // Activity is logged as ONE summary line per minute (the metric is continuous):
  // a line every 10 s would bury real evidence when Kira reads all log levels.
  const summary = { moved: {}, since: null, lastLogAt: -Infinity };
  const schema = { ready: null, checkedAt: 0 }; // ready: null = not checked yet
  let current = null; // the tick in progress, if any

  /** Synchronous state change, so no await sits between read and write. */
  function noteSchema(ok) {
    if (!ok && schema.ready !== false) log.info('fulfilment_idle_schema_not_migrated');
    if (ok && schema.ready === false) log.info('fulfilment_enabled');
    schema.ready = ok;
    return ok;
  }

  async function schemaReady() {
    if (schema.ready === true) return true;
    if (schema.ready === false && Date.now() - schema.checkedAt < 60000) return false;
    schema.checkedAt = Date.now();
    const { rows } = await pool.query("SELECT to_regclass('order_svc.order_status_events') AS t");
    return noteSchema(Boolean(rows[0]?.t));
  }

  /** Synchronous: add to the summary and flush it at most once per `logEveryMs`. */
  function noteMoved(moved) {
    if (!Object.keys(moved).length) return;
    for (const [k, v] of Object.entries(moved)) summary.moved[k] = (summary.moved[k] ?? 0) + v;
    summary.since ??= now();
    if (now() - summary.lastLogAt < logEveryMs) return;
    log.info({ moved: summary.moved, window_s: Math.round((now() - summary.since) / 1000) }, 'fulfilment_advanced');
    summary.moved = {};
    summary.since = null;
    summary.lastLogAt = now();
  }

  async function pass() {
    try {
      if (!(await schemaReady())) return {};
      const moved = {};
      // Latest stage first, so one order moves at most one stage per tick.
      for (const s of [...stages].reverse()) {
        const { rowCount } = await pool.query(advanceSql(), [s.from, s.to, s.afterS, batch]);
        if (rowCount) {
          moved[s.to] = rowCount;
          counter?.inc({ to: s.to }, rowCount);
        }
      }
      noteMoved(moved);
      return moved;
    } catch (err) {
      // A warning, not an error: a missed tick is retried 10 s later and no
      // customer request failed.
      log.warn({ err: { message: err.message } }, 'fulfilment_tick_failed');
      return {};
    }
  }

  /** One pass over every stage -> {to: count}. Overlapping calls share the pass in progress. */
  function tick() {
    if (!current) current = pass().finally(() => { current = null; });
    return current;
  }

  return {
    tick,
    start() {
      if (!timer) timer = setInterval(tick, intervalMs).unref();
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}
