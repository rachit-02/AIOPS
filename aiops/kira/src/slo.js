/**
 * Availability SLOs and error budgets for Arbor's customer-facing services.
 *
 * Source of truth: aiops/kira/slo.config.json. From it:
 *   - buildRules()  -> the PrometheusRule (recording rules + multi-window
 *                      burn-rate alerts) committed as
 *                      infra/k8s/base/monitoring/slo-rules.yaml (GitOps);
 *   - the tracker   -> Kira's server samples good/bad requests every minute
 *                      and keeps them for the SLO window (7 days). Prometheus
 *                      keeps only 6 h here (memory), so the 7-day budget
 *                      cannot come from Prometheus alone.
 *
 * Measured at the GATEWAY: when the orders pod is down (F5) the orders service
 * receives nothing and its own metrics show no 5xx - the customer still got a
 * 502. The SLO counts what the customer got.
 *
 * Burn-rate alerts are named Slo* - NOT Aiops*: Kira's incident detector only
 * opens incidents for Aiops* alerts, so these can never change her input.
 *
 * NOT part of Kira's diagnosis: nothing here is a tool, a prompt or a guard.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONFIG_FILE = join(HERE, '..', 'slo.config.json');
export const WINDOWS = ['5m', '30m', '1h', '6h'];
/** Google SRE workbook multi-window, multi-burn-rate pairs. */
export const BURN_ALERTS = [
  { name: 'SloErrorBudgetBurnFast', long: '1h', short: '5m', factor: 14.4, for: '2m', severity: 'critical', meaning: 'at this rate the whole window budget is gone in under a day' },
  { name: 'SloErrorBudgetBurnSlow', long: '6h', short: '30m', factor: 6, for: '5m', severity: 'warning', meaning: 'sustained burn well above budget' },
];

export const loadConfig = (file = CONFIG_FILE) => JSON.parse(readFileSync(file, 'utf8'));
export const objectiveOf = (config, svc) => Number(config.services[svc]?.objective ?? config.objective);

/**
 * PromQL for one service's request rate (or 5xx rate) over `window`, as a sum
 * over its (method, route) pairs on the gateway. Absent series count as 0.
 */
export function rateExpr(svcCfg, window, errorsOnly = false) {
  const byMethod = {};
  for (const [method, route] of svcCfg.routes) {
    if (!/^[A-Z]+$/.test(method) || !/^[\w/:-]+$/.test(route)) throw new Error(`unsafe route ${method} ${route}`);
    (byMethod[method] ??= []).push(route);
  }
  return Object.entries(byMethod)
    .map(([m, routes]) => `(sum(rate(http_requests_total{job="gateway",method="${m}",route=~"${routes.join('|')}"${errorsOnly ? ',status=~"5.."' : ''}}[${window}])) or vector(0))`)
    .join(' + ');
}

/** The PrometheusRule object (recording rules + burn-rate alerts). */
export function buildRules(config) {
  const recording = [];
  for (const [svc, cfg] of Object.entries(config.services)) {
    const labels = { slo_service: svc };
    recording.push({ record: 'aiops:slo_objective', expr: `vector(${objectiveOf(config, svc)})`, labels });
    for (const w of WINDOWS) {
      recording.push({ record: `aiops:slo_requests:rate${w}`, expr: rateExpr(cfg, w, false), labels });
      recording.push({ record: `aiops:slo_errors:rate${w}`, expr: rateExpr(cfg, w, true), labels });
    }
  }
  for (const w of WINDOWS) {
    // No traffic -> ratio 0 (nothing failed), not NaN: an idle service burns no budget.
    recording.push({ record: `aiops:slo_error_ratio:rate${w}`, expr: `aiops:slo_errors:rate${w} / clamp_min(aiops:slo_requests:rate${w}, 1e-9)` });
    recording.push({ record: `aiops:slo_burn_rate:${w}`, expr: `aiops:slo_error_ratio:rate${w} / on(slo_service) (1 - aiops:slo_objective)` });
  }
  const alerts = BURN_ALERTS.map((a) => ({
    alert: a.name,
    expr: `aiops:slo_burn_rate:${a.long} > ${a.factor} and on(slo_service) aiops:slo_burn_rate:${a.short} > ${a.factor}`,
    for: a.for,
    labels: { severity: a.severity, slo: 'availability' },
    annotations: {
      summary: `{{ $labels.slo_service }} is burning its error budget ${a.factor}x+ too fast (${a.long} and ${a.short} windows)`,
      description: `Burn rate > ${a.factor} over both ${a.long} and ${a.short}: ${a.meaning}. SLO ${config.objective * 100}% non-5xx at the gateway over ${config.window_days} days.`,
    },
  }));
  return {
    apiVersion: 'monitoring.coreos.com/v1',
    kind: 'PrometheusRule',
    metadata: { name: 'aiops-slo', labels: { 'app.kubernetes.io/part-of': 'aiops' } },
    spec: { groups: [{ name: 'aiops-slo', interval: '30s', rules: [...recording, ...alerts] }] },
  };
}

/** Minimal YAML for the rule object (strings double-quoted: valid YAML, no surprises). */
export function toYaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  const scalar = (v) => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(String(v)));
  if (Array.isArray(value)) {
    return value.map((v) => {
      if (v && typeof v === 'object') {
        const body = toYaml(v, indent + 2).replace(/^ +/, '');
        return `${pad}- ${body}`;
      }
      return `${pad}- ${scalar(v)}`;
    }).join('\n');
  }
  return Object.entries(value).map(([k, v]) => {
    if (v && typeof v === 'object') return `${pad}${k}:\n${toYaml(v, indent + 2)}`;
    return `${pad}${k}: ${scalar(v)}`;
  }).join('\n');
}

export function rulesFileText(config) {
  return [
    '# GENERATED from aiops/kira/slo.config.json by aiops/kira/scripts/gen-slo-rules.mjs - do not edit by hand.',
    '# Availability SLOs measured at the gateway; recording rules for 5m/30m/1h/6h error ratios and burn',
    '# rates, plus multi-window burn-rate alerts (Slo*, deliberately NOT Aiops*: Kira\'s incident detector',
    '# ignores them, so the SLO layer can never change what Kira is asked).',
    toYaml(buildRules(config)),
    '',
  ].join('\n');
}

// ---- error budget maths (pure) ------------------------------------------------

/**
 * Budget for one service from per-minute samples [{t, req, err}] inside the
 * window. When less than a full window has been observed, the window's
 * request volume is PROJECTED from the observed rate (and said so), so one
 * outage on day 1 is weighed against a week's traffic, not an hour's.
 */
export function budgetFor(samples, { objective, windowMs, now }) {
  const inWin = samples.filter((s) => now - s.t <= windowMs);
  const total = inWin.reduce((n, s) => n + s.req, 0);
  const bad = inWin.reduce((n, s) => n + s.err, 0);
  // From the OLDEST sample (not the first in the array: callers need not sort).
  const oldest = inWin.reduce((m, s) => Math.min(m, s.t), Infinity);
  const observedMs = inWin.length ? Math.min(windowMs, now - oldest + 60_000) : 0;
  const projected = observedMs > 0 && observedMs < windowMs ? (total / observedMs) * windowMs : total;
  const allowed = (1 - objective) * projected;
  const consumed = allowed > 0 ? bad / allowed : bad > 0 ? Infinity : 0;
  return {
    objective,
    requests: Math.round(total),
    errors: Math.round(bad),
    sli: total > 0 ? 1 - bad / total : 1,
    allowed_errors: Math.round(allowed * 10) / 10,
    consumed: Number.isFinite(consumed) ? consumed : null,
    remaining: Number.isFinite(consumed) ? 1 - consumed : null,
    observed_hours: Math.round((observedMs / 3_600_000) * 10) / 10,
    projected: observedMs > 0 && observedMs < windowMs,
  };
}

/** Errors (and requests) recorded between two instants, e.g. one incident. */
export function badBetween(samples, fromMs, toMs) {
  const s = samples.filter((x) => x.t >= fromMs - 60_000 && x.t <= toMs + 60_000);
  return { errors: Math.round(s.reduce((n, x) => n + x.err, 0)), requests: Math.round(s.reduce((n, x) => n + x.req, 0)) };
}

// ---- tracker (impure: Prometheus + a JSON file) ----------------------------------

/** One instant-query value from Prometheus, or null. */
export async function promValue(prometheusUrl, q, fetchImpl = fetch) {
  const r = await fetchImpl(`${prometheusUrl}/api/v1/query?query=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`prometheus ${r.status}`);
  const body = await r.json();
  const v = body?.data?.result?.[0]?.value?.[1];
  return v === undefined ? null : Number(v);
}

export function createSloTracker({ prometheusUrl, config = loadConfig(), file = null, now = () => Date.now(), query = (q) => promValue(prometheusUrl, q) }) {
  const windowMs = config.window_days * 86_400_000;
  /** { svc: [{t, req, err}] } */
  let samples = {};
  if (file && existsSync(file)) {
    try { samples = JSON.parse(readFileSync(file, 'utf8')); } catch { samples = {}; }
  }
  const state = { last_sample_at: null, last_error: null };
  let timer = null;

  function prune() {
    const cut = now() - windowMs;
    for (const k of Object.keys(samples)) samples[k] = samples[k].filter((s) => s.t >= cut);
  }

  /** Record the last minute for every service (rates over 1m x 60 s). */
  async function sample() {
    const t = now();
    try {
      for (const [svc, cfg] of Object.entries(config.services)) {
        const [req, err] = await Promise.all([query(`(${rateExpr(cfg, '1m')}) * 60`), query(`(${rateExpr(cfg, '1m', true)}) * 60`)]);
        (samples[svc] ??= []).push({ t, req: Math.max(0, req ?? 0), err: Math.max(0, err ?? 0) });
      }
      prune();
      state.last_sample_at = new Date(t).toISOString();
      state.last_error = null;
      if (file) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(samples));
      }
    } catch (e) {
      state.last_error = String(e.message).slice(0, 200);
    }
  }

  /** Budget per service + current burn rates (from the Prometheus recording rules). */
  async function summary() {
    const burn = {};
    for (const w of ['5m', '1h', '6h']) {
      for (const svc of Object.keys(config.services)) {
        const v = await query(`aiops:slo_burn_rate:${w}{slo_service="${svc}"}`).catch(() => null);
        (burn[svc] ??= {})[w] = v === null ? null : Math.round(v * 100) / 100;
      }
    }
    return {
      objective: config.objective,
      window_days: config.window_days,
      measured_at: 'gateway',
      ...state,
      services: Object.entries(config.services).map(([svc, cfg]) => ({
        service: svc,
        label: cfg.label,
        ...budgetFor(samples[svc] ?? [], { objective: objectiveOf(config, svc), windowMs, now: now() }),
        burn_rate: burn[svc],
      })),
    };
  }

  return {
    sample,
    summary,
    /** For a postmortem: errors in [from, to] and the share of the window budget they used. */
    consumedBetween(svc, fromMs, toMs) {
      const s = samples[svc] ?? [];
      const b = badBetween(s, fromMs, toMs);
      const whole = budgetFor(s, { objective: objectiveOf(config, svc), windowMs, now: now() });
      return { ...b, allowed_errors: whole.allowed_errors, share_of_budget: whole.allowed_errors > 0 ? b.errors / whole.allowed_errors : null, projected: whole.projected };
    },
    start(intervalMs = 60_000) {
      if (!timer) {
        sample();
        timer = setInterval(sample, intervalMs);
        timer.unref?.();
      }
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
    _samples: () => samples,
  };
}
