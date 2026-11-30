/**
 * Customer-facing system status for Arbor's badge: green / amber / red.
 *
 * Built from the same two things the ops dashboard reads, seen from the edge:
 *   1. health   - each upstream's /ready (the readiness probe Kubernetes uses);
 *   2. metrics  - the 5xx ratio the gateway itself observed per upstream over
 *                 the last 60 s (catches a code bug while pods stay Ready).
 * Only FEATURE names and a sentence leave this module - never service names,
 * hosts or errors (no internals to the public).
 */
export const FEATURES = [
  { name: 'Browsing', upstreams: ['product'], critical: true },
  { name: 'Checkout', upstreams: ['order', 'product'], critical: true },
  { name: 'Order history', upstreams: ['orders'], critical: false },
  { name: 'Sign-in', upstreams: ['auth', 'user'], critical: false },
];

const WINDOW_MS = 60_000;
const MIN_REQUESTS = 5;
const ERROR_RATIO = 0.2;

export function createStatus({ urls, fetchImpl = fetch, now = Date.now, cacheMs = 5000, timeoutMs = 1500 }) {
  const samples = new Map(); // upstream -> [{t, err}]
  let cached = null;
  let cachedAt = 0;
  let inflight = null;

  /** Called for every proxied response (and every proxy error, as 502). */
  function record(upstream, statusCode) {
    const t = now();
    const list = samples.get(upstream) ?? [];
    list.push({ t, err: statusCode >= 500 });
    while (list.length && t - list[0].t > WINDOW_MS) list.shift();
    if (list.length > 2000) list.splice(0, list.length - 2000);
    samples.set(upstream, list);
  }

  function errorRatio(upstream) {
    const t = now();
    const list = (samples.get(upstream) ?? []).filter((s) => t - s.t <= WINDOW_MS);
    if (list.length < MIN_REQUESTS) return 0;
    return list.filter((s) => s.err).length / list.length;
  }

  async function ready(name) {
    try {
      const r = await fetchImpl(`${urls[name]}/ready`, { signal: AbortSignal.timeout(timeoutMs) });
      return r.ok;
    } catch {
      return false;
    }
  }

  async function compute() {
    const names = [...new Set(FEATURES.flatMap((f) => f.upstreams))];
    const readiness = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await ready(n)])));
    const healthy = (n) => readiness[n] && errorRatio(n) < ERROR_RATIO;
    const features = FEATURES.map((f) => ({ name: f.name, ok: f.upstreams.every(healthy), critical: f.critical }));
    const down = features.filter((f) => !f.ok);
    const level = down.some((f) => f.critical) ? 'red' : down.length ? 'amber' : 'green';
    const message = level === 'green'
      ? 'All systems operational'
      : `${down.map((f) => f.name).join(' and ')} ${down.length > 1 ? 'are' : 'is'} having problems — our team has been alerted.`;
    return { level, message, features: features.map(({ name, ok }) => ({ name, ok })), checked_at: new Date(now()).toISOString() };
  }

  /** Cached for `cacheMs`, and concurrent callers share one computation. */
  async function get() {
    if (cached && now() - cachedAt < cacheMs) return cached;
    inflight ??= compute().then((v) => {
      cached = v;
      cachedAt = now();
      return v;
    }).finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return { record, get, errorRatio };
}
