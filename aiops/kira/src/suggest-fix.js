/**
 * "Suggested fix" for a CODE-BUG incident: Kira drafts a small change for a
 * HUMAN to review. It is never applied, committed, pushed or opened as a PR by
 * Kira - the only git command run is `git apply --check` against a temp file,
 * to tell the reviewer whether the draft would apply.
 *
 * On demand only (a button on the incident card), AFTER the diagnosis, and
 * separate from it: the automatic investigation - and therefore the evaluation
 * - is unchanged by this feature.
 *
 * How (and why this way): the stack trace in Loki gives file:line. Kira shows
 * the model the ENCLOSING FUNCTION and asks for a corrected version of just
 * that function. Kira then builds the unified diff itself. A 7B model writing
 * diffs directly gets the line numbers and context wrong (measured: it did);
 * asking for replacement code and diffing deterministically does not.
 */
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** Is this incident's diagnosis a code bug? (answer category, or the alert's label) */
export function isCodeBug(incident) {
  if (/\*\*Category:\*\*\s*code-bug/i.test(incident?.answer ?? '')) return true;
  return (incident?.categories ?? []).includes('code-bug');
}

/**
 * Stack frames that point at OUR code, mapped from the container layout
 * (/app/svc/... and /app/_shared/...) to repo paths. node_modules is skipped.
 */
export function framesFromStack(stack, service) {
  const out = [];
  const s = String(stack ?? '');
  for (const m of s.matchAll(/(?:file:\/\/)?\/app\/(svc|_shared)\/([\w./-]+\.js):(\d+):\d+/g)) {
    if (m[2].includes('node_modules')) continue;
    const repoPath = m[1] === 'svc' ? `services/${service}/${m[2]}` : `services/_shared/${m[2]}`;
    // The function name, from THIS frame's line only ("at fn (file..."; anonymous frames have none).
    const lineText = s.slice(s.lastIndexOf('\n', m.index) + 1, m.index);
    const fn = /at ([\w.$<>]+) \($/.exec(lineText)?.[1] ?? null;
    if (!out.some((f) => f.file === repoPath && f.line === Number(m[3]))) out.push({ file: repoPath, line: Number(m[3]), fn });
  }
  return out;
}

/** Numbered source lines around `line` (1-based), for context in the prompt. */
export function excerpt(source, line, radius = 18) {
  const lines = String(source).split('\n');
  const start = Math.max(1, line - radius);
  const end = Math.min(lines.length, line + radius);
  const text = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(4)}| ${l}`).join('\n');
  return { start, end, text };
}

/**
 * The region the model may rewrite: the top-level function containing `line`
 * (from its declaration to the closing `}` / `}));` at column 0), else +-5 lines.
 * Returns 1-based inclusive {start, end}.
 */
export function enclosingRegion(source, line, maxUp = 60, maxLen = 80, fn = null) {
  const lines = String(source).split('\n');
  // Prefer the function NAME from the stack frame: the running image can lag
  // the repo (line numbers shift with any edit above), a function name does not.
  if (fn) {
    const at = lines.findIndex((l) => new RegExp(`^(export\\s+)?(async\\s+)?function\\s+${fn.replace(/[^\w$]/g, '')}\\s*\\(`).test(l));
    if (at >= 0) line = at + 1;
  }
  const decl = /^(export\s+)?(async\s+)?function\s+\w+|^(export\s+)?(const|let)\s+\w+\s*=\s*(async\s*)?(\(|function)|^app\.\w+\(/;
  let start = null;
  for (let i = line; i >= Math.max(1, line - maxUp); i--) {
    if (decl.test(lines[i - 1])) {
      start = i;
      break;
    }
  }
  if (start !== null) {
    for (let j = Math.max(start, line); j <= Math.min(lines.length, start + maxLen); j++) {
      if (/^\}[)\];,]*\s*$/.test(lines[j - 1])) return { start, end: j };
    }
  }
  return { start: Math.max(1, line - 5), end: Math.min(lines.length, line + 5) };
}

/** The first fenced code block in a model reply (```js / ```javascript / ```). */
export function extractCode(text) {
  const m = /```(?:js|javascript|mjs)?[ \t]*\n([\s\S]*?)```/.exec(String(text ?? ''));
  return m ? m[1].replace(/\s+$/, '') : null;
}

/**
 * Unified diff for ONE replaced region (1-based inclusive start..end), with
 * `context` lines either side. Deterministic - the model never writes headers
 * or line numbers.
 */
export function unifiedDiff(file, source, start, end, replacement, context = 3) {
  const lines = String(source).split('\n');
  const repl = String(replacement).split('\n');
  const old = lines.slice(start - 1, end);
  if (old.join('\n') === repl.join('\n')) return null;
  const cFrom = Math.max(1, start - context);
  const cTo = Math.min(lines.length, end + context);
  const before = lines.slice(cFrom - 1, start - 1);
  const after = lines.slice(end, cTo);
  const oldLen = before.length + old.length + after.length;
  const newLen = before.length + repl.length + after.length;
  return [
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${cFrom},${oldLen} +${cFrom},${newLen} @@`,
    ...before.map((l) => ` ${l}`),
    ...old.map((l) => `-${l}`),
    ...repl.map((l) => `+${l}`),
    ...after.map((l) => ` ${l}`),
    '',
  ].join('\n');
}

/** The prompt: the error, the frame, the function to fix, the diagnosis. */
export function buildPrompt({ incident, frame, region, regionText, ex, error }) {
  return [
    'A production incident was diagnosed as a CODE BUG. Fix it with the smallest safe change.',
    '',
    `Error: ${error}`,
    `Thrown at ${frame.file}:${frame.line}${frame.fn ? ` in ${frame.fn}()` : ''}.`,
    '',
    `Surrounding code for context (${frame.file}, lines ${ex.start}-${ex.end}; "NN|" is the line number, not code):`,
    ex.text,
    '',
    `Rewrite ONLY lines ${region.start}-${region.end}, shown here exactly (no line numbers):`,
    '```js',
    regionText,
    '```',
    '',
    'Reply with the corrected version of exactly those lines in ONE ```js block (same function name and',
    'signature, same style, no new imports, keep comments), then one sentence saying what you changed.',
    '',
    'Diagnosis:',
    String(incident.answer ?? '').slice(0, 2000),
  ].join('\n');
}

/**
 * @param deps.fetchLogs  (args) => fetch_logs result
 * @param deps.client     model client ({chat})
 * @param deps.git        (args) => exec result (only `apply --check` is used)
 * @param deps.repoRoot   repo root for reading source
 * @returns {status:'ok'|'refused'|'no_stack'|'no_diff', ...}
 */
export async function suggestFix(incident, { fetchLogs, client, git, repoRoot, readSource = (p) => readFile(join(repoRoot, p), 'utf8') }) {
  if (!incident) return { status: 'refused', reason: 'no such incident' };
  if (!incident.answer) return { status: 'refused', reason: 'Kira has not diagnosed this incident yet' };
  if (!isCodeBug(incident)) return { status: 'refused', reason: 'only offered for code-bug incidents (this one is not)' };
  const service = incident.services?.[0];
  if (!service) return { status: 'refused', reason: 'the incident names no service' };

  const logs = await fetchLogs({ service, time_range: '30m', level: 'error' });
  const withStack = (logs?.messages ?? []).find((g) => g.has_stack_trace && g.example?.stack);
  if (!withStack) return { status: 'no_stack', reason: `no stack trace in ${service}'s error logs (last 30 min)` };
  const frames = framesFromStack(withStack.example.stack, service);
  const frame = frames.find((f) => f.file.startsWith(`services/${service}/`)) ?? frames[0];
  if (!frame) return { status: 'no_stack', reason: 'the stack trace has no frame in this repository' };

  const source = await readSource(frame.file);
  const region = enclosingRegion(source, frame.line, 60, 80, frame.fn);
  // Context centred on the region actually being fixed (see enclosingRegion).
  const ex = excerpt(source, region.start + Math.floor((region.end - region.start) / 2));
  const regionText = source.split('\n').slice(region.start - 1, region.end).join('\n');
  const prompt = buildPrompt({ incident, frame, region, regionText, ex, error: withStack.message });
  const res = await client.chat({
    system: 'You fix bugs with minimal, correct code changes. You return code only in the requested block. You never claim to have applied anything.',
    messages: [{ role: 'user', content: prompt }],
    tools: [],
  });
  const base = {
    service, file: frame.file, line: frame.line, function: frame.fn, error: withStack.message,
    region: `${region.start}-${region.end}`, model: client.model ?? null,
  };
  const code = extractCode(res.text);
  const diff = code === null ? null : unifiedDiff(frame.file, source, region.start, region.end, code);
  if (!diff) {
    return { ...base, status: 'no_diff', reason: code === null ? 'the model returned no code block' : 'the model returned the code unchanged', raw: String(res.text ?? '').slice(0, 2000) };
  }
  const explanation = String(res.text).split('```').at(-1).trim().slice(0, 400) || null;

  // Does it apply to the current file? `git apply --check` reads only, writes nothing.
  const dir = await mkdtemp(join(tmpdir(), 'kira-fix-'));
  let applies = false;
  let applyError = null;
  try {
    const patch = join(dir, 'suggested.diff');
    await writeFile(patch, diff, 'utf8');
    await git(['apply', '--check', patch]);
    applies = true;
  } catch (err) {
    applyError = String(err.stderr || err.message).trim().slice(0, 300);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return {
    ...base, status: 'ok', diff, applies, apply_error: applyError, explanation, applied: false,
    note: 'Draft for human review. Kira has not changed, committed or pushed anything.',
  };
}
