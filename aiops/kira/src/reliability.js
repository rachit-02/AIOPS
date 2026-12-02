/**
 * Reliability features around (not inside) Kira: error budgets, automatic
 * postmortems, and the reliability scoreboard. Wired into server.js; none of
 * this is a tool, a prompt or a guard of Kira's diagnosis.
 *
 *   GET  /api/slo                          budget remaining + burn rate per service
 *   GET  /api/postmortems                  list (newest first)
 *   GET  /api/postmortems/:file            one postmortem (markdown)
 *   POST /api/postmortems/:incident/regenerate
 *   GET  /api/scoreboard                   incidents per service, MTTD/MTTR, eval accuracy
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { createSloTracker, loadConfig } from './slo.js';
import { generatePostmortem } from './postmortem.js';
import { git, REPO_ROOT, withRepoLock, pushWithRebase, assertOnMain } from './faults.js';
import { recentChanges } from './changes.js';
import { createModelClient } from './model/index.js';

export const POSTMORTEM_DIR = 'docs/postmortems';
const FILE_RE = /^\d{4}-\d{2}-\d{2}-INC-\d{4}-[a-z0-9-]+\.md$/;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/** Mean of finite numbers, or null. */
const mean = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const secs = (a, b) => (a && b ? (Date.parse(b) - Date.parse(a)) / 1000 : NaN);

/** Pure: per-service incident counts and mean time to detect / recover. */
export function scoreboardFrom(history) {
  const resolved = history.filter((i) => i.status === 'resolved');
  const per = {};
  for (const i of history) {
    for (const s of i.services?.length ? i.services : ['unknown']) {
      const p = (per[s] ??= { service: s, incidents: 0, ttd: [], ttr: [] });
      p.incidents++;
      p.ttd.push(secs(i.first_alert_active_at, i.detected_at));
      if (i.status === 'resolved') p.ttr.push(secs(i.first_alert_active_at ?? i.detected_at, i.cleared_at ?? i.resolved_at));
    }
  }
  return {
    incidents: history.length,
    resolved: resolved.length,
    mttd_s: mean(history.map((i) => secs(i.first_alert_active_at, i.detected_at))),
    mttdiag_s: mean(history.map((i) => (i.answer ? secs(i.detected_at, i.diagnosed_at) : NaN))),
    mttr_s: mean(resolved.map((i) => secs(i.first_alert_active_at ?? i.detected_at, i.cleared_at ?? i.resolved_at))),
    by_service: Object.values(per).map((p) => ({ service: p.service, incidents: p.incidents, mttd_s: mean(p.ttd), mttr_s: mean(p.ttr) }))
      .sort((a, b) => b.incidents - a.incidents),
  };
}

/** Pure: accuracy of the newest full eval run (vN, not sanity runs) from its CSV text. */
export function evalAccuracy(name, csvText) {
  const lines = String(csvText).trim().split(/\r?\n/);
  const head = lines[0].split(',');
  const iRun = head.indexOf('run');
  const iCorrect = head.indexOf('correct');
  let runs = 0;
  let correct = 0;
  for (const l of lines.slice(1)) {
    // The first columns are simple (no quotes) up to `correct`.
    const cells = l.split(',');
    if (!/^\d{4}-/.test(cells[0]) || cells[iRun] === 'auto') continue;
    runs++;
    if (cells[iCorrect] === 'true') correct++;
  }
  return { file: name, label: /kira-eval-(v\d+)/.exec(name)?.[1] ?? 'v1', runs, correct, accuracy: runs ? Math.round((100 * correct) / runs) : null };
}

/** 95% Wilson score interval for k successes in n, as [low, high] fractions. */
export function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

/** Several runs of the SAME Kira code pooled into one figure (with its interval). */
export function pooledAccuracy(label, parts, note = null) {
  const runs = parts.reduce((n, p) => n + p.runs, 0);
  const correct = parts.reduce((n, p) => n + p.correct, 0);
  const [lo, hi] = wilson(correct, runs);
  return {
    label, note, runs, correct,
    accuracy: runs ? Math.round((1000 * correct) / runs) / 10 : null,
    ci95: lo === null ? null : [Math.round(lo * 1000) / 10, Math.round(hi * 1000) / 10],
    files: parts.map((p) => p.file),
    parts: parts.map((p) => ({ label: p.label, correct: p.correct, runs: p.runs })),
  };
}

/**
 * The headline accuracy: docs/evaluation/headline.json names which runs to
 * pool (only runs of identical diagnosis code); without it, the newest run.
 */
export function latestEval(dir = join(REPO_ROOT, 'docs', 'evaluation')) {
  const read = (f) => evalAccuracy(f, readFileSync(join(dir, f), 'utf8'));
  const headline = join(dir, 'headline.json');
  if (existsSync(headline)) {
    const h = JSON.parse(readFileSync(headline, 'utf8'));
    return pooledAccuracy(h.label, h.files.map(read), h.note ?? null);
  }
  const files = readdirSync(dir).filter((f) => /^kira-eval-v\d+-\d{4}-\d{2}-\d{2}-\d{4}\.csv$/.test(f))
    .sort((a, b) => Number(/v(\d+)/.exec(b)[1]) - Number(/v(\d+)/.exec(a)[1]) || b.localeCompare(a));
  if (!files.length) return null;
  const one = read(files[0]);
  return pooledAccuracy(one.label, [one]);
}

export function createReliability({ runExclusive, isModelIdle, historyFile }) {
  const sloConfig = loadConfig();
  const slo = createSloTracker({ prometheusUrl: config.prometheusUrl, config: sloConfig, file: join(REPO_ROOT, 'aiops', 'kira', 'incidents', 'slo-samples.json') });
  if (process.env.KIRA_SLO !== '0') slo.start(60_000);
  const lastResult = new Map();
  let repoUrl = null;
  git(['remote', 'get-url', 'origin']).then(({ stdout }) => {
    repoUrl = stdout.trim().replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
  }).catch(() => {});

  /** The model writes 2-3 sentences - only when nothing else needs it, and briefly. */
  async function narrate(prompt) {
    if (process.env.KIRA_POSTMORTEM_LLM === '0' || !isModelIdle()) return null;
    const client = createModelClient();
    const res = await runExclusive(() => withTimeout(client.chat({
      system: 'You write short, factual incident summaries. Plain sentences only.',
      messages: [{ role: 'user', content: prompt }],
      tools: [],
    }), Number(process.env.KIRA_POSTMORTEM_LLM_MS) || 20_000));
    return res?.text ?? null;
  }

  async function commit(file, message) {
    if (process.env.KIRA_POSTMORTEM_COMMIT === '0') return { skipped: 'KIRA_POSTMORTEM_COMMIT=0' };
    const rel = `${POSTMORTEM_DIR}/${file}`;
    return withRepoLock(`postmortem ${file}`, async () => {
      await assertOnMain();
      await git(['add', '--', rel]);
      await git(['-c', 'user.name=aiops-dashboard', '-c', 'user.email=dashboard@aiops.local', 'commit', '-q', '-m', message, '-m',
        'Generated automatically when the incident resolved (aiops/kira/src/postmortem.js).\nDocs only: no CI build, nothing for ArgoCD to deploy.', '--', rel]);
      await pushWithRebase(() => {});
      const { stdout } = await git(['rev-parse', '--short', 'HEAD']);
      return { sha: stdout.trim() };
    });
  }

  async function postmortemFor(incident) {
    const r = await generatePostmortem(incident, {
      changes: () => recentChanges({ minutes: 240 }),
      budgetFor: (svc, from, to) => slo.consumedBetween(svc, from, to),
      sloServices: Object.keys(sloConfig.services),
      narrate,
      writeFile: async (file, text) => {
        mkdirSync(join(REPO_ROOT, POSTMORTEM_DIR), { recursive: true });
        writeFileSync(join(REPO_ROOT, POSTMORTEM_DIR, file), text, 'utf8');
      },
      commit,
      repoUrl,
      objective: sloConfig.objective,
      windowDays: sloConfig.window_days,
    });
    lastResult.set(incident.id, r);
    return r;
  }

  const readHistory = () => {
    try {
      return existsSync(historyFile) ? JSON.parse(readFileSync(historyFile, 'utf8')) : [];
    } catch {
      return [];
    }
  };

  function routes(app) {
    app.get('/api/slo', async (req, res) => {
      try {
        res.json(await slo.summary());
      } catch (e) {
        res.status(500).json({ error: e.message });
      }
    });

    app.get('/api/postmortems', (req, res) => {
      const dir = join(REPO_ROOT, POSTMORTEM_DIR);
      const files = existsSync(dir) ? readdirSync(dir).filter((f) => FILE_RE.test(f)).sort().reverse() : [];
      res.json({
        postmortems: files.slice(0, 30).map((f) => {
          const text = readFileSync(join(dir, f), 'utf8');
          return {
            file: f,
            incident: /INC-\d{4}/.exec(f)?.[0],
            title: /^# (.+)$/m.exec(text)?.[1] ?? f,
            severity: /\*\*Severity:\*\* (SEV-\d)/.exec(text)?.[1] ?? null,
            generated: /\*\*Generated:\*\* ([\d-]+ [\d:]+)/.exec(text)?.[1] ?? null,
            commit: lastResult.get(/INC-\d{4}/.exec(f)?.[0])?.committed ?? null,
          };
        }),
      });
    });

    app.get('/api/postmortems/:file', (req, res) => {
      if (!FILE_RE.test(req.params.file)) return res.status(400).json({ error: 'bad file name' });
      const p = join(REPO_ROOT, POSTMORTEM_DIR, req.params.file);
      if (!existsSync(p)) return res.status(404).json({ error: 'not found' });
      res.type('text/markdown; charset=utf-8').send(readFileSync(p, 'utf8'));
    });

    app.post('/api/postmortems/:incident/regenerate', async (req, res) => {
      const inc = readHistory().find((i) => i.id === req.params.incident);
      if (!inc) return res.status(404).json({ error: 'no such incident' });
      if (inc.status !== 'resolved') return res.status(409).json({ error: 'incident is not resolved yet' });
      try {
        res.json(await postmortemFor(inc));
      } catch (e) {
        res.status(500).json({ error: e.message });
      }
    });

    app.get('/api/scoreboard', (req, res) => {
      let evaluation = null;
      try {
        evaluation = latestEval();
      } catch {
        /* no eval files */
      }
      res.json({ ...scoreboardFrom(readHistory()), evaluation });
    });
  }

  return { onResolved: (inc) => postmortemFor(inc), routes, slo };
}
