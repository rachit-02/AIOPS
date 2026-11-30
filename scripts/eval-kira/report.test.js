import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparisonTable, parseCsv, csvLine, COLUMNS } from './report.js';

const row = (scenario, correct, t) => ({ scenario, correct: String(correct), time_to_diagnosis_s: String(t), score: correct ? '4' : '2' });

test('comparisonTable: per-scenario v1 vs v2, accuracy delta in percentage points, overall row', () => {
  const v1 = [row('F1', true, 70), row('F1', false, 80), row('F2', false, 60), row('F2', false, 62)];
  const v2 = [row('F1', true, 60), row('F1', true, 70), row('F2', true, 90), row('F2', false, 70)];
  const lines = comparisonTable(v1, v2, ['F1', 'F2']);
  assert.match(lines[0], /\| Scenario \| v1 correct \| v2 correct \| Δ accuracy \| v1 mean time \| v2 mean time \|/);
  assert.equal(lines[2], '| F1 | 1/2 (50%) | 2/2 (100%) | +50 pp | 75 s | 65 s |');
  assert.equal(lines[3], '| F2 | 0/2 (0%) | 1/2 (50%) | +50 pp | 61 s | 80 s |');
  assert.equal(lines[4], '| **Overall** | **1/4 (25%)** | **3/4 (75%)** | **+50 pp** | | |');
});

test('comparisonTable: a scenario missing on one side shows a dash, not a fake number', () => {
  const lines = comparisonTable([row('F1', true, 70)], [row('F1', true, 70), row('F3', false, 50)], ['F1', 'F3']);
  assert.equal(lines[3], '| F3 | — | 0/1 (0%) | — | — | 50 s |');
});

test('CSV round-trips quotes, commas and newlines', () => {
  const r = { scenario: 'F1', answer_excerpt: 'a "quoted", multi\nline', reasons: 'x; y' };
  const text = `${COLUMNS.join(',')}\n${csvLine(r)}\n`;
  const [back] = parseCsv(text);
  assert.equal(back.answer_excerpt, r.answer_excerpt);
  assert.equal(back.reasons, 'x; y');
});
