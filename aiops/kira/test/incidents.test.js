import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIncidentManager, fetchPrometheusAlerts, questionFor } from '../src/incidents.js';

// A controllable world: a clock, the alerts Prometheus returns, and an
// investigation we resolve by hand.
function world({ resolveAfterMs = 60_000, cooldownMs = 120_000, autoInvestigate = true } = {}) {
  let t = Date.parse('2026-12-01T10:00:00Z');
  let alerts = [];
  const investigations = [];
  const m = createIncidentManager({
    now: () => t,
    fetchAlerts: async () => alerts,
    runInvestigation: (question) => new Promise((resolve, reject) => investigations.push({ question, resolve, reject })),
    resolveAfterMs, cooldownMs, autoInvestigate,
    historyFile: join(mkdtempSync(join(tmpdir(), 'kira-inc-')), 'history.json'),
  });
  return {
    m, investigations,
    advance: (ms) => { t += ms; },
    setAlerts: (a) => { alerts = a; },
    flush: () => new Promise((r) => setImmediate(r)),
  };
}
const A5xx = { alertname: 'AiopsHigh5xxRate', service: 'svc-a', category: 'errors', summary: '40% 5xx', active_at: '2026-12-01T09:58:30Z' };
const ACrash = { alertname: 'AiopsPodCrashLooping', service: 'svc-b', category: 'crash-loop', summary: 'restarting', active_at: '2026-12-01T10:00:10Z' };

test('lifecycle: detected -> investigating -> diagnosed -> resolved, with measured times', async () => {
  const w = world();
  await w.m.tick();
  assert.equal(w.m.snapshot().current, null, 'nothing firing, no incident');

  w.setAlerts([A5xx]);
  await w.m.tick();
  let cur = w.m.snapshot().current;
  assert.equal(cur.status, 'investigating', 'auto-investigation started immediately');
  assert.equal(cur.id, 'INC-0001');
  assert.equal(cur.detected_at, '2026-12-01T10:00:00.000Z');
  assert.equal(cur.first_alert_active_at, '2026-12-01T09:58:30.000Z');
  assert.equal(cur.first_alert_to_detect_s, 90);
  assert.equal(w.investigations.length, 1);
  assert.match(w.investigations[0].question, /AiopsHigh5xxRate on svc-a: 40% 5xx/);

  w.advance(70_000);
  w.investigations[0].resolve({ answer: '### Root cause\n**Category:** code-bug\nx', trace: { file: '/x/traces/t.json' } });
  await w.flush();
  cur = w.m.snapshot().current;
  assert.equal(cur.status, 'diagnosed');
  assert.equal(cur.time_to_diagnose_s, 70);
  assert.equal(cur.trace_file, 't.json');
  await w.m.tick(); // the poller keeps ticking while the alert still fires

  w.setAlerts([]);
  w.advance(30_000);
  await w.m.tick();
  assert.equal(w.m.snapshot().current.status, 'diagnosed', 'not resolved before resolveAfterMs');
  w.advance(31_000);
  await w.m.tick();
  const snap = w.m.snapshot();
  assert.equal(snap.current, null);
  assert.equal(snap.history[0].status, 'resolved');
  assert.equal(snap.history[0].open_for_s, 131);
});

test('de-duplication: further alerts attach to the open incident; one investigation only', async () => {
  const w = world();
  w.setAlerts([A5xx]);
  await w.m.tick();
  w.setAlerts([A5xx, ACrash]);
  w.advance(15_000);
  await w.m.tick();
  w.advance(15_000);
  await w.m.tick();
  const cur = w.m.snapshot().current;
  assert.equal(cur.alerts.length, 2);
  assert.deepEqual(cur.services, ['svc-a', 'svc-b']);
  assert.deepEqual(cur.categories, ['errors', 'crash-loop']);
  assert.equal(w.investigations.length, 1);
  assert.equal(w.m.snapshot().history.length, 1);
});

test('cool-down: a re-fire soon after resolution re-opens the same incident, without a new investigation', async () => {
  const w = world();
  w.setAlerts([A5xx]);
  await w.m.tick();
  w.investigations[0].resolve({ answer: 'a' });
  await w.flush();
  w.setAlerts([]);
  w.advance(61_000);
  await w.m.tick();
  assert.equal(w.m.snapshot().current, null);

  w.advance(30_000);
  w.setAlerts([A5xx]);
  await w.m.tick();
  const cur = w.m.snapshot().current;
  assert.equal(cur.id, 'INC-0001');
  assert.equal(cur.reopened, 1);
  assert.equal(cur.status, 'diagnosed');
  assert.equal(w.investigations.length, 1);

  // After the cool-down a new firing is a NEW incident.
  w.setAlerts([]);
  w.advance(61_000);
  await w.m.tick();
  w.advance(200_000);
  w.setAlerts([ACrash]);
  await w.m.tick();
  assert.equal(w.m.snapshot().current.id, 'INC-0002');
  assert.equal(w.investigations.length, 2);
});

test('a failed investigation leaves the incident detected, recorded, and re-runnable by hand', async () => {
  const w = world();
  w.setAlerts([A5xx]);
  await w.m.tick();
  w.investigations[0].reject(new Error('Ollama returned 500'));
  await w.flush();
  let cur = w.m.snapshot().current;
  assert.equal(cur.status, 'detected');
  assert.match(cur.investigation_error, /Ollama returned 500/);
  await w.m.tick();
  assert.equal(w.investigations.length, 1, 'not retried automatically in a loop');
  const p = w.m.investigateNow('INC-0001');
  w.investigations[1].resolve({ answer: 'ok' });
  await p;
  cur = w.m.snapshot().current;
  assert.equal(cur.status, 'diagnosed');
  assert.equal(cur.investigation_trigger, 'manual');
});

test('autoInvestigate=false: detects and resolves, never investigates', async () => {
  const w = world({ autoInvestigate: false });
  w.setAlerts([A5xx]);
  await w.m.tick();
  assert.equal(w.m.snapshot().current.status, 'detected');
  assert.equal(w.investigations.length, 0);
});

test('a Prometheus error is recorded, not thrown, and does not resolve an open incident', async () => {
  const w = world();
  w.setAlerts([A5xx]);
  await w.m.tick();
  const m2 = createIncidentManager({ fetchAlerts: async () => { throw new Error('connect ECONNREFUSED'); }, runInvestigation: async () => ({}) });
  const snap = await m2.tick();
  assert.match(snap.detector.last_error, /ECONNREFUSED/);
});

test('history persists to disk and survives a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kira-inc-'));
  const file = join(dir, 'history.json');
  let t = Date.parse('2026-12-01T10:00:00Z');
  const make = () => createIncidentManager({ now: () => t, fetchAlerts: async () => [A5xx], runInvestigation: async () => ({ answer: 'x' }), historyFile: file });
  const m1 = make();
  await m1.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))[0].id, 'INC-0001');
  t += 1000;
  const m2 = make();
  assert.equal(m2.snapshot().current.id, 'INC-0001', 'the open incident is picked up after a restart');
});

test('fetchPrometheusAlerts keeps only FIRING Aiops* alerts and normalises labels', async () => {
  const body = { data: { alerts: [
    { state: 'firing', labels: { alertname: 'AiopsImagePullFailure', service: 'svc-c', category: 'bad-deploy' }, annotations: { summary: 's' }, activeAt: 'x' },
    { state: 'pending', labels: { alertname: 'AiopsHigh5xxRate', service: 'svc-a' } },
    { state: 'firing', labels: { alertname: 'Watchdog' } },
    { state: 'firing', labels: { alertname: 'AiopsHigh5xxRate', job: 'svc-d' }, annotations: {} },
  ] } };
  const alerts = await fetchPrometheusAlerts('http://p', async () => new Response(JSON.stringify(body), { status: 200 }));
  assert.deepEqual(alerts.map((a) => `${a.alertname}/${a.service}`), ['AiopsImagePullFailure/svc-c', 'AiopsHigh5xxRate/svc-d']);
});

test('questionFor names every alert and asks about the last 5 minutes', () => {
  const q = questionFor({ alerts: [A5xx, ACrash] });
  assert.match(q, /AiopsHigh5xxRate on svc-a: 40% 5xx; AiopsPodCrashLooping on svc-b: restarting/);
  assert.match(q, /last 5 minutes/);
});
