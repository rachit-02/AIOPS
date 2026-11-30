import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
process.env.KIRA_TRACE_QUIET = '1';
const { isCodeBug, framesFromStack, excerpt, enclosingRegion, extractCode, unifiedDiff, suggestFix } = await import('../src/suggest-fix.js');

const STACK = "TypeError: Cannot read properties of undefined (reading 'line1')\n    at buildShipTo (file:///app/svc/src/index.js:54:21)\n    at file:///app/svc/src/index.js:66:14\n    at file:///app/_shared/index.js:35:19\n    at Layer.handle [as handle_request] (/app/_shared/node_modules/express/lib/router/layer.js:95:5)";

// A file shaped like services/order/src/index.js around the seeded bug.
const SOURCE = [
  ...Array.from({ length: 50 }, (_, i) => `// line ${i + 1}`),
  '// BUGGY behaviour (only used when the flag is on): assumes the address exists.', // 51
  'function buildShipTo(a) {', // 52
  '  // comment', // 53
  "  return { line1: a.line1.trim(), city: a.city.trim() }; // <-- throws if `a` is undefined", // 54
  '}', // 55
  '', // 56
  'const idempotency = createIdempotency();', // 57
  ...Array.from({ length: 20 }, (_, i) => `// tail ${i + 58}`),
].join('\n');

test('code-bug detection from the answer or the alert label', () => {
  assert.equal(isCodeBug({ answer: '### Root cause\n**Category:** code-bug\n' }), true);
  assert.equal(isCodeBug({ answer: '**Category:** bad-config', categories: [] }), false);
  assert.equal(isCodeBug({ answer: 'x', categories: ['code-bug'] }), true);
});

test('stack frames map container paths to repo paths, skip node_modules, keep the function', () => {
  assert.deepEqual(framesFromStack(STACK, 'order'), [
    { file: 'services/order/src/index.js', line: 54, fn: 'buildShipTo' },
    { file: 'services/order/src/index.js', line: 66, fn: null },
    { file: 'services/_shared/index.js', line: 35, fn: null },
  ]);
});

test('excerpt numbers lines; the editable region is the enclosing function', () => {
  const ex = excerpt(SOURCE, 54, 2);
  assert.equal(ex.start, 52);
  assert.match(ex.text, /^ {2}52\| function buildShipTo/);
  assert.deepEqual(enclosingRegion(SOURCE, 54), { start: 52, end: 55 });
  // A stale line number (image older than the repo) is corrected by the function name.
  assert.deepEqual(enclosingRegion(SOURCE, 20, 60, 80, 'buildShipTo'), { start: 52, end: 55 });
  // No declaration nearby -> a small window.
  assert.deepEqual(enclosingRegion(Array.from({ length: 30 }, () => 'x;').join('\n'), 15), { start: 10, end: 20 });
});

test('code extraction: the first js block; prose only -> null', () => {
  assert.equal(extractCode('Here:\n```js\nfunction f() {}\n```\nDone.'), 'function f() {}');
  assert.equal(extractCode('```javascript\na\n```'), 'a');
  assert.equal(extractCode('I would validate the address first.'), null);
});

test('the diff Kira builds applies with real git (line numbers are never the model\'s)', () => {
  const fixed = 'function buildShipTo(a) {\n  // comment\n  if (!a) return null;\n  return { line1: a.line1.trim(), city: a.city.trim() }; // <-- throws if `a` is undefined\n}';
  const diff = unifiedDiff('src/index.js', SOURCE, 52, 55, fixed);
  assert.match(diff, /^--- a\/src\/index\.js\n\+\+\+ b\/src\/index\.js\n@@ -49,10 \+49,11 @@/);
  const dir = mkdtempSync(join(tmpdir(), 'kira-diff-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir });
  execFileSync('git', ['-c', 'core.safecrlf=false', 'add', '.'], { cwd: dir });
  writeFileSync(join(dir, 'src.diff'), diff);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  // A real file at src/index.js, then `git apply --check`.
  execFileSync('node', ['-e', `require('fs').mkdirSync('src');require('fs').writeFileSync('src/index.js', ${JSON.stringify(SOURCE)})`], { cwd: dir });
  execFileSync('git', ['apply', '--check', 'src.diff'], { cwd: dir }); // throws if it would not apply
  assert.equal(unifiedDiff('src/index.js', SOURCE, 52, 55, SOURCE.split('\n').slice(51, 55).join('\n')), null, 'unchanged code is not a diff');
});

const incident = { id: 'INC-1', answer: '**Category:** code-bug — order throws in buildShipTo', services: ['order'], categories: ['code-bug'] };
const logs = { messages: [{ has_stack_trace: true, message: "Cannot read properties of undefined (reading 'line1')", example: { stack: STACK } }] };

test('refuses anything that is not a diagnosed code bug - and never calls the model then', async () => {
  const client = { chat: async () => assert.fail('model must not be called') };
  for (const [inc, re] of [[null, /no such/], [{ ...incident, answer: null }, /not diagnosed/], [{ ...incident, answer: '**Category:** bad-config', categories: [] }, /only offered for code-bug/]]) {
    const r = await suggestFix(inc, { fetchLogs: async () => logs, client, git: async () => {}, repoRoot: '.', readSource: async () => SOURCE });
    assert.equal(r.status, 'refused');
    assert.match(r.reason, re);
  }
});

test('grounded prompt (frame + the function only), diff built by Kira, apply checked with --check ONLY', async () => {
  let prompt = '';
  const gitCalls = [];
  const fixed = 'function buildShipTo(a) {\n  // comment\n  if (!a) return null;\n  return { line1: a.line1.trim(), city: a.city.trim() }; // <-- throws if `a` is undefined\n}';
  const client = { model: 'test', chat: async ({ messages }) => { prompt = messages[0].content; return { text: '```js\n' + fixed + '\n```\nGuard the missing address.' }; } };
  const r = await suggestFix(incident, { fetchLogs: async () => logs, client, git: async (args) => gitCalls.push(args), repoRoot: '.', readSource: async () => SOURCE });
  assert.equal(r.status, 'ok');
  assert.equal(r.region, '52-55');
  assert.match(r.diff, /\n\+ {2}if \(!a\) return null;\n/);
  assert.equal(r.applies, true);
  assert.equal(r.applied, false);
  assert.match(r.note, /human review/);
  assert.match(r.explanation, /Guard the missing address/);
  assert.match(prompt, /services\/order\/src\/index\.js:54 in buildShipTo\(\)/);
  assert.match(prompt, /Rewrite ONLY lines 52-55/);
  assert.equal(gitCalls.length, 1);
  assert.deepEqual(gitCalls[0].slice(0, 2), ['apply', '--check']);
});

test('no stack trace -> says so; prose without code, or unchanged code -> no_diff', async () => {
  const a = await suggestFix(incident, { fetchLogs: async () => ({ messages: [] }), client: { chat: async () => ({ text: '' }) }, git: async () => {}, repoRoot: '.', readSource: async () => SOURCE });
  assert.equal(a.status, 'no_stack');
  const b = await suggestFix(incident, { fetchLogs: async () => logs, client: { chat: async () => ({ text: 'Validate the address.' }) }, git: async () => {}, repoRoot: '.', readSource: async () => SOURCE });
  assert.equal(b.status, 'no_diff');
  const same = SOURCE.split('\n').slice(51, 55).join('\n');
  const c = await suggestFix(incident, { fetchLogs: async () => logs, client: { chat: async () => ({ text: '```js\n' + same + '\n```' }) }, git: async () => {}, repoRoot: '.', readSource: async () => SOURCE });
  assert.equal(c.status, 'no_diff');
  assert.match(c.reason, /unchanged/);
});
