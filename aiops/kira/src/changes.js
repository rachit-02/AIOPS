/**
 * Deploy correlation and human-approved rollback.
 *
 * CORRELATION. Every change to the cluster is a commit under infra/k8s/ (image
 * tag write-backs from CI, config changes, fault arms). Given an incident's
 * start time, the most likely trigger is the latest such change deployed
 * shortly before it - with the time gap as the evidence. This is computed
 * deterministically and attached to automatically detected incidents. It is
 * deliberately NOT fed to the model's investigation: the diff of a seeded fault
 * names the fault, which would make the evaluation meaningless.
 *
 * ROLLBACK. A human clicks "Roll back <commit>" in the dashboard after seeing
 * exactly what will be reverted. This module then makes a NEW commit with
 * `git revert` (never reset, never force-push), pushes it, and asks ArgoCD to
 * sync. Kira itself never triggers it.
 */
import { git, kubectl, pushWithRebase, withRepoLock, nudgeArgo, assertOnMain } from './faults.js';

const INFRA = 'infra/k8s/';
export const CORRELATION_WINDOW_MS = 30 * 60 * 1000;

// ---- pure decision logic (unit-tested) ---------------------------------------------

/** Deployments a change touches, from its files and its diff text. */
export function deploymentsTouched(files, diffText) {
  const out = new Set();
  for (const f of files) {
    const m = /^infra\/k8s\/base\/([^/]+)\//.exec(f);
    if (m && !['monitoring'].includes(m[1])) out.add(m[1]);
  }
  for (const m of String(diffText).matchAll(/aiops-([a-z]+):[\w.-]+/g)) out.add(m[1]); // image tags
  for (const m of String(diffText).matchAll(/kind: Deployment\s+[+-]?\s*metadata:\s+[+-]?\s*name: ([a-z0-9-]+)/g)) out.add(m[1]);
  return [...out];
}

/**
 * The most likely triggering change: deployed at most `windowMs` before the
 * incident started (and not after it). Changes touching one of the incident's
 * services win; otherwise the latest change. null when there is none.
 */
export function likelyCause(changes, incidentStartMs, services = [], windowMs = CORRELATION_WINDOW_MS) {
  const at = (c) => Date.parse(c.deployed_at ?? c.committed_at);
  const candidates = changes
    .filter((c) => Number.isFinite(at(c)) && at(c) <= incidentStartMs && incidentStartMs - at(c) <= windowMs)
    .filter((c) => !c.is_revert_of_fault_disarm)
    .sort((a, b) => at(b) - at(a));
  if (!candidates.length) return null;
  const touching = candidates.find((c) => c.deployments?.some((d) => services.includes(d)));
  const pick = touching ?? candidates[0];
  return {
    change: pick,
    gap_s: Math.round((incidentStartMs - at(pick)) / 1000),
    matched_service: touching ? pick.deployments.find((d) => services.includes(d)) : null,
  };
}

/** Whether a commit may be rolled back from the dashboard, and why not. */
export function rollbackPolicy({ files = [], subject = '', parents = 1, alreadyReverted = false, onMain = true }) {
  if (!onMain) return { allowed: false, reason: 'not on origin/main' };
  if (parents > 1) return { allowed: false, reason: 'merge commits are not rolled back from the dashboard' };
  if (!files.length) return { allowed: false, reason: 'the commit changes no files' };
  if (files.some((f) => !f.startsWith(INFRA))) {
    return { allowed: false, reason: 'only commits that change infra/k8s/** (config, image tags) can be rolled back here' };
  }
  if (/^chore\(fault\): disarm/i.test(subject)) {
    return { allowed: false, reason: 'this is a fault-catalogue disarm; use the Disarm button for the fault flow' };
  }
  if (alreadyReverted) return { allowed: false, reason: 'this commit has already been reverted' };
  return { allowed: true, reason: '' };
}

/** "+ image: x:abc" style summary of a diff: only changed lines, no headers or comments. */
export function summariseDiff(diffText, maxLines = 14) {
  const lines = String(diffText).split('\n')
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l))
    .filter((l) => !/^[+-]\s*#/.test(l) && l.slice(1).trim() !== '');
  return { lines: lines.slice(0, maxLines), truncated: Math.max(0, lines.length - maxLines) };
}

// ---- Git / ArgoCD ------------------------------------------------------------------

async function fetchMain() {
  await git(['fetch', '-q', 'origin', 'main']).catch(() => {});
}

/** ArgoCD's sync history: [{ revision, deployed_at }] newest first. */
export async function argoHistory() {
  try {
    const { stdout } = await kubectl(['-n', 'argocd', 'get', 'application', 'aiops-dev', '-o', 'json']);
    const app = JSON.parse(stdout);
    return (app.status?.history ?? [])
      .map((h) => ({ revision: h.revision, deployed_at: h.deployedAt }))
      .sort((a, b) => String(b.deployed_at).localeCompare(String(a.deployed_at)));
  } catch {
    return [];
  }
}

async function isAncestor(a, b) {
  try {
    await git(['merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    return false;
  }
}

/** When ArgoCD first deployed a revision that contains `sha` (null if not yet / unknown). */
async function deployedAt(sha, history) {
  let first = null;
  for (const h of [...history].reverse()) { // oldest first
    if (h.revision && (await isAncestor(sha, h.revision))) { first = h.deployed_at; break; }
  }
  return first;
}

async function commitDetails(sha) {
  const { stdout: meta } = await git(['show', '-s', '--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s%x1f%P', sha]);
  const [full, short, date, author, subject, parentList] = meta.trim().split('\x1f');
  const { stdout: names } = await git(['show', '--format=', '--name-only', sha]);
  const files = names.split('\n').map((x) => x.trim()).filter(Boolean);
  const { stdout: diff } = await git(['show', '--format=', '--unified=0', sha, '--', INFRA]);
  return { sha: full, short, committed_at: date, author, subject, parents: parentList.split(' ').filter(Boolean).length, files, diff };
}

/** infra/k8s changes on origin/main in the last `minutes`, newest first. */
export async function recentChanges({ minutes = 90 } = {}) {
  await fetchMain();
  const { stdout } = await git(['log', 'origin/main', `--since=${minutes} minutes ago`, '--format=%H', '--', INFRA]);
  const shas = stdout.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 25);
  const history = await argoHistory();
  const out = [];
  for (const sha of shas) {
    const d = await commitDetails(sha);
    out.push({
      sha: d.sha, short: d.short, subject: d.subject, author: d.author, committed_at: d.committed_at,
      deployed_at: await deployedAt(d.sha, history),
      files: d.files, deployments: deploymentsTouched(d.files, d.diff), diff: summariseDiff(d.diff),
    });
  }
  return out;
}

/** The correlation attached to an incident: { likely, gap_s, ... } or { likely: null }. */
export async function correlateIncident(incident) {
  const start = Date.parse(incident.first_alert_active_at ?? incident.detected_at);
  const changes = await recentChanges({ minutes: 120 });
  const cause = likelyCause(changes, start, incident.services ?? []);
  if (!cause) {
    return { likely: null, window_min: CORRELATION_WINDOW_MS / 60000, checked: changes.length, note: `no infra/k8s change was deployed in the ${CORRELATION_WINDOW_MS / 60000} minutes before the incident started` };
  }
  const c = cause.change;
  return {
    likely: { sha: c.sha, short: c.short, subject: c.subject, author: c.author, committed_at: c.committed_at, deployed_at: c.deployed_at, deployments: c.deployments, diff: c.diff },
    gap_s: cause.gap_s,
    matched_service: cause.matched_service,
    window_min: CORRELATION_WINDOW_MS / 60000,
    checked: changes.length,
    rollback: rollbackPolicy({ files: c.files, subject: c.subject, parents: 1 }),
  };
}

// ---- rollback ----------------------------------------------------------------------

async function alreadyReverted(sha) {
  const { stdout } = await git(['log', 'origin/main', '--format=%H', `--grep=This reverts commit ${sha}`]);
  return stdout.trim() !== '';
}

/** Exactly what a rollback of `sha` would revert, and whether it is allowed. */
export async function previewRollback(sha) {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error('not a commit id');
  await fetchMain();
  const d = await commitDetails(sha);
  const policy = rollbackPolicy({
    files: d.files, subject: d.subject, parents: d.parents,
    alreadyReverted: await alreadyReverted(d.sha), onMain: await isAncestor(d.sha, 'origin/main'),
  });
  return {
    sha: d.sha, short: d.short, subject: d.subject, author: d.author, committed_at: d.committed_at,
    files: d.files, deployments: deploymentsTouched(d.files, d.diff), diff: summariseDiff(d.diff, 40), ...policy,
  };
}

/**
 * Revert `sha` as a new commit and deliver it through GitOps. Refuses unless
 * the policy allows it, the repo is on main, and nothing else is staged.
 */
export function rollback(sha, onStage = () => {}) {
  return withRepoLock(`rollback ${String(sha).slice(0, 7)}`, async () => {
    await assertOnMain();
    const p = await previewRollback(sha);
    if (!p.allowed) throw new Error(`rollback refused: ${p.reason}`);
    const { stdout: staged } = await git(['diff', '--cached', '--name-only']);
    if (staged.trim()) throw new Error('rollback refused: other changes are staged in the repository');

    onStage('commit', `Reverting ${p.short} "${p.subject}"`);
    await git(['merge', '--ff-only', '-q', 'origin/main']).catch(() => {}); // pick up CI's tag bumps if behind
    try {
      await git(['revert', '--no-commit', p.sha]);
    } catch (err) {
      await git(['revert', '--abort']).catch(() => {});
      throw new Error(`rollback refused: ${p.short} does not revert cleanly (a later change touched the same lines)`);
    }
    await git([
      '-c', 'user.name=aiops-dashboard', '-c', 'user.email=dashboard@aiops.local',
      'commit', '-q', '-m', `revert: ${p.subject}`, '-m',
      `This reverts commit ${p.sha}.\n\nRolled back from the AIOps dashboard after a human confirmed the change\n` +
        'shown in the incident. Kira suggested the correlation; a person approved the revert.',
    ]);
    const { stdout: head } = await git(['rev-parse', 'HEAD']);
    onStage('push', 'Pushing the revert to main');
    await pushWithRebase(onStage);
    const { stdout: pushed } = await git(['rev-parse', 'HEAD']);

    onStage('sync', 'Asking ArgoCD to sync');
    await nudgeArgo();
    onStage('rollout', 'Waiting for ArgoCD to apply the revert');
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      const h = await argoHistory();
      if (h.length && (await isAncestor(pushed.trim(), h[0].revision))) {
        onStage('done', `Rolled back ${p.short}: ArgoCD deployed ${h[0].revision.slice(0, 7)}`);
        return { reverted: p.sha, revert_commit: pushed.trim(), local_commit: head.trim() };
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    throw new Error('the revert was pushed, but ArgoCD did not deploy it within 180 s - check ArgoCD');
  });
}

