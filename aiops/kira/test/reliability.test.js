import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.KIRA_TRACE_QUIET = '1';
process.env.KIRA_SLO = '0';
const slo = await import('../src/slo.js');
const pm = await import('../src/postmortem.js');
const { createIncidentManager } = await import('../src/incidents.js');
const { withRepoLock } = await import('../src/faults.js');
const { scoreboardFrom, evalAccuracy, latestEval, wilson } = await import('../src/reliability.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// ---- SLO ---------------------------------------------------------------------------
test('the committed slo-rules.yaml is exactly what slo.config.json generates', () => {
  const committed = readFileSync(join(ROOT, 'infra', 'k8s', 'base', 'monitoring', 'slo-rules.yaml'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(committed, slo.rulesFileText(slo.loadConfig()));
});

test('rules: measured at the gateway, 4 windows x requests/errors per service, Slo* alerts never Aiops*', () => {
  const cfg = slo.loadConfig();
  const rules = slo.buildRules(cfg).spec.groups[0].rules;
  const svcs = Object.keys(cfg.services);
  assert.equal(rules.filter((r) => r.record?.startsWith('aiops:slo_requests:')).length, svcs.length * 4);
  assert.ok(rules.filter((r) => r.expr.includes('http_requests_total')).every((r) => r.expr.includes('job="gateway"')));
  const alerts = rules.filter((r) => r.alert);
  assert.deepEqual(alerts.map((a) => a.alert), ['SloErrorBudgetBurnFast', 'SloErrorBudgetBurnSlow']);
  assert.ok(alerts.every((a) => !/^Aiops/.test(a.alert)), 'Kira\'s incident detector only takes Aiops* alerts');
  assert.match(alerts[0].expr, /aiops:slo_burn_rate:1h > 14\.4 and on\(slo_service\) aiops:slo_burn_rate:5m > 14\.4/);
  // F5 must count: GET /api/orders is an orders route, and 5xx (502 from the gateway) are errors.
  assert.match(slo.rateExpr(cfg.services.orders, '5m', true), /method="GET",route=~"\/api\/orders\|\/api\/orders\/:id\|.*status=~"5\.\."/);
  assert.throws(() => slo.rateExpr({ routes: [['GET', '/x"} or vector(1) #']] }, '5m'), /unsafe route/);
});

test('budget: full window, projected window, and an outage on day 1 weighed against a week', () => {
  const H = 3_600_000;
  const now = 100 * 24 * H;
  const minute = (t, req, err = 0) => ({ t, req, err });
  // 7 days observed at 10 req/min, 0.1 % errors -> uses 20 % of a 99.5 % budget.
  const full = Array.from({ length: 7 * 24 * 60 }, (_, i) => minute(now - i * 60_000, 10, i % 100 === 0 ? 0.1 * 100 / 10 : 0));
  const b = slo.budgetFor(full, { objective: 0.995, windowMs: 7 * 24 * H, now });
  assert.equal(b.projected, false);
  assert.ok(Math.abs(b.consumed - 0.2) < 0.01, `consumed ${b.consumed}`);
  // Only 1 h observed, one 5-minute outage of 50 bad requests: the window volume is projected.
  const hour = Array.from({ length: 60 }, (_, i) => minute(now - i * 60_000, 10, i < 5 ? 10 : 0));
  const p = slo.budgetFor(hour, { objective: 0.995, windowMs: 7 * 24 * H, now });
  assert.equal(p.projected, true);
  assert.equal(p.errors, 50);
  assert.ok(p.allowed_errors > 500 && p.allowed_errors < 520, `allowed ${p.allowed_errors}`); // 0.5 % of 10/min x 7 days
  assert.ok(p.remaining < 0.95 && p.remaining > 0.85, 'the outage visibly drains the weekly budget');
  assert.deepEqual(slo.budgetFor([], { objective: 0.995, windowMs: H, now }).remaining, 1);
  assert.deepEqual(slo.badBetween(hour, now - 5 * 60_000, now), { errors: 50, requests: 70 });
});

test('tracker: samples every service per minute from Prometheus and reports budget + burn', async () => {
  let t = 1_000_000;
  const tracker = slo.createSloTracker({
    config: slo.loadConfig(), now: () => t,
    query: async (q) => (q.startsWith('aiops:slo_burn_rate') ? 3 : q.includes('status=~"5..') ? (q.includes('/api/orders') ? 6 : 0) : 60),
  });
  await tracker.sample();
  t += 60_000;
  await tracker.sample();
  const s = await tracker.summary();
  const orders = s.services.find((x) => x.service === 'orders');
  assert.equal(orders.errors, 12);
  assert.equal(orders.requests, 120);
  assert.ok(orders.remaining < 1);
  assert.equal(orders.burn_rate['1h'], 3);
  assert.equal(s.services.find((x) => x.service === 'product').errors, 0);
  assert.equal(tracker.consumedBetween('orders', 1_000_000, t).errors, 12);
});

// ---- postmortem ---------------------------------------------------------------------
const ANSWER = '### Root cause\n**Category:** bad-config\nThe `orders` service cannot resolve postgres-replica.\n\n### Evidence\n- logs: ENOTFOUND\n\n### Blast radius\ngateway, frontend\n\n### Recommended fix\nRevert the config.\n\n### Prevention\nValidate DB host at deploy time.';
const INCIDENT = {
  id: 'INC-0042', status: 'resolved', services: ['orders'], categories: ['bad-config'],
  alerts: [{ alertname: 'AiopsPodNotReady', service: 'orders', severity: 'warning' }],
  first_alert_active_at: '2026-12-02T10:00:00Z', detected_at: '2026-12-02T10:02:30Z',
  investigating_at: '2026-12-02T10:02:30Z', diagnosed_at: '2026-12-02T10:04:00Z',
  cleared_at: '2026-12-02T10:07:00Z', resolved_at: '2026-12-02T10:08:00Z', answer: ANSWER,
  change_correlation: { likely: { sha: 'a'.repeat(40), short: 'aaaaaaa', subject: 'chore(fault): arm F5 orders bad config', committed_at: '2026-12-02T09:59:00Z', deployed_at: '2026-12-02T09:59:10Z' } },
};
const CHANGES = [
  { sha: 'b'.repeat(40), short: 'bbbbbbb', subject: 'chore(fault): disarm F5 orders bad config', committed_at: '2026-12-02T10:05:00Z', deployed_at: '2026-12-02T10:05:10Z' },
  { sha: 'a'.repeat(40), short: 'aaaaaaa', subject: 'chore(fault): arm F5 orders bad config', committed_at: '2026-12-02T09:59:00Z', deployed_at: '2026-12-02T09:59:10Z' },
];

test('facts: timeline, TTD/TTDiag/TTR, fix commit, Kira sections, severity from the budget', () => {
  const f = pm.postmortemFacts({ incident: INCIDENT, changes: CHANGES, budget: { orders: { errors: 120, requests: 400, share_of_budget: 0.6 } } });
  assert.equal(f.ttd_s, 150);
  assert.equal(f.ttdiag_s, 90);
  assert.equal(f.ttr_s, 420);
  assert.equal(f.fix.short, 'bbbbbbb');
  assert.equal(f.fix_to_recovery_s, 110);
  assert.equal(f.category, 'bad-config');
  assert.match(f.sections.prevention, /Validate DB host/);
  assert.equal(f.severity.level, 'SEV-2');
  assert.equal(pm.fileNameFor(f), '2026-12-02-INC-0042-orders-bad-config.md');
  // Origin first (correlation match), collateral after; alerts grouped, no repeats.
  const g = pm.postmortemFacts({ incident: { ...INCIDENT, services: ['gateway', 'orders'], change_correlation: { ...INCIDENT.change_correlation, matched_service: 'orders' }, alerts: [{ alertname: 'AiopsHigh5xxRate', service: 'gateway' }, { alertname: 'AiopsHigh5xxRate', service: 'frontend' }, { alertname: 'AiopsPodNotReady', service: 'orders' }] }, changes: CHANGES });
  assert.deepEqual(g.services, ['orders', 'gateway']);
  // No correlation match: Kira's root cause decides (INC-0015 had gateway first and matched_service null).
  const h = pm.postmortemFacts({ incident: { ...INCIDENT, services: ['gateway', 'frontend', 'orders'], change_correlation: { likely: { ...INCIDENT.change_correlation.likely, deployments: [] }, matched_service: null } }, changes: CHANGES });
  assert.equal(h.origin, 'orders');
  const k = pm.postmortemFacts({ incident: { ...INCIDENT, answer: 'x', services: ['gateway', 'orders'], change_correlation: { likely: { ...INCIDENT.change_correlation.likely, deployments: ['orders'] }, matched_service: null } }, changes: CHANGES });
  assert.equal(k.origin, 'orders', 'then the service the change deployed');
  assert.deepEqual(g.alerts, ['AiopsHigh5xxRate (gateway, frontend)', 'AiopsPodNotReady (orders)']);
  assert.match(pm.buildMarkdown(g, { summary: 'x', summarySource: 'fallback' }), /^# Postmortem INC-0042 — orders bad-config \(also affected: gateway\)/);
});

test('markdown: every required section, linked commits, quotes Kira, says how the summary was made', () => {
  const f = pm.postmortemFacts({ incident: INCIDENT, changes: CHANGES, budget: { orders: { errors: 120, requests: 400, share_of_budget: 0.6, projected: true } } });
  const md = pm.buildMarkdown(f, { summary: pm.fallbackSummary(f), summarySource: 'fallback', repoUrl: 'https://github.com/x/y', generatedAt: '2026-12-02T10:09:00Z' });
  for (const h of ['## Summary', '## Impact and key times', '## Timeline', '## Root cause (Kira)', '## Evidence (Kira)', '## Blast radius', '## What went well', '## What to improve', '### Prevention (Kira)', '## Linked commits']) assert.ok(md.includes(h), h);
  assert.match(md, /\*\*Severity:\*\* SEV-2/);
  assert.match(md, /\| 2 min 30 s \| 1 min 30 s \| 7 min 00 s \|/);
  assert.match(md, /\| orders \| 120 \| 400 \| 60\.0% \(projected window\) \|/);
  assert.match(md, /Fix: \[`bbbbbbb`\]\(https:\/\/github\.com\/x\/y\/commit\/b{40}\) chore\(fault\): disarm/);
  assert.match(md, /> The `orders` service cannot resolve postgres-replica\./);
  assert.match(md, /generated deterministically/);
  assert.match(pm.fallbackSummary(f), /costing 120 failed orders requests/);
});

test('generate: model summary when available, fallback when it times out; file written and committed', async () => {
  const written = {};
  const committed = [];
  const deps = (narrate) => ({
    changes: async () => CHANGES, budgetFor: (svc) => (svc === 'orders' ? { errors: 120, requests: 400, share_of_budget: 0.6 } : { errors: 0, requests: 100, share_of_budget: 0 }),
    sloServices: ['orders', 'product'], narrate, writeFile: async (file, text) => { written[file] = text; }, commit: async (file, msg) => { committed.push([file, msg]); return { sha: 'ccc' }; },
    repoUrl: null, objective: 0.995, windowDays: 7,
  });
  const a = await pm.generatePostmortem(INCIDENT, deps(async () => 'The orders service lost its database host after a config change; 120 order-history requests failed until the change was disarmed.'));
  assert.equal(a.summary_source, 'model');
  assert.deepEqual(committed[0], ['2026-12-02-INC-0042-orders-bad-config.md', 'docs(postmortem): INC-0042 orders bad-config']);
  assert.ok(!written[a.file].includes('| product |'), 'services with no errors and not involved are left out');
  const b = await pm.generatePostmortem(INCIDENT, deps(async () => { throw new Error('timeout'); }));
  assert.equal(b.summary_source, 'fallback');
});

// ---- incident manager hook ------------------------------------------------------------
test('incident manager: records when alerts cleared and calls onResolved once, after the quiet period', async () => {
  let t = Date.parse('2026-12-02T10:00:00Z');
  let firing = [{ alertname: 'AiopsPodNotReady', service: 'orders', category: 'bad-config', severity: 'warning', active_at: '2026-12-02T09:59:00Z' }];
  const resolved = [];
  const m = createIncidentManager({ fetchAlerts: async () => firing, runInvestigation: async () => ({ answer: ANSWER }), autoInvestigate: false, now: () => t, resolveAfterMs: 60_000, onResolved: (i) => resolved.push(i) });
  await m.tick();
  firing = [];
  t += 15_000;
  await m.tick();
  assert.equal(m.snapshot().current.cleared_at, '2026-12-02T10:00:15.000Z');
  t += 60_000;
  await m.tick();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].cleared_at, '2026-12-02T10:00:15.000Z');
  assert.equal(resolved[0].status, 'resolved');
});

// ---- repo lock --------------------------------------------------------------------------
test('repo lock: a second change WAITS for the first instead of being refused; times out if stuck', async () => {
  const order = [];
  const a = withRepoLock('a', async () => { order.push('a-start'); await new Promise((r) => setTimeout(r, 120)); order.push('a-end'); });
  const b = withRepoLock('b', async () => { order.push('b'); }, { pollMs: 20 });
  await Promise.all([a, b]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b']);
  const hold = withRepoLock('hold', () => new Promise((r) => setTimeout(r, 200)));
  await assert.rejects(withRepoLock('late', async () => {}, { waitMs: 50, pollMs: 10 }), /still in progress/);
  await hold;
});

// ---- scoreboard ----------------------------------------------------------------------------
test('scoreboard: incidents per service, mean time to detect / recover; eval accuracy from a CSV', () => {
  const s = scoreboardFrom([INCIDENT, { ...INCIDENT, id: 'INC-2', services: ['gateway'], first_alert_active_at: '2026-12-02T11:00:00Z', detected_at: '2026-12-02T11:01:00Z', cleared_at: '2026-12-02T11:03:00Z' }]);
  assert.equal(s.incidents, 2);
  assert.equal(s.mttd_s, (150 + 60) / 2);
  assert.equal(s.mttr_s, (420 + 180) / 2);
  assert.deepEqual(s.by_service.map((x) => [x.service, x.incidents]), [['orders', 1], ['gateway', 1]]);
  const csv = 'timestamp,scenario,expected_origin,expected_category,run,correct\n2026-11-30T1,F1,order,code-bug,1,true\n2026-11-30T2,F1,order,code-bug,auto,false\n2026-11-30T3,F2,product,latency,1,false\n';
  assert.deepEqual(evalAccuracy('kira-eval-v2-2026-11-30-1714.csv', csv), { file: 'kira-eval-v2-2026-11-30-1714.csv', label: 'v2', runs: 2, correct: 1, accuracy: 50 });
});

test('the real v2 CSV gives the published 33/35 (94%)', () => {
  const name = 'kira-eval-v2-2026-11-30-1714.csv';
  const r = evalAccuracy(name, readFileSync(join(ROOT, 'docs', 'evaluation', name), 'utf8'));
  assert.equal(`${r.correct}/${r.runs} ${r.accuracy}%`, '33/35 94%');
});

test('headline accuracy: v2 + v3 pooled (identical diagnosis code) = 67/70, 95.7%, Wilson 88.1-98.5%', () => {
  const h = latestEval(join(ROOT, 'docs', 'evaluation'));
  assert.equal(`${h.correct}/${h.runs}`, '67/70');
  assert.equal(h.accuracy, 95.7);
  assert.deepEqual(h.ci95, [88.1, 98.5]);
  assert.deepEqual(h.parts.map((p) => `${p.label} ${p.correct}/${p.runs}`), ['v2 33/35', 'v3 34/35']);
  const [lo, hi] = wilson(33, 35);
  assert.equal((lo * 100).toFixed(1), '81.4');
  assert.equal((hi * 100).toFixed(1), '98.4');
});
