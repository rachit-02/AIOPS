/**
 * Kira v2 - general fixes, each tested against a REAL v1 evaluation failure
 * (fixtures/v1-failures.json: verbatim answers + tool results from the
 * 2026-11-27 run; qwen2.5:7b).
 *
 *   1. latency vs each service's own baseline (v1 F2 run 1: guard said "no
 *      incident" at p50 3 ms / p95 1.75 s)
 *   2. evidence -> category consistency (v1 F2 run 2: "none" despite a latency
 *      anomaly; v1 F3 run 1: "bad-config" despite CrashLoopBackOff)
 *   3. blast radius needs RECENT evidence (v1 F4 run 1: `user` kept by
 *      7-minute-old crash-loop logs from the previous incident)
 *   4. model error / empty output retried once (v1 F1 run 4: CUDA OOM)
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

// Silence the live console trace (see Trace#out); the JSON trace is unaffected.
process.env.KIRA_TRACE_QUIET = '1';
// Test traces go to a temp dir, never next to real investigation traces.
process.env.KIRA_TRACE_DIR = `${process.env.TEMP || process.env.TMPDIR || '/tmp'}/kira-test-traces`;
import { readFileSync } from 'node:fs';
import { investigate, enforceBlastRadius, errorEvidence, noIncidentEvidence, weakSignalEvidence } from '../src/agent.js';
import { decisiveEvidence, checkCategory } from '../src/consistency.js';
import { latencyAnomaly, run as fetchMetrics } from '../src/tools/fetch_metrics.js';
import { stubPrometheus, restore } from './helpers/prometheus.js';

after(restore);

const FIX = JSON.parse(readFileSync(new URL('./fixtures/v1-failures.json', import.meta.url), 'utf8'));
const run = (scenario, n) => FIX.runs.find((r) => r.scenario === scenario && r.run === n);
/** The model's own text: v1 answers already carry v1's post-check note. */
const modelText = (answer) => answer.split('\n').filter((l) => !/^_Evidence check:/.test(l)).join('\n');

function scripted(responses) {
  const calls = [];
  return {
    provider: 'test', model: 'scripted', pricePerMTok: { input: 0, output: 0 }, calls,
    async chat(req) {
      calls.push({ tools: req.tools, last: req.messages.at(-1) });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return { text: '', toolCalls: [], usage: null, raw: null, ...next };
    },
  };
}
/** Replays a v1 run: the model calls the same tools, which return the recorded results. */
function replay(r) {
  const queue = { ...Object.fromEntries(Object.entries(r.tool_results).map(([k, v]) => [k, [...v]])) };
  const calls = Object.entries(r.tool_results).flatMap(([tool, list]) => list.map((x, i) => ({ id: `${tool}-${i}`, name: tool, args: x.arguments })));
  const runTool = async (name) => (queue[name].length > 1 ? queue[name].shift() : queue[name][0]).result;
  return { calls, runTool };
}

// ---- 1. latency against its own baseline --------------------------------------------

test('1: v1 F2 run 1 numbers (p50 3 ms, p95 1.75 s) are a STRONG anomaly against a 5 ms baseline', () => {
  const v = latencyAnomaly({
    current: { p50: 0.0032, p95: 1.7492, p99: 2.43 },
    baseline: { p50: 0.003, p95: 0.005, p99: 0.009 },
    requests: 150,
  });
  assert.equal(v.strength, 'strong');
  assert.ok(v.reasons.some((r) => /^p95 1749 ms vs baseline 5 ms/.test(r)), v.reasons.join('; '));
});

test('1: the last minute catches a fault that started inside a longer window', () => {
  const v = latencyAnomaly({
    current: { p50: 0.004, p95: 0.2, p99: 0.4 }, recent: { p50: 1.21, p95: 1.24 },
    baseline: { p50: 0.004, p95: 0.006, p99: 0.01 }, requests: 150,
  });
  assert.equal(v.strength, 'strong');
  assert.ok(v.reasons.some((r) => /^p50 1210 ms >= 800 ms/.test(r)));
});

test('1: v2 eval HEALTHY run 3 - a noisy p99 alone (frontend 347 ms vs 46 ms) is NOT an anomaly', () => {
  // Real numbers from docs/evaluation/kira-eval-v2-2026-11-30-0840.csv, HEALTHY run 3
  // (trace 2026-11-30T08-48-34-848Z): a healthy system, ~1.2 req/s.
  const frontend = latencyAnomaly({
    current: { p50: 0.0089, p95: 0.0362, p99: 0.3469 }, recent: { p50: 0.0099, p95: 0.0488 },
    baseline: { p50: 0.0074, p95: 0.0224, p99: 0.0464 }, requests: 1.17 * 300,
  });
  assert.equal(frontend, null);
  const order = latencyAnomaly({
    current: { p50: 0.0049, p95: 0.0477, p99: 0.1675 }, recent: { p50: 0.0045, p95: 0.0444 },
    baseline: { p50: 0.0084, p95: 0.0235, p99: 0.0247 }, requests: 0.193 * 300,
  });
  assert.equal(order, null);
});

test('1: steady slow-but-normal service (bcrypt auth ~375 ms) is NOT an anomaly', () => {
  assert.equal(latencyAnomaly({ current: { p50: 0.375, p95: 0.9, p99: 1.03 }, baseline: { p50: 0.37, p95: 0.88, p99: 1.0 }, requests: 40 }), null);
});

test('1: one slow request on a near-idle service is not an anomaly (minimum sample size)', () => {
  assert.equal(latencyAnomaly({ current: { p50: 0.3, p95: 0.6, p99: 0.6 }, baseline: { p50: 0.004, p95: 0.006, p99: 0.01 }, requests: 3 }), null);
});

test('1: with no baseline only the absolute thresholds apply', () => {
  assert.equal(latencyAnomaly({ current: { p50: 0.003, p95: 1.75 }, baseline: {}, requests: 150 }), null);
  assert.equal(latencyAnomaly({ current: { p50: 0.9, p95: 1.0 }, baseline: {}, requests: 150 }).strength, 'strong');
});

test('1: fetch_metrics reports the anomaly with its reasons, and it vetoes BOTH no-incident guards', async () => {
  stubPrometheus({
    jobs: ['product', 'gateway', 'frontend'],
    rate: { product: 0.5, gateway: 1, frontend: 1 },
    latency: { product: { p50: 0.0032, p95: 1.7492, p99: 2.43 }, gateway: { p50: 0.003, p95: 0.006, p99: 0.01 }, frontend: { p50: 0.004, p95: 0.007, p99: 0.01 } },
    baseline: { product: { p50: 0.003, p95: 0.005, p99: 0.009 }, gateway: { p50: 0.003, p95: 0.006, p99: 0.01 }, frontend: { p50: 0.004, p95: 0.007, p99: 0.01 } },
  });
  const metrics = await fetchMetrics({ service: 'all', time_range: '5m' });
  assert.deepEqual(metrics.summary.services_with_errors, []);
  const a = metrics.summary.latency_anomalies;
  assert.deepEqual(a.map((x) => x.service), ['product']);
  assert.equal(a[0].strength, 'strong');
  assert.equal(a[0].baseline_p95_ms, 5);
  assert.ok(a[0].why.length > 0);

  const clean = { summary: { total_pods: 8, ready_pods: 8, recent_restarts: 0, unhealthy: [], rollouts_not_complete: [] } };
  const noLogs = { service: 'all', level_filter: 'error', total_matching_lines: 0, exception_count: 0, messages: [] };
  const ev = { metrics: [metrics], logs: [noLogs], health: [clean] };
  assert.equal(noIncidentEvidence(ev), false, 'clean guard vetoed');
  assert.equal(weakSignalEvidence(ev), null, 'weak-signal guard vetoed');
});

test('1: a steady system (current == baseline) still gets the clean no-incident answer', async () => {
  const steady = { product: { p50: 0.003, p95: 0.006, p99: 0.01 }, gateway: { p50: 0.003, p95: 0.006, p99: 0.01 } };
  stubPrometheus({ jobs: ['product', 'gateway'], latency: steady, baseline: steady });
  const metrics = await fetchMetrics({ service: 'all', time_range: '5m' });
  assert.deepEqual(metrics.summary.latency_anomalies, []);
  const clean = { summary: { total_pods: 8, ready_pods: 8, recent_restarts: 0, unhealthy: [], rollouts_not_complete: [] } };
  const noLogs = { service: 'all', level_filter: 'error', total_matching_lines: 0, exception_count: 0, messages: [] };
  assert.equal(noIncidentEvidence({ metrics: [metrics], logs: [noLogs], health: [clean] }), true);
});

// ---- 2. evidence -> category consistency -----------------------------------------------

test('2: decisive evidence is read from the real v1 tool results', () => {
  const f2 = run('F2', 2);
  assert.deepEqual(decisiveEvidence(f2.tool_results_flat ?? {
    metrics: f2.tool_results.fetch_metrics.map((x) => x.result),
    logs: f2.tool_results.fetch_logs.map((x) => x.result),
    health: f2.tool_results.fetch_health.map((x) => x.result),
  }).map((d) => d.category), ['latency']);
  const f3 = run('F3', 1);
  const c3 = checkCategory(f3.answer, {
    metrics: f3.tool_results.fetch_metrics.map((x) => x.result),
    logs: f3.tool_results.fetch_logs.map((x) => x.result),
    health: f3.tool_results.fetch_health.map((x) => x.result),
  });
  assert.equal(c3.stated, 'bad-config');
  assert.deepEqual(c3.supported, ['crash-loop']);
  assert.equal(c3.contradicts, true);
});

for (const [scenario, n, stated, expected] of [['F2', 2, 'none', 'latency'], ['F3', 1, 'bad-config', 'crash-loop']]) {
  test(`2: v1 ${scenario} run ${n} ("${stated}") is re-asked once; if it keeps the answer it is marked LOW CONFIDENCE, not rewritten`, async () => {
    const r = run(scenario, n);
    const { calls, runTool } = replay(r);
    const original = modelText(r.answer);
    const client = scripted([{ toolCalls: calls }, { text: original }, { text: original }]);
    const { answer } = await investigate('Investigate the last 5 minutes', { verbose: false, retryDelayMs: 0, client, runTool });
    assert.equal(client.calls.length, 3, 'exactly one re-ask');
    assert.deepEqual(client.calls[2].tools, [], 'the re-ask offers no tools');
    assert.match(client.calls[2].last.text, new RegExp(`CONSISTENCY CHECK.*\`${stated}\`.*decisive evidence for \`${expected}\``, 's'));
    assert.match(answer, new RegExp(`^> \\*\\*Low confidence:\\*\\* the stated category \\(\`${stated}\`\\) contradicts decisive tool evidence for \`${expected}\``));
    assert.match(answer, new RegExp(`\\*\\*Category:\\*\\* ${stated}`), 'the model\'s own category is kept, not overwritten');
  });

  test(`2: v1 ${scenario} run ${n}: if the re-check corrects the category, the answer is accepted without a banner`, async () => {
    const r = run(scenario, n);
    const { calls, runTool } = replay(r);
    const corrected = modelText(r.answer).replace(/\*\*Category:\*\*\s*[a-z-]+/i, `**Category:** ${expected}`);
    const client = scripted([{ toolCalls: calls }, { text: modelText(r.answer) }, { text: corrected }]);
    const { answer } = await investigate('Investigate the last 5 minutes', { verbose: false, retryDelayMs: 0, client, runTool });
    assert.doesNotMatch(answer, /Low confidence/);
    assert.match(answer, new RegExp(`\\*\\*Category:\\*\\* ${expected}`));
  });
}

test('2: an answer consistent with the evidence is not re-asked (v1 F4 run 1: out-of-memory + OOMKilled)', async () => {
  const r = run('F4', 1);
  const { calls, runTool } = replay(r);
  const client = scripted([{ toolCalls: calls }, { text: modelText(r.answer) }]);
  await investigate('Investigate the last 5 minutes', { verbose: false, retryDelayMs: 0, client, runTool });
  assert.equal(client.calls.length, 2);
});

// ---- 3. blast radius needs recent evidence ----------------------------------------------

test('3: v1 F4 run 1 - `user` HAD evidence: error logs 2 min old, inside the 5 min window, so the post-check keeps it', () => {
  // Honest finding: these lines are the tail of the PREVIOUS scenario's crash
  // loop, still inside this investigation's window. By the rule "listed only
  // with tool evidence" `user` qualifies. The fix for this case is in the
  // evaluation harness (recovery now also waits for error logs to clear), not
  // in the blast-radius check.
  const r = run('F4', 1);
  const metrics = r.tool_results.fetch_metrics.map((x) => x.result);
  const logs = r.tool_results.fetch_logs.map((x) => x.result);
  const health = r.tool_results.fetch_health.map((x) => x.result);
  const now = Date.parse(r.started_at);
  const { removed } = enforceBlastRadius(modelText(r.answer), metrics, logs, health, { now });
  assert.equal(removed.includes('user'), false);
  assert.equal(removed.includes('auth'), false);
});

test('3: error logs OLDER than the measured window are not evidence; the service is removed, with the new note', () => {
  // Same v1 F4 run 1 data, investigated 10 minutes later: the `user` lines are now
  // outside the 5 minute window.
  const r = run('F4', 1);
  const metrics = r.tool_results.fetch_metrics.map((x) => x.result);
  const logs = r.tool_results.fetch_logs.map((x) => x.result);
  const health = r.tool_results.fetch_health.map((x) => x.result);
  const now = Date.parse(r.started_at) + 10 * 60_000;
  assert.ok(errorEvidence(metrics, logs, health).erroring.has('user'), 'without a cutoff (v1) the old lines count');
  const { answer, removed } = enforceBlastRadius(modelText(r.answer), metrics, logs, health, { now });
  assert.ok(removed.includes('user'), `removed: ${removed.join(', ')}`);
  assert.match(answer, /\*\*Affected services:\*\* auth \(origin\)\.?\s*\n/);
  assert.match(answer, /_Evidence check: removed [a-z, ]*user[a-z, ]* from the blast radius - no tool shows evidence for (it|them) \(no 5xx, latency anomaly, health problem or recent error logs\)\._/);
});

test('3: a service with no evidence at all is removed (unchanged v1 behaviour, new wording)', () => {
  const metrics = [{ query_window: '5m', services: [{ service: 'auth', error_rate_percent: 0 }, { service: 'user', error_rate_percent: 0 }], summary: { services_with_errors: [] } }];
  const health = [{ summary: { unhealthy: [{ service: 'auth', problem: 'OOMKilled - exceeded its memory limit' }], rollouts_not_complete: [] } }];
  const { answer, removed } = enforceBlastRadius('### Blast radius\n**Affected services:** auth (origin), user (collateral)\n', metrics, [], health);
  assert.deepEqual(removed, ['user']);
  assert.match(answer, /\*\*Affected services:\*\* auth \(origin\)\n/);
  assert.match(answer, /no tool shows evidence for it/);
});

test('3: recent error logs still count as evidence', () => {
  const now = Date.now();
  const metrics = [{ query_window: '5m', services: [{ service: 'user', error_rate_percent: 0 }], summary: { services_with_errors: [] } }];
  const logs = [{ service: 'all', level_filter: 'error', total_matching_lines: 1, by_service: [{ service: 'user', lines: 1 }],
    messages: [{ event: 'x', message: 'boom', services: ['user'], last_seen: new Date(now - 60_000).toISOString() }] }];
  assert.ok(errorEvidence(metrics, logs, [], { logsSinceMs: now - 300_000 }).erroring.has('user'));
});

// ---- 4. model errors are retried once ---------------------------------------------------

const ALL3 = [
  { id: 'm', name: 'fetch_metrics', args: { service: 'all', time_range: '5m' } },
  { id: 'l', name: 'fetch_logs', args: { service: 'all', level: 'error', time_range: '5m' } },
  { id: 'h', name: 'fetch_health', args: { service: 'all' } },
];
const quietTools = async (name) => (name === 'fetch_metrics'
  ? { query_window: '5m', services: [{ service: 'order', scrape_up: true, error_rate_percent: 40 }], summary: { services_with_errors: ['order'], latency_anomalies: [] } }
  : name === 'fetch_logs' ? { service: 'all', level_filter: 'error', total_matching_lines: 0, messages: [] }
    : { summary: { total_pods: 8, ready_pods: 8, recent_restarts: 0, unhealthy: [], rollouts_not_complete: [] } });
const ANSWER = '### Root cause\n**Category:** code-bug\n`order` fails.\n### Blast radius\n**Affected services:** order (origin)\n';
// The real v1 F1 run 4 error.
const CUDA = new Error('Ollama returned 500: {"error":"model runner has unexpectedly stopped, this may be due to resource limitations or an internal error, check ollama server logs for details: CUDA error: out of memory\\nCUDA error"}');

test('4: a model-server error (v1 F1 run 4: CUDA out of memory) is retried once and recorded', async () => {
  const events = [];
  const client = scripted([CUDA, { toolCalls: ALL3 }, { text: ANSWER }]);
  const { answer } = await investigate('x', { verbose: false, retryDelayMs: 0, client, runTool: quietTools, onEvent: (e) => events.push(e) });
  assert.match(answer, /`order` fails/);
  const retries = events.filter((e) => e.type === 'model_retry');
  assert.equal(retries.length, 1);
  assert.match(retries[0].reason, /CUDA error: out of memory/);
});

test('4: empty model output is retried once', async () => {
  const events = [];
  const client = scripted([{ toolCalls: ALL3 }, { text: '' }, { text: ANSWER }]);
  const { answer } = await investigate('x', { verbose: false, retryDelayMs: 0, client, runTool: quietTools, onEvent: (e) => events.push(e) });
  assert.match(answer, /`order` fails/);
  assert.match(events.find((e) => e.type === 'model_retry').reason, /empty output/);
});

test('4: a second consecutive failure is not retried again', async () => {
  const client = scripted([CUDA, CUDA]);
  await assert.rejects(investigate('x', { verbose: false, retryDelayMs: 0, client, runTool: quietTools }), /CUDA error/);
  assert.equal(client.calls.length, 2);
});
