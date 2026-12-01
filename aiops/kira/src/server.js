#!/usr/bin/env node
/**
 * Dashboard API.
 *
 * The browser cannot talk to Kira's data sources directly: Prometheus and Loki
 * do not send CORS headers for cross-origin XHR, and the Kubernetes API needs a
 * kubeconfig credential that must never reach a browser. So the dashboard gets
 * a thin server that REUSES Kira's existing three tools rather than
 * reimplementing the queries — one definition of "what the error rate is",
 * shared by the agent and the UI.
 *
 *   npm run server          # http://localhost:7777
 */
import express from 'express';
import { config } from './config.js';
import { runTool } from './tools/index.js';
import { latencySeries, errorRateSeries } from './dashboard-queries.js';
import { investigate } from './agent.js';
import { FAULTS, faultById, faultLabel, activeFaultInCluster, activeFaultInGit, faultHistory, setFault, git, REPO_ROOT } from './faults.js';
import { createIncidentManager, fetchPrometheusAlerts } from './incidents.js';
import { correlateIncident, recentChanges, previewRollback, rollback } from './changes.js';
import { suggestFix } from './suggest-fix.js';
import { createModelClient } from './model/index.js';
import { createReliability } from './reliability.js';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.KIRA_API_PORT) || 7777;

// ONE investigation at a time - automatic or manual. A 7B model on one GPU/CPU
// runs them serially anyway; queueing here keeps two from thrashing Ollama.
let queue = Promise.resolve();
let queued = 0; // investigations + model jobs waiting or running
function runExclusive(fn) {
  queued++;
  const run = queue.then(fn, fn).finally(() => {
    queued--;
  });
  queue = run.catch(() => {});
  return run;
}

// Automatic detection: poll Prometheus alerts, open incidents, auto-investigate.
// KIRA_AUTO_DETECT=0 turns it off; KIRA_AUTO_INVESTIGATE=0 detects without investigating.
const HERE = dirname(fileURLToPath(import.meta.url));
const HISTORY_FILE = join(HERE, '..', 'incidents', 'history.json');
// Error budgets, automatic postmortems, scoreboard (src/reliability.js) - around
// Kira, not inside her diagnosis.
const reliability = createReliability({ runExclusive, isModelIdle: () => queued === 0, historyFile: HISTORY_FILE });
const incidents = createIncidentManager({
  fetchAlerts: () => fetchPrometheusAlerts(config.prometheusUrl),
  runInvestigation: (question) => runExclusive(() => investigate(question, { verbose: false })),
  correlate: correlateIncident,
  autoInvestigate: process.env.KIRA_AUTO_INVESTIGATE !== '0',
  historyFile: HISTORY_FILE,
  onResolved: (inc) => reliability.onResolved(inc).catch((e) => console.error(`postmortem ${inc.id} failed: ${e.message}`)),
});
if (process.env.KIRA_AUTO_DETECT !== '0') incidents.start(Number(process.env.KIRA_DETECT_POLL_MS) || 15000);

// Which service a seeded fault targets comes from the fault catalogue
// (src/faults.js), so the UI shows WHICH service is armed rather than implying
// the whole system is.

// Display metadata only. Every STATUS below is derived from live telemetry;
// nothing here is a hardcoded health value.
const SERVICE_META = {
  frontend: { name: 'Frontend', path: '/' },
  gateway: { name: 'Gateway', path: '/api, /api/status' },
  auth: { name: 'Auth', path: '/auth (login, roles)' },
  product: { name: 'Product', path: '/products (search, stock)' },
  order: { name: 'Order', path: '/orders (write), reviews, fulfilment' },
  orders: { name: 'Orders', path: '/orders (read), reviews, admin stats' },
  user: { name: 'User', path: '/users, wishlist' },
};

const app = express();
app.use(express.json());

/** Server-Sent Events: a long-lived stream of progress for slow operations. */
function sse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // Proxies and Node both buffer small writes; without this the browser can
    // see nothing until the response ends, defeating the point of streaming.
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  return {
    send: (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    end: () => res.end(),
  };
}

const asyncRoute = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.end();
  });

/**
 * Status is DERIVED, never asserted:
 *   crit — a pod is not ready, or the 5xx rate is clearly elevated
 *   warn — some 5xx, but low; typically a service propagating someone else's
 *   ok   — no server errors
 * 4xx deliberately does not count: a 400 for a malformed request is the
 * service working correctly, not a fault.
 */
function deriveStatus({ errorRatePercent, podsReady, podsTotal, p50Ms }) {
  if (podsTotal > 0 && podsReady < podsTotal) return 'crit';
  if (errorRatePercent >= 5) return 'crit';
  if (errorRatePercent > 0.5) return 'warn';
  // Slow without failing (fault F2): same threshold fetch_metrics uses for a
  // latency anomaly. Normal p50 is single-digit ms; bcrypt-bound auth ~375 ms.
  if (p50Ms != null && p50Ms >= 800) return 'warn';
  return 'ok';
}

app.get(
  '/api/system',
  asyncRoute(async (req, res) => {
    const range = String(req.query.range || '15m');

    const [metrics, health, latency, errRate, activeFault] = await Promise.all([
      runTool('fetch_metrics', { service: 'all', time_range: range }),
      runTool('fetch_health', { service: 'all' }),
      latencySeries(range).catch(() => ({})),
      errorRateSeries(range).catch(() => ({})),
      activeFaultInCluster(),
    ]);
    const armed = activeFault && activeFault !== 'none' ? faultById(activeFault) : null;
    const incidentActive = armed !== null;

    const podsByService = {};
    for (const pod of health.pods) {
      // Pod names are <deployment>-<replicaset>-<suffix>. Match on the LONGEST
      // known service name that prefixes the pod, so "orders-abc" is not
      // attributed to "order". They are different services and the entire
      // origin-vs-collateral story turns on not confusing them.
      const owner = Object.keys(SERVICE_META)
        .filter((s) => pod.name.startsWith(`${s}-`))
        .sort((a, b) => b.length - a.length)[0];
      if (!owner) continue;
      (podsByService[owner] ??= []).push(pod);
    }

    const services = Object.entries(SERVICE_META).map(([id, meta]) => {
      const m = metrics.services.find((s) => s.service === id);
      const pods = podsByService[id] ?? [];
      const errorRatePercent = m?.error_rate_percent ?? 0;
      const spark = latency[id] ?? [];

      // The instant quantile and the range query use different rate windows, so
      // on a quiet service the instant one can be NaN while the series still
      // has points. Falling back to the last sample keeps the rail from saying
      // "no traffic" next to a sparkline that is visibly drawing traffic.
      const p99Ms =
        m?.latency_seconds?.p99 != null ? Math.round(m.latency_seconds.p99 * 1000) : (spark.at(-1) ?? null);
      return {
        id,
        ...meta,
        status: deriveStatus({
          errorRatePercent,
          podsReady: pods.filter((p) => p.ready).length,
          podsTotal: pods.length,
          p50Ms: m?.latency_seconds?.p50 != null ? Math.round(m.latency_seconds.p50 * 1000) : null,
        }),
        errorRatePercent,
        requestsPerSecond: m?.requests_per_second ?? 0,
        p99Ms,
        p95Ms: m?.latency_seconds?.p95 != null ? Math.round(m.latency_seconds.p95 * 1000) : null,
        scrapeUp: m?.scrape_up ?? false,
        spark,
        errorSpark: errRate[id] ?? [],
        pods: pods.map((p) => ({
          name: p.name,
          ready: p.ready,
          restarts: p.restarts,
          lastRestartAt: p.last_restart_at,
          restartedRecently: p.restarted_recently,
          state: p.state,
          node: p.node,
        })),
        failingRoutes: m?.failing_routes ?? [],
        // Armed != failing. The fault can be armed while the error rate is
        // zero simply because nothing is exercising the failing path.
        faultArmed: armed?.service === id,
        faultId: armed?.service === id ? armed.id : null,
        // The running image tag is the short git SHA that produced it, which
        // is how a diagnosis ties back to a specific commit.
        image: health.deployments.find((d) => d.name === id)?.image ?? null,
      };
    });

    const critical = services.filter((s) => s.status === 'crit');
    const elevated = services.filter((s) => s.status === 'warn');

    // TWO DIFFERENT QUESTIONS, and the UI must not blur them:
    //   "is the seeded fault ARMED?"    -> incidentActive, the env var on the pod
    //   "are errors FLOWING right now?" -> derived from the error rate
    //
    // They legitimately disagree whenever the fault is armed but nothing is
    // exercising the failing path - no traffic means no 5xx means a healthy
    // error rate. Reporting that as a flat "All systems normal" next to a
    // "Resolve incident" button reads as a contradiction, so the armed-but-
    // quiet case gets its own wording and its own colour.
    const overall = (() => {
      if (critical.length) {
        return {
          status: 'crit',
          text: `${critical.length} active incident${critical.length > 1 ? 's' : ''} — ${critical.map((s) => s.name).join(', ')}`,
        };
      }
      if (elevated.length) {
        return { status: 'warn', text: `Elevated errors — ${elevated.map((s) => s.name).join(', ')}` };
      }
      if (incidentActive) {
        return { status: 'warn', text: `Fault ${armed.id} armed on ${SERVICE_META[armed.service]?.name ?? armed.service} — no symptoms in the last ${range} yet` };
      }
      return { status: 'ok', text: 'All systems normal' };
    })();

    res.json({
      at: new Date().toISOString(),
      range,
      namespace: config.namespace,
      overall,
      autoIncident: incidents.snapshot().current,
      incident: {
        active: incidentActive,
        fault: armed ? { id: armed.id, name: armed.name, service: armed.service, category: armed.category, summary: armed.summary, label: faultLabel(armed.id) } : null,
      },
      totalRestarts: health.summary.total_restarts,
      podsReady: health.summary.ready_pods,
      podsTotal: health.summary.total_pods,
      services,
      provider: {
        name: config.provider,
        model: config.provider === 'ollama' ? config.ollamaModel : config.anthropicModel,
        label:
          config.provider === 'ollama'
            ? `${config.ollamaModel} (local)`
            : `${config.anthropicModel} (api)`,
      },
    });
  }),
);

app.get(
  '/api/service/:id',
  asyncRoute(async (req, res) => {
    const id = req.params.id;
    if (!SERVICE_META[id]) return res.status(404).json({ error: `unknown service "${id}"` });
    const range = String(req.query.range || '15m');
    const logs = await runTool('fetch_logs', { service: id, time_range: range, level: 'error' }).catch(
      (e) => ({ error: e.message }),
    );
    res.json({ id, range, logs });
  }),
);

app.get(
  '/api/incident',
  asyncRoute(async (req, res) => {
    const active = await activeFaultInCluster();
    res.json({ active: active === null ? null : active !== 'none', fault: active });
  }),
);

app.get(
  '/api/incident/history',
  asyncRoute(async (req, res) => {
    res.json({ events: await faultHistory(25) });
  }),
);

/** The fault catalogue, plus what the cluster and Git say is armed. */
app.get(
  '/api/faults',
  asyncRoute(async (req, res) => {
    const [cluster, gitState] = await Promise.all([activeFaultInCluster(), activeFaultInGit()]);
    res.json({ faults: FAULTS, active: { cluster, git: gitState } });
  }),
);

/** Arm / disarm, streamed as pipeline stages (Git -> push -> ArgoCD -> cluster). */
function faultStream(res, id, startText) {
  const stream = sse(res);
  stream.send('stage', { stage: 'start', detail: startText });
  setFault(id, (stage, detail) => stream.send('stage', { stage, detail }))
    .then(() => stream.send('done', { fault: id, enabled: id !== 'none' }))
    .catch((err) => stream.send('error', { message: err.message }))
    .finally(() => stream.end());
}
app.post('/api/faults/:id/arm', (req, res) => {
  const f = faultById(req.params.id);
  if (!f) return res.status(404).json({ error: `unknown fault "${req.params.id}"` });
  faultStream(res, f.id, `Arming ${faultLabel(f.id)}`);
});
app.post('/api/faults/disarm', (req, res) => faultStream(res, 'none', 'Disarming the active fault'));

/**
 * Toggling goes through Git, so it takes 30-90s. Streamed as stages rather than
 * left as a dead button: those stages ARE the pipeline the dashboard
 * visualises, so the wait becomes the demonstration instead of dead time.
 */
// Legacy single-fault toggle, kept for old clients: enabled -> arm F1, else disarm.
app.post('/api/incident', (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  faultStream(res, enabled ? 'F1' : 'none', enabled ? 'Triggering incident (F1)' : 'Resolving incident');
});

/** Kira's investigation, streamed live — tool calls arrive before the report. */
app.post('/api/kira/investigate', (req, res) => {
  const question =
    String(req.body?.question || '').trim() ||
    'Investigate the aiops-dev namespace over the last 15 minutes and tell me the root cause.';
  const stream = sse(res);
  const model = config.provider === 'ollama' ? config.ollamaModel : config.anthropicModel;
  stream.send('start', { question, provider: config.provider, model });
  runExclusive(() => investigate(question, { verbose: false, onEvent: (e) => stream.send(e.type, e) }))
    .catch((err) => stream.send('error', { message: err.message }))
    .finally(() => stream.end());
});

app.get('/api/healthz', (req, res) => res.json({ ok: true }));
reliability.routes(app);

/** Automatic incidents: the open one, recent history, and the detector's state. */
app.get('/api/incidents', (req, res) => res.json(incidents.snapshot()));

/** Re-run Kira on an incident (the dashboard's "Investigate again"). */
app.post('/api/incidents/:id/investigate', (req, res) => {
  incidents.investigateNow(req.params.id)
    .then(() => res.json(incidents.snapshot()))
    .catch((err) => res.status(409).json({ error: err.message }));
});

/**
 * Draft a code fix for a diagnosed CODE-BUG incident, for a human to review.
 * Never applied, committed or pushed (see suggest-fix.js). Queued behind any
 * running investigation so it never competes with a diagnosis for the model.
 */
app.post('/api/incidents/:id/suggest-fix', (req, res) => {
  const snap = incidents.snapshot();
  const incident = [snap.current, ...(snap.history ?? [])].find((i) => i && i.id === req.params.id) ?? null;
  runExclusive(() => suggestFix(incident, {
    fetchLogs: (args) => runTool('fetch_logs', args),
    client: createModelClient(),
    git,
    repoRoot: REPO_ROOT,
  }))
    .then((r) => res.status(r.status === 'refused' ? 409 : 200).json(r))
    .catch((err) => res.status(500).json({ status: 'error', error: err.message }));
});

/** Recent infra/k8s changes (deploy history) with ArgoCD deploy times. */
app.get('/api/changes', asyncRoute(async (req, res) => {
  res.json({ changes: await recentChanges({ minutes: Math.min(Number(req.query.minutes) || 90, 1440) }) });
}));

/** Exactly what rolling back <sha> would revert, and whether it is allowed. */
app.get('/api/rollback/:sha', asyncRoute(async (req, res) => {
  res.json(await previewRollback(req.params.sha));
}));

/**
 * Human-approved rollback: git revert (a new commit), push, ArgoCD sync.
 * Streamed as pipeline stages. The dashboard only calls this after the person
 * confirmed the preview; Kira never calls it.
 */
app.post('/api/rollback/:sha', (req, res) => {
  const stream = sse(res);
  stream.send('stage', { stage: 'start', detail: `Rolling back ${String(req.params.sha).slice(0, 7)}` });
  rollback(req.params.sha, (stage, detail) => stream.send('stage', { stage, detail }))
    .then((r) => stream.send('done', r))
    .catch((err) => stream.send('error', { message: err.message }))
    .finally(() => stream.end());
});

app.listen(PORT, () => {
  console.log(`Kira dashboard API on http://localhost:${PORT}`);
  console.log(`  provider   ${config.provider}:${config.provider === 'ollama' ? config.ollamaModel : config.anthropicModel}`);
  console.log(`  prometheus ${config.prometheusUrl}`);
  console.log(`  loki       ${config.lokiUrl}`);
  console.log(`  detection  ${process.env.KIRA_AUTO_DETECT === '0' ? 'off' : 'polling Prometheus alerts every 15s'}`);
});
