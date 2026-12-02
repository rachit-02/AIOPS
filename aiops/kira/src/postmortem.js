/**
 * Automatic postmortems. When an incident resolves (Disarm, rollback, or the
 * alert simply clears) a postmortem is written from RECORDED data only:
 *   - the incident record (alerts, detected / investigating / diagnosed /
 *     cleared / resolved timestamps) from incidents.js;
 *   - the change history (infra/k8s commits + ArgoCD deploy times) from changes.js;
 *   - Kira's answer (root cause, evidence, blast radius, prevention), quoted;
 *   - the error-budget tracker (slo.js) for the requests the outage cost.
 * The model writes ONLY the 2-3 sentence summary at the top, under a short
 * timeout; without it (busy, slow, down) a deterministic summary is used.
 *
 * Stored as markdown in docs/postmortems/ and committed to main by the Kira
 * server (dashboard identity, like a fault arm). Not part of Kira's diagnosis.
 */

/** Kira's "### Section" blocks, by lower-case title. */
export function answerSections(answer) {
  const out = {};
  const text = String(answer ?? '');
  const re = /^#{2,4}\s*(.+?)\s*$/gm;
  const heads = [...text.matchAll(re)];
  heads.forEach((h, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : text.length;
    out[h[1].toLowerCase()] = text.slice(h.index + h[0].length, end).trim();
  });
  const cat = /\*\*Category:\*\*\s*([a-z-]+)/i.exec(text)?.[1] ?? null;
  return { root: out['root cause'] ?? null, evidence: out.evidence ?? null, blast: out['blast radius'] ?? null, fix: out['recommended fix'] ?? null, prevention: out.prevention ?? null, category: cat };
}

const ms = (iso) => (iso ? Date.parse(iso) : NaN);
export const dur = (s) => {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—';
  const v = Math.round(s);
  return v >= 60 ? `${Math.floor(v / 60)} min ${String(v % 60).padStart(2, '0')} s` : `${v} s`;
};
const secsBetween = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? (b - a) / 1000 : null);

/** The fix: the first disarm / revert commit deployed after the incident started. */
export function findFix(changes, startMs) {
  return [...(changes ?? [])]
    .filter((c) => /chore\(fault\): disarm|^revert/i.test(c.subject) && ms(c.deployed_at ?? c.committed_at) >= startMs - 5000)
    .sort((a, b) => ms(a.deployed_at ?? a.committed_at) - ms(b.deployed_at ?? b.committed_at))[0] ?? null;
}

/** SEV from what customers lost (budget share) and the alert severity. */
export function severityOf(incident, budget) {
  const critical = (incident.alerts ?? []).some((a) => a.severity === 'critical');
  const share = Math.max(0, ...Object.values(budget ?? {}).map((b) => b?.share_of_budget ?? 0));
  if (share >= 0.5 || (critical && share >= 0.1)) return { level: 'SEV-2', why: `customer-facing errors used ${Math.round(share * 100)}% of an error budget` };
  if (critical || share >= 0.02) return { level: 'SEV-3', why: critical ? 'critical alert, limited customer impact' : `customer-facing errors used ${Math.round(share * 100)}% of an error budget` };
  return { level: 'SEV-4', why: 'no meaningful customer impact' };
}

/** Facts in one object - shared by the markdown, the LLM prompt and the fallback summary. */
export function postmortemFacts({ incident, changes = [], budget = {} }) {
  const cause = incident.change_correlation?.likely ?? null;
  const firstSymptom = ms(incident.first_alert_active_at) || ms(incident.detected_at);
  const fix = findFix(changes, firstSymptom);
  const recovered = ms(incident.cleared_at) || ms(incident.resolved_at);
  const sections = answerSections(incident.answer);
  // Origin first, the rest are collateral. In order of trust: the service Kira's
  // root cause names, the service the triggering change deployed, the
  // correlation's match, the first alerting service.
  const known = new Set(incident.services ?? []);
  const named = [...String(sections.root ?? '').matchAll(/`([a-z][a-z-]*)`/g)].map((m) => m[1]).find((n) => known.has(n));
  const deployed = (incident.change_correlation?.likely?.deployments ?? []).find((d) => known.has(d));
  const origin = named ?? deployed ?? incident.change_correlation?.matched_service ?? (incident.services ?? [])[0] ?? null;
  const services = [...new Set([origin, ...(incident.services ?? [])].filter(Boolean))];
  const byAlert = {};
  for (const a of incident.alerts ?? []) (byAlert[a.alertname] ??= new Set()).add(a.service ?? '?');
  return {
    id: incident.id,
    origin,
    services,
    category: sections.category ?? incident.categories?.[0] ?? 'unknown',
    alerts: Object.entries(byAlert).map(([n, svcs]) => `${n} (${[...svcs].join(', ')})`),
    cause,
    fix,
    sections,
    budget,
    severity: severityOf(incident, budget),
    times: {
      deployed: cause?.deployed_at ?? cause?.committed_at ?? null,
      first_symptom: Number.isFinite(firstSymptom) ? new Date(firstSymptom).toISOString() : null,
      detected: incident.detected_at ?? null,
      diagnosed: incident.answer ? incident.diagnosed_at : null,
      fixed: fix ? fix.deployed_at ?? fix.committed_at : null,
      recovered: Number.isFinite(recovered) ? new Date(recovered).toISOString() : null,
      resolved: incident.resolved_at ?? null,
    },
    ttd_s: secsBetween(firstSymptom, ms(incident.detected_at)),
    ttdiag_s: incident.answer ? secsBetween(ms(incident.detected_at), ms(incident.diagnosed_at)) : null,
    ttr_s: secsBetween(firstSymptom, recovered),
    fix_to_recovery_s: fix ? secsBetween(ms(fix.deployed_at ?? fix.committed_at), recovered) : null,
  };
}

/** Deterministic 2-3 sentence summary (used when the model is unavailable). */
export function fallbackSummary(f) {
  const svc = f.services.join(', ') || 'an unknown service';
  const lost = Object.entries(f.budget).filter(([, b]) => b?.errors > 0).map(([s, b]) => `${b.errors} failed ${s} requests`).join(', ');
  return [
    `${f.cause ? `A change (${f.cause.short}: "${f.cause.subject}") ` : 'An issue '}caused a ${f.category} incident on ${svc}${lost ? `, costing ${lost}` : ''}.`,
    `It was detected automatically ${f.ttd_s !== null ? `${dur(f.ttd_s)} after the first symptom` : ''} and Kira ${f.ttdiag_s !== null ? `diagnosed it in ${dur(f.ttdiag_s)}` : 'did not produce a diagnosis'}.`,
    f.fix ? `${f.fix.subject} (${f.fix.short}) restored service; full recovery ${dur(f.ttr_s)} after the first symptom.` : `Service recovered ${dur(f.ttr_s)} after the first symptom.`,
  ].join(' ').replace(/\s+/g, ' ').trim();
}

export function narrativePrompt(f) {
  return [
    'Write a 2-3 sentence plain-English summary for an incident postmortem. Facts only, no speculation,',
    'no markdown, no headings. Mention: what broke, the customer impact, how it was found and fixed.',
    '',
    JSON.stringify({
      services: f.services, category: f.category, alerts: f.alerts, triggering_change: f.cause?.subject ?? null,
      fix: f.fix?.subject ?? null, time_to_detect: dur(f.ttd_s), time_to_diagnose: dur(f.ttdiag_s), time_to_recover: dur(f.ttr_s),
      failed_requests: Object.fromEntries(Object.entries(f.budget).map(([k, v]) => [k, v?.errors ?? 0])),
      root_cause: (f.sections.root ?? '').slice(0, 600),
    }),
  ].join('\n');
}

const fmtTime = (iso, t0) => {
  if (!iso) return '—';
  const d = new Date(iso);
  const off = Number.isFinite(t0) ? (d - t0) / 1000 : null;
  return `${d.toISOString().replace('T', ' ').slice(0, 19)} UTC${off !== null ? ` (${off >= 0 ? '+' : '−'}${dur(Math.abs(off))})` : ''}`;
};
const quote = (s) => (s ? s.split('\n').map((l) => `> ${l}`).join('\n') : '> _(not available)_');
const commitLink = (c, repoUrl) => (c ? `[\`${c.short}\`](${repoUrl ? `${repoUrl}/commit/${c.sha}` : '#'}) ${c.subject}` : '—');

/** The postmortem markdown. Pure: same facts in, same document out. */
export function buildMarkdown(f, { summary, summarySource, repoUrl = null, objective = 0.995, windowDays = 7, generatedAt = new Date().toISOString() }) {
  const t0 = Date.parse(f.times.first_symptom);
  const rows = [
    ['Change deployed (likely trigger)', f.times.deployed, f.cause ? commitLink(f.cause, repoUrl) : 'no infra/k8s change in the correlation window'],
    ['First symptom (alert pending)', f.times.first_symptom, f.alerts.join(', ')],
    ['Detected automatically', f.times.detected, `incident ${f.id} opened from Prometheus alerts`],
    ['Kira diagnosis ready', f.times.diagnosed, f.times.diagnosed ? `category **${f.category}**` : 'no diagnosis recorded'],
    ['Fix deployed', f.times.fixed, f.fix ? commitLink(f.fix, repoUrl) : 'no disarm / rollback commit found'],
    ['Recovered (alerts cleared)', f.times.recovered, ''],
    ['Incident closed', f.times.resolved, 'after the quiet period'],
  ];
  const budgetRows = Object.entries(f.budget).map(([svc, b]) => `| ${svc} | ${b?.errors ?? 0} | ${b?.requests ?? 0} | ${b?.share_of_budget === null || b?.share_of_budget === undefined ? '—' : `${(b.share_of_budget * 100).toFixed(1)}%`}${b?.projected ? ' (projected window)' : ''} |`);
  const wentWell = [
    'Detected automatically from Prometheus alerts — no human was watching a graph.',
    f.times.diagnosed ? `Kira produced a diagnosis ${dur(f.ttdiag_s)} after detection (category: ${f.category}).` : null,
    f.cause ? `The likely triggering change was identified automatically (${f.cause.short}).` : null,
    f.fix && f.fix_to_recovery_s !== null ? `The fix restored service ${dur(f.fix_to_recovery_s)} after it was deployed, via GitOps.` : null,
  ].filter(Boolean);
  const improve = [
    f.ttd_s !== null && f.ttd_s > 120 ? `Detection took ${dur(f.ttd_s)}: the alert's \`for:\` window trades speed for fewer false alarms — consider a faster alert for this failure mode.` : null,
    !f.times.diagnosed ? 'Kira produced no diagnosis — check the trace and the model.' : null,
    f.cause ? `The change ${f.cause.short} reached the cluster without a check that would have caught it before customers did.` : null,
  ].filter(Boolean);
  return [
    `# Postmortem ${f.id} — ${f.origin ?? 'unknown'} ${f.category}${f.services.length > 1 ? ` (also affected: ${f.services.slice(1).join(', ')})` : ''}`,
    '',
    `**Severity:** ${f.severity.level} (${f.severity.why}) · **Status:** resolved · **Generated:** ${generatedAt.slice(0, 19).replace('T', ' ')} UTC by Kira's server (blameless, from recorded data)`,
    '',
    '## Summary',
    '',
    summary,
    '',
    `_Summary ${summarySource === 'model' ? 'written by the local model from the facts below' : 'generated deterministically from the facts below (model not used)'}._`,
    '',
    '## Impact and key times',
    '',
    `| Time to detect | Time to diagnose | Time to recover |`,
    `|---|---|---|`,
    `| ${dur(f.ttd_s)} | ${dur(f.ttdiag_s)} | ${dur(f.ttr_s)} |`,
    '',
    `Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.`,
    '',
    `**Error budget** (SLO ${(objective * 100).toFixed(1)}% non-5xx at the gateway over ${windowDays} days):`,
    '',
    '| Service | Failed requests during the incident | Requests | Share of the window\'s error budget |',
    '|---|---|---|---|',
    ...(budgetRows.length ? budgetRows : ['| — | — | — | — |']),
    '',
    '## Timeline',
    '',
    '| Event | Time (offset from first symptom) | Detail |',
    '|---|---|---|',
    ...rows.map(([e, t, d]) => `| ${e} | ${fmtTime(t, t0)} | ${d} |`),
    '',
    '## Root cause (Kira)',
    '',
    quote(f.sections.root),
    '',
    '## Evidence (Kira)',
    '',
    quote(f.sections.evidence),
    '',
    '## Blast radius',
    '',
    quote(f.sections.blast),
    '',
    '## What went well',
    '',
    ...wentWell.map((x) => `- ${x}`),
    '',
    '## What to improve',
    '',
    ...(improve.length ? improve.map((x) => `- ${x}`) : ['- Nothing beyond the prevention items below.']),
    '',
    '### Prevention (Kira)',
    '',
    quote(f.sections.prevention),
    '',
    '## Linked commits',
    '',
    `- Trigger: ${commitLink(f.cause, repoUrl)}`,
    `- Fix: ${commitLink(f.fix, repoUrl)}`,
    '',
    `_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (${f.id}), Git and ArgoCD._`,
    '',
  ].join('\n');
}

/** "2026-12-02-INC-0009-orders-bad-config.md" */
export function fileNameFor(f) {
  const day = (f.times.detected ?? new Date().toISOString()).slice(0, 10);
  const slug = `${f.origin ?? 'unknown'}-${f.category}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  return `${day}-${f.id}-${slug}.md`;
}

/**
 * Generate + store + commit. `deps`: { changes(), budgetFor(svc, from, to),
 * narrate(prompt) -> text|null (may time out), writeFile(path, text),
 * commit(relPath, message), repoUrl, objective, windowDays }.
 */
export async function generatePostmortem(incident, deps) {
  let changes = [];
  try {
    changes = await deps.changes();
  } catch {
    /* timeline without the fix commit */
  }
  const firstSymptom = ms(incident.first_alert_active_at) || ms(incident.detected_at);
  const recovered = ms(incident.cleared_at) || ms(incident.resolved_at);
  const budget = {};
  for (const svc of deps.sloServices ?? []) {
    const b = deps.budgetFor(svc, firstSymptom, recovered);
    if (b && (b.errors > 0 || (incident.services ?? []).includes(svc))) budget[svc] = b;
  }
  const f = postmortemFacts({ incident, changes, budget });
  let summary = null;
  let summarySource = 'fallback';
  try {
    const text = await deps.narrate(narrativePrompt(f));
    if (text && text.trim().length > 40) {
      summary = text.trim().replace(/\s+/g, ' ').slice(0, 900);
      summarySource = 'model';
    }
  } catch {
    /* fallback below */
  }
  summary ??= fallbackSummary(f);
  const file = fileNameFor(f);
  const markdown = buildMarkdown(f, { summary, summarySource, repoUrl: deps.repoUrl, objective: deps.objective, windowDays: deps.windowDays });
  await deps.writeFile(file, markdown);
  let committed = null;
  try {
    committed = await deps.commit(file, `docs(postmortem): ${f.id} ${f.origin ?? 'unknown'} ${f.category}`);
  } catch (e) {
    committed = { error: String(e.message).slice(0, 200) };
  }
  return { id: f.id, file, severity: f.severity.level, summary_source: summarySource, committed, ttd_s: f.ttd_s, ttdiag_s: f.ttdiag_s, ttr_s: f.ttr_s };
}
