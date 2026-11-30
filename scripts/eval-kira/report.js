/**
 * CSV and markdown output for the Kira evaluation - shared by a live run
 * (index.js) and by --rescore (rescore.js), so both write the same format.
 */
import { EXPECTATIONS } from './score.js';

export const COLUMNS = [
  'timestamp', 'scenario', 'expected_origin', 'expected_category', 'run', 'correct', 'score',
  'origin_ok', 'category_ok', 'category_found', 'category_fallback', 'evidence_ok', 'blast_ok', 'wrong_services',
  'time_to_diagnosis_s', 'time_to_visible_s', 'time_to_detect_s', 'incident_id', 'tool_calls', 'guard', 'partial', 'all_three_signals',
  'error', 'reasons', 'warnings', 'trace_file', 'answer_excerpt',
];

export const csvCell = (v) => {
  const s = Array.isArray(v) ? v.join(' ') : v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (row) => COLUMNS.map((c) => csvCell(row[c])).join(',');

/** RFC-4180-ish parser (quoted cells, doubled quotes, embedded newlines). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head = [], ...rest] = rows;
  return rest.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const truthy = (v) => v === true || v === 'true';
const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));

/** Per-scenario aggregates. */
export function aggregate(rows, scenarios) {
  return scenarios.map((s) => {
    // Automatic-detection rows (run "auto") are reported separately (detectionTable).
    const rs = rows.filter((r) => r.scenario === s && String(r.run) !== 'auto');
    const correct = rs.filter((r) => truthy(r.correct)).length;
    const timed = rs.map((r) => num(r.time_to_diagnosis_s)).filter(Number.isFinite);
    const scores = rs.map((r) => num(r.score)).filter(Number.isFinite);
    return {
      scenario: s,
      runs: rs.length,
      correct,
      accuracy: rs.length ? Math.round((100 * correct) / rs.length) : null,
      meanScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
      meanTime: timed.length ? timed.reduce((a, b) => a + b, 0) / timed.length : null,
      visible: num(rs[0]?.time_to_visible_s),
      reasons: [...new Set(rs.flatMap((r) => (r.reasons ? String(r.reasons).split('; ') : [])).filter(Boolean))],
      notVisible: rs[0]?.error === 'not_visible',
    };
  });
}

/** The per-scenario markdown table (same columns for live and re-scored runs). */
export function summaryTable(rows, scenarios) {
  const lines = [
    '| Scenario | Expected | Runs | Correct | Accuracy | Mean score /4 | Mean time to diagnosis | Time to visible | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  let allRuns = 0;
  let allCorrect = 0;
  for (const a of aggregate(rows, scenarios)) {
    const exp = EXPECTATIONS[a.scenario];
    allRuns += a.runs;
    allCorrect += a.correct;
    const notes = a.notVisible ? 'fault never became visible - runs skipped'
      : a.reasons.length ? a.reasons.slice(0, 3).join('; ') : a.runs ? 'all checks passed' : 'not run';
    lines.push(
      `| ${a.scenario} | ${exp.origin ?? '—'} / ${exp.category} | ${a.runs} | ${a.correct} | ` +
      `${a.accuracy === null ? '—' : a.accuracy + '%'} | ${a.meanScore === null ? '—' : a.meanScore.toFixed(2)} | ` +
      `${a.meanTime === null ? '—' : a.meanTime.toFixed(0) + ' s'} | ${Number.isFinite(a.visible) ? Math.round(a.visible) + ' s' : '—'} | ` +
      `${notes.replace(/\|/g, '/')} |`,
    );
  }
  lines.push(`| **Overall** | | **${allRuns}** | **${allCorrect}** | **${allRuns ? Math.round((100 * allCorrect) / allRuns) + '%' : '—'}** | | | | |`);
  return lines;
}

/**
 * Side-by-side per-scenario comparison of an earlier run (`base`) and this one.
 * Scenarios missing from either side show "—"; Δ is in percentage points.
 */
export function comparisonTable(baseRows, rows, scenarios, { baseLabel = 'v1', label = 'v2' } = {}) {
  const all = [...new Set([...scenarios, ...baseRows.map((r) => r.scenario)])].filter((s) => scenarios.includes(s));
  const b = Object.fromEntries(aggregate(baseRows, all).map((a) => [a.scenario, a]));
  const n = Object.fromEntries(aggregate(rows, all).map((a) => [a.scenario, a]));
  const acc = (a) => (a && a.runs ? `${a.correct}/${a.runs} (${a.accuracy}%)` : '—');
  const t = (a) => (a && a.meanTime !== null ? `${a.meanTime.toFixed(0)} s` : '—');
  const delta = (x, y) => (x?.runs && y?.runs ? `${y.accuracy - x.accuracy >= 0 ? '+' : ''}${y.accuracy - x.accuracy} pp` : '—');
  const lines = [
    `| Scenario | ${baseLabel} correct | ${label} correct | Δ accuracy | ${baseLabel} mean time | ${label} mean time |`,
    '|---|---|---|---|---|---|',
  ];
  for (const s of all) lines.push(`| ${s} | ${acc(b[s])} | ${acc(n[s])} | ${delta(b[s], n[s])} | ${t(b[s])} | ${t(n[s])} |`);
  const tot = (agg) => {
    const runs = Object.values(agg).reduce((k, a) => k + a.runs, 0);
    const correct = Object.values(agg).reduce((k, a) => k + a.correct, 0);
    return { runs, correct, accuracy: runs ? Math.round((100 * correct) / runs) : 0 };
  };
  const tb = tot(b);
  const tn = tot(n);
  lines.push(`| **Overall** | **${acc(tb)}** | **${acc(tn)}** | **${delta(tb, tn)}** | | |`);
  return lines;
}

/** --detect: per scenario, time to detect and whether the automatic diagnosis was correct. */
export function detectionTable(rows, scenarios) {
  const auto = rows.filter((r) => String(r.run) === 'auto');
  if (!auto.length) return [];
  const lines = [
    '| Scenario | Detected? | Incident | Time to detect (from arming commit) | Automatic diagnosis | Time to diagnose | Notes |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const s of scenarios) {
    const r = auto.find((x) => x.scenario === s);
    if (!r) continue;
    const detected = s === 'HEALTHY' ? (r.incident_id ? 'FALSE ALARM' : 'no (correct)') : r.error === 'not_detected' ? 'NO' : 'yes';
    const n = (v) => (v === '' || v === null || v === undefined ? '—' : `${v} s`);
    lines.push(`| ${s} | ${detected} | ${r.incident_id || '—'} | ${s === 'HEALTHY' ? '—' : n(r.time_to_detect_s)} | ${s === 'HEALTHY' ? '—' : String(r.correct) === 'true' ? `correct (${r.score}/4)` : `wrong (${r.score ?? 0}/4)`} | ${s === 'HEALTHY' ? '—' : n(r.time_to_diagnosis_s)} | ${String(r.reasons || r.error || '').replace(/|/g, '/').slice(0, 160)} |`);
  }
  return ['## Automatic detection (--detect)', '', ...lines, ''];
}

/** Full markdown summary for a live run. */
export function buildSummary(rows, { scenarios, runs, window, model, commit, date, csvName, label = '', compare = null }) {
  return [
    `# Kira evaluation${label ? ` ${label}` : ''} — ${date}`,
    '',
    `- Model: \`${model || 'unknown'}\` · commit \`${commit}\` · ${runs} run(s) per scenario · question window: last ${window}`,
    '- Scoring: a run is **correct** only if all four checks pass (origin, category, evidence, blast radius) — see [README](README.md).',
    `- Raw results: \`${csvName}\``,
    '',
    ...(compare
      ? [
        `## ${compare.label} vs ${label || 'this run'}`,
        '',
        `${compare.label}: \`${compare.name}\` (same scorer). Same scenarios, same question, same 4 checks.`,
        '',
        ...comparisonTable(compare.rows, rows, scenarios, { baseLabel: compare.label, label: label || 'this run' }),
        '',
        `## ${label || 'This run'} in detail`,
        '',
      ]
      : []),
    ...summaryTable(rows, scenarios),
    '',
    ...detectionTable(rows, scenarios),
    `Started ${date}, finished ${new Date().toISOString()}. Failures are results: every run is in the CSV, including the answer excerpt and the reasons a check failed.`,
    '',
  ].join('\n');
}
