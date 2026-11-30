/**
 * Evidence -> category consistency check.
 *
 * Some tool facts settle the fault category on their own, whatever a model
 * makes of the rest. In the v1 evaluation qwen2.5:7b answered "Category: none"
 * four times while fetch_metrics reported a latency anomaly, and "bad-config"
 * once while fetch_health reported a pod in CrashLoopBackOff. After the model
 * answers, its Category is compared with these decisive facts; a contradiction
 * is put back to the model ONCE, and if it persists the answer is marked
 * "low confidence" - never silently rewritten.
 *
 * Nothing here knows about specific faults or services: every rule reads a
 * generic Kubernetes / HTTP / log fact.
 */

export const CATEGORIES = ['code-bug', 'latency', 'crash-loop', 'out-of-memory', 'bad-config', 'bad-deploy', 'none'];

/** A dependency (database) connection failure, as opposed to a proxy's upstream error. */
const DB_ERROR = /postgres|database|DATABASE_URL|password authentication failed/i;

const recent = (m, sinceMs) => {
  if (sinceMs === null || sinceMs === undefined) return true;
  const t = Date.parse(m?.last_seen ?? '');
  return !Number.isFinite(t) || t >= sinceMs;
};

/**
 * Decisive evidence in the tool results: [{ category, evidence }].
 * `sinceMs` ignores log lines older than the investigation's window.
 */
export function decisiveEvidence({ metrics = [], logs = [], health = [] }, { sinceMs = null } = {}) {
  const found = [];
  const add = (category, evidence) => {
    if (!found.some((f) => f.category === category && f.evidence === evidence)) found.push({ category, evidence });
  };

  let healthProblem = false;
  for (const r of health) {
    if ((r?.summary?.unhealthy ?? []).length || (r?.summary?.rollouts_not_complete ?? []).length) healthProblem = true;
    for (const u of r?.summary?.unhealthy ?? []) {
      const p = String(u.problem ?? '');
      const who = u.service ?? u.name;
      const exit = u.last_termination?.exit_code ?? Number(/code (\d+)\)/.exec(p)?.[1]);
      if (/OOMKilled/.test(p) || u.last_termination?.reason === 'OOMKilled') add('out-of-memory', `${who}: ${p}`);
      else if (/image cannot be pulled|ErrImagePull|ImagePullBackOff|InvalidImageName/.test(p)) add('bad-deploy', `${who}: ${p}`);
      // A process that keeps exiting with an error: CrashLoopBackOff, or -
      // caught between two crashes - a recent restart with a non-zero exit.
      // (Observed in v1: the pod was "restarted recently (last exit: Error,
      // code 1)" at the moment of the investigation, not in back-off.)
      else if (/CrashLoopBackOff/.test(p) || (/restarted recently/.test(p) && Number.isFinite(exit) && exit !== 0)) {
        add('crash-loop', `${who}: ${p}`);
      }
    }
  }

  for (const r of logs) {
    for (const m of r?.messages ?? []) {
      if (!recent(m, sinceMs)) continue;
      const who = m.services?.length ? m.services.join(', ') : r.service;
      if (m.has_stack_trace) add('code-bug', `${who}: exception with stack trace "${String(m.message).slice(0, 80)}"`);
      if (m.event === 'readiness_check_failed' || DB_ERROR.test(String(m.message))) {
        add('bad-config', `${who}: dependency/database connection error "${String(m.message).slice(0, 80)}"`);
      }
    }
  }

  // Latency is decisive only when NOTHING else explains it: no 5xx and no
  // health problem. (In v1, the tail of an earlier latency fault sat in the
  // same window as a crash loop; latency must not out-vote the crash.)
  for (const r of metrics) {
    const anomalies = r?.summary?.latency_anomalies ?? [];
    const no5xx = (r?.summary?.services_with_errors ?? []).length === 0;
    if (anomalies.length && no5xx && !healthProblem) {
      const a = anomalies[0];
      add('latency', `${anomalies.map((x) => x.service).join(', ')} slow with no 5xx (${(a.why ?? [`p95 ${a.p95_ms} ms`]).join('; ')})`);
    }
  }
  return found;
}

/** The category an answer states on its **Category:** line (null if none). */
export function answerCategory(answer) {
  const m = /\*\*Category:?\*\*:?\s*`?([a-z-]+)`?/i.exec(String(answer ?? ''));
  return m ? m[1].toLowerCase() : null;
}

/**
 * { stated, decisive, contradicts }. A contradiction = there is decisive
 * evidence and the stated category is none of the categories it supports
 * (a missing Category line counts as a contradiction too).
 */
export function checkCategory(answer, evidence, opts) {
  const decisive = decisiveEvidence(evidence, opts);
  const stated = answerCategory(answer);
  const supported = [...new Set(decisive.map((d) => d.category))];
  return { stated, decisive, supported, contradicts: supported.length > 0 && !supported.includes(stated) };
}

/** The message that puts a contradiction back to the model, once. */
export function recheckPrompt({ stated, decisive, supported }) {
  return (
    `CONSISTENCY CHECK. Your **Category:** is \`${stated ?? '(missing)'}\`, but the tool results you already ` +
    `have contain decisive evidence for \`${supported.join('` or `')}\`:\n` +
    decisive.map((d) => `- ${d.category}: ${d.evidence}`).join('\n') +
    '\nRe-check that evidence against Rule 7. Then answer again in the same five-heading format. If you still ' +
    'believe your category is right, keep it and explain explicitly why this evidence does not apply. Do not ' +
    'call any tools.'
  );
}

/** Banner placed at the top of an answer whose category still contradicts decisive evidence. */
export function lowConfidenceBanner({ stated, decisive, supported }) {
  return (
    `> **Low confidence:** the stated category (\`${stated ?? 'missing'}\`) contradicts decisive tool evidence for ` +
    `\`${supported.join('` / `')}\` (${decisive.map((d) => d.evidence).join('; ')}). Kira was asked to re-check ` +
    'once and kept its answer; verify before acting.'
  );
}
