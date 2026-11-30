import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deploymentsTouched, likelyCause, rollbackPolicy, summariseDiff, CORRELATION_WINDOW_MS } from '../src/changes.js';

const T = Date.parse('2026-12-01T10:00:00Z');
const at = (minBefore) => new Date(T - minBefore * 60_000).toISOString();

test('deploymentsTouched: from base paths, image tags and patched Deployment names', () => {
  assert.deepEqual(deploymentsTouched(['infra/k8s/base/order/deployment.yaml'], ''), ['order']);
  assert.deepEqual(
    deploymentsTouched(['infra/k8s/overlays/dev/kustomization.yaml'], '-  newTag: abc\n+  newTag: def\n+image: ghcr.io/x/aiops-gateway:def'),
    ['gateway'],
  );
  const faultDiff = '+kind: Deployment\n+metadata:\n+  name: gateway\n+spec:';
  assert.deepEqual(deploymentsTouched(['infra/k8s/overlays/dev/fault.yaml'], faultDiff), ['gateway']);
  assert.deepEqual(deploymentsTouched(['infra/k8s/base/monitoring/alerts.yaml'], ''), [], 'monitoring is not a Deployment');
});

test('likelyCause: the latest change deployed before the incident, within the window; time gap as evidence', () => {
  const changes = [
    { sha: 'c3', committed_at: at(2), deployed_at: at(1.5), deployments: ['gateway'] },
    { sha: 'c2', committed_at: at(20), deployed_at: at(19), deployments: ['product'] },
    { sha: 'c1', committed_at: at(60), deployed_at: at(59), deployments: ['order'] },
  ];
  const r = likelyCause(changes, T, ['gateway']);
  assert.equal(r.change.sha, 'c3');
  assert.equal(r.gap_s, 90);
  assert.equal(r.matched_service, 'gateway');
});

test('likelyCause prefers a change touching an alerting service over a later unrelated one', () => {
  const changes = [
    { sha: 'later-unrelated', deployed_at: at(3), deployments: ['product'] },
    { sha: 'earlier-related', deployed_at: at(10), deployments: ['user'] },
  ];
  assert.equal(likelyCause(changes, T, ['user']).change.sha, 'earlier-related');
  assert.equal(likelyCause(changes, T, ['auth']).change.sha, 'later-unrelated', 'no match -> latest');
});

test('likelyCause: none when nothing was deployed in the window, or only after the incident started', () => {
  assert.equal(likelyCause([{ sha: 'old', deployed_at: at(CORRELATION_WINDOW_MS / 60000 + 1), deployments: [] }], T, []), null);
  assert.equal(likelyCause([{ sha: 'after', deployed_at: new Date(T + 60_000).toISOString(), deployments: [] }], T, []), null);
  assert.equal(likelyCause([], T, []), null);
});

test('likelyCause falls back to the commit time when the ArgoCD deploy time is unknown', () => {
  assert.equal(likelyCause([{ sha: 'x', committed_at: at(4), deployed_at: null, deployments: [] }], T, []).gap_s, 240);
});

test('rollbackPolicy: infra/k8s changes (incl. image tags and fault arms) yes; disarms, app code, merges, repeats no', () => {
  assert.equal(rollbackPolicy({ files: ['infra/k8s/overlays/dev/kustomization.yaml'], subject: 'chore(deploy): abc [skip ci]' }).allowed, true);
  assert.equal(rollbackPolicy({ files: ['infra/k8s/overlays/dev/fault.yaml'], subject: 'chore(fault): arm F6 gateway bad deploy' }).allowed, true);
  const disarm = rollbackPolicy({ files: ['infra/k8s/overlays/dev/fault.yaml'], subject: 'chore(fault): disarm F6 gateway bad deploy' });
  assert.equal(disarm.allowed, false);
  assert.match(disarm.reason, /Disarm button/);
  assert.match(rollbackPolicy({ files: ['services/order/src/index.js'], subject: 'x' }).reason, /only commits that change infra\/k8s/);
  assert.match(rollbackPolicy({ files: ['infra/k8s/a.yaml', 'README.md'], subject: 'x' }).reason, /only commits that change infra\/k8s/);
  assert.match(rollbackPolicy({ files: ['infra/k8s/a.yaml'], subject: 'x', parents: 2 }).reason, /merge/);
  assert.match(rollbackPolicy({ files: ['infra/k8s/a.yaml'], subject: 'x', alreadyReverted: true }).reason, /already been reverted/);
  assert.match(rollbackPolicy({ files: ['infra/k8s/a.yaml'], subject: 'x', onMain: false }).reason, /origin\/main/);
});

test('summariseDiff keeps changed lines only, drops headers and comments, and says what it cut', () => {
  const d = '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-  newTag: abc\n+  newTag: def\n+  # a comment\n+\n' + Array.from({ length: 20 }, (_, i) => `+  line${i}: v`).join('\n');
  const s = summariseDiff(d, 5);
  assert.deepEqual(s.lines.slice(0, 2), ['-  newTag: abc', '+  newTag: def']);
  assert.equal(s.lines.length, 5);
  assert.equal(s.truncated, 17);
});
