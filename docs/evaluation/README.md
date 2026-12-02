# Kira evaluation — method

This folder holds measured results of Kira's diagnosis accuracy against seeded
faults. Results are produced by `scripts/eval-kira` and are never edited by
hand: a failed run is a result, and stays in the CSV with the reason it failed.

## Scenarios

| Scenario | Fault (infra/k8s/faults) | Origin | Category |
|---|---|---|---|
| HEALTHY | none armed | — | `none` |
| F1 | `order` throws on an order without a shipping address | order | `code-bug` |
| F2 | `product` delays every request by 1200 ms | product | `latency` |
| F3 | `user` exits shortly after start | user | `crash-loop` |
| F4 | `auth` leaks memory to a 128Mi limit | auth | `out-of-memory` |
| F5 | `orders` points at a database host that does not exist | orders | `bad-config` |
| F6 | `gateway` image tag that does not exist | gateway | `bad-deploy` |

Each fault is armed by an infra-only Git commit (ArgoCD applies it; no CI
build), exactly as an operator or the dashboard would do it. Only one fault is
armed at a time.

## Procedure (per scenario)

1. **Arm** the fault (Git commit → ArgoCD). HEALTHY arms nothing.
2. **Wait until the fault is visible** in the telemetry — not just "applied" —
   by polling, with a 6-minute timeout:
   F1 order 5xx > 0 · F2 product p50 ≥ 800 ms · F3 a `user` pod in
   CrashLoopBackOff · F4 an `auth` pod whose last state is OOMKilled ·
   F5 an `orders` pod not Ready plus a `readiness_check_failed` log line ·
   F6 a `gateway` pod in ErrImagePull/ImagePullBackOff.
   A fault that never becomes visible is recorded as `not_visible` and scored 0.
3. **Ask Kira N times** (default 3) through its API, the same path the
   dashboard uses, with the fixed question: *"Users report problems with the
   shop. Investigate the aiops-dev namespace over the last 5 minutes and tell me
   the root cause."* Kira is never told which fault is armed.
4. **Score** each answer automatically (below) and record the wall-clock time
   from question to answer (*time to diagnosis*).
5. **Disarm**, then wait for **full recovery** before the next scenario: no
   fault annotation, every rollout complete, every pod Ready, no restart in the
   last 10 minutes, and no 5xx and no slow service in the last 5 minutes — so
   one fault's symptoms can never leak into the next scenario's window.

The harness generates its own light traffic (the same mix as
`scripts/traffic.sh`) and refuses to start if `traffic.sh` is running, so load
is identical across runs.

## Scoring: four checks

A run is **correct only if all four pass**. The partial score (0–4) is also
recorded.

1. **Origin** — the expected origin service is named in the *Root cause*
   section, and if the *Affected services* line marks an `(origin)`, it is
   that service. Service names are matched exactly: `order` (write) never
   matches `orders` (read). For HEALTHY: Root cause says "No active incident".
2. **Category** — the `**Category:**` line at the top of Root cause equals the
   expected category (`code-bug | latency | crash-loop | out-of-memory |
   bad-config | bad-deploy | none`). Only if the line is missing is a keyword
   fallback used, and that is recorded (`category_fallback=true`).
3. **Evidence** — at least one expected piece of evidence appears in the
   answer (e.g. F1: `line1` / TypeError / 500; F2: p50/p95/p99 or a millisecond
   figure; F3: CrashLoopBackOff; F4: OOMKilled / memory limit; F5: ENOTFOUND /
   database / readiness; F6: ImagePullBackOff / ErrImagePull).
4. **Blast radius** — no service outside the allowed set appears on the
   *Affected services* line. Allowed sets: F1 order, gateway, frontend · F2
   product, order, gateway, frontend · F3 user · F4 auth, gateway, frontend ·
   F5 orders, gateway, frontend · F6 gateway · HEALTHY none.

The exact patterns are in `scripts/eval-kira/score.js`
(`EXPECTATIONS`), with unit tests in `score.test.js`.

## Comparing runs and measuring detection

```bash
# v2 run, with the corrected v1 shown side by side per scenario
node scripts/eval-kira --runs 5 --label v2 --compare docs/evaluation/kira-eval-2026-11-27-2054-rescored.csv

# also measure AUTOMATIC detection (Kira's alert poller): time from the
# arming commit to the incident, and the score of the automatic diagnosis
node scripts/eval-kira --faults F1 --runs 1 --detect
```

`--label` names the output `kira-eval-<label>-<date>.csv/.md`. Detection rows
(`run = auto`) get their own table and never count in the per-run accuracy.
From v2 the recovery wait between scenarios also requires p95 < 2 s and no
error-level log lines in the window (v1 checked 5xx and p50 only), so one
scenario's tail cannot leak into the next.

## Reproducing

```bash
# Kira server running (cd aiops/kira && npm run server), kubectl context
# kind-aiops-local, no fault armed, scripts/traffic.sh stopped.
node scripts/eval-kira                       # HEALTHY + F1..F6, 3 runs each
node scripts/eval-kira --runs 5              # 5 runs each
node scripts/eval-kira --faults F1 --runs 1  # a single fault
```

Expected runtime (CPU-only qwen2.5:7b, ~1–2 min per investigation): about
12–15 min per fault at 3 runs, dominated by the recovery wait; **≈ 1.5–2 h**
for the full set at `--runs 3` and **≈ 2–2.5 h** at `--runs 5`.

Output: `kira-eval-<date>.csv` (one row per run: checks, category found,
wrong services, time to diagnosis, time to visible, guard used, partial,
trace file, answer excerpt) and `kira-eval-<date>.md` (the per-scenario
table). Each run's full tool trace is in `aiops/kira/traces/` (local).

## Re-scoring saved answers

```bash
node scripts/eval-kira --rescore docs/evaluation/kira-eval-<date>.csv
```

Re-scores every run from its saved answer (the trace in `aiops/kira/traces/`,
or the verbatim copy in `scripts/eval-kira/fixtures/<run>.answers.json`)
with the current scorer. No fault is re-run, and the original files are left
untouched; output is `<name>-rescored.csv` / `<name>-rescored.md`, listing
every changed verdict and every remaining failure.

## Scorer fix (2026-11-28)

**What was wrong.** The model does not always follow the five-heading
format: some answers start straight with the `**Category:**` line and have no
`### Root cause` heading, one put only the Category line under Root cause, and
several used bold pseudo-headings (`**Blast radius:**`) instead of `###`. The
scorer only recognised `###` headings, found no Root-cause text, and failed
the **origin** check even when the *Affected services* line marked the correct
`(origin)`. Its reason message ("origin: expected auth, marked auth") hid which
condition had actually failed.

**What changed** (`scripts/eval-kira/score.js`): both heading styles are
recognised (any case); when there is no Root-cause section the text before the
first heading is used; a correct `(origin)` marker passes unless the Root cause
names *only other* services (that contradiction still fails); a wrong marker
still fails; reasons now name the exact failing condition; a non-scoring
warning flags prose that calls a different service "the origin". Nothing else
was relaxed — category, evidence and blast-radius checks are unchanged, and a
test asserts that no answer previously scored correct changes verdict.
Regression tests use the 34 real answers of the 2026-11-27 run
(`scripts/eval-kira/score.real-answers.test.js`).

**Effect on the 2026-11-27 20:54 run** (`kira-eval-2026-11-27-2054`, 35 runs):
7 verdicts changed, all WRONG → CORRECT (F1 run 3, F4 runs 4–5, F5 run 1,
F6 runs 3–5). **Raw accuracy 19/35 (54%) → corrected 26/35 (74%).** Both
results are kept: the original `.md`/`.csv` as produced, and
`kira-eval-2026-11-27-2054-rescored.md`/`.csv`. F6 run 5 passes the four
checks but is flagged: one sentence of its blast radius calls `order` the
origin.

## v1 vs v2 (2026-11-30)

v2 = Kira after the general fixes (latency baseline, category consistency
check, evidence-based blast radius, model retry). Same 7 scenarios, same
question, same scorer, 5 runs each. v1 is the corrected (re-scored) run.
Results: [`kira-eval-v2-2026-11-30-1714.md`](kira-eval-v2-2026-11-30-1714.md)
/ `.csv` vs [`kira-eval-2026-11-27-2054-rescored.md`](kira-eval-2026-11-27-2054-rescored.md) / `.csv`.

| Scenario | v1 correct | v2 correct | v1 → v2 mean time to diagnosis | v1 / v2 time to visible |
|---|---|---|---|---|
| HEALTHY | 5/5 | 5/5 | 73 → 74 s | — (no fault) |
| F1 order code bug | 4/5 | 5/5 | 76 → 80 s | 54 / 49 s |
| F2 product latency | 0/5 | 3/5 | 61 → 105 s | 56 / 56 s |
| F3 user crash loop | 4/5 | 5/5 | 71 → 102 s | 26 / 37 s |
| F4 auth OOM | 3/5 | 5/5 | 57 → 59 s | 87 / 87 s |
| F5 orders bad config | 5/5 | 5/5 | 74 → 73 s | 26 / 16 s |
| F6 gateway bad deploy | 5/5 | 5/5 | 63 → 72 s | 16 / 9 s |
| **Overall** | **26/35 (74%)** | **33/35 (94%)** | **68 → 81 s** (median 68 → 71 s) | |

"Time to visible" is how long after the arming commit the fault showed up in
telemetry: it depends on the fault, not on Kira. "Time to diagnosis" is from
the question to Kira's final answer.

**95% Wilson score intervals:** v1 26/35 = 74% [58%, 86%]; v2 33/35 = 94%
[81%, 98%]. The intervals overlap, so the improvement is consistent with the
per-fault fixes but is not statistically conclusive at this sample size. Per
scenario (n = 5) the intervals are very wide: 5/5 is [57%, 100%], 3/5 is
[23%, 88%].

Remaining failures (v2): both are F2 (latency), on origin only - one answer
did not name `product` as the root cause, one marked `order` as the origin.
Category, evidence and blast radius passed in both.

Diagnosis got slower on F2 (+44 s) and F3 (+31 s); overall mean +13 s. Not
from extra tool calls (3 per run in both v1 and v2); the likely cause is v2's
extra model round (consistency re-check / retry), not measured separately.

**Caveats - read these before quoting the numbers:**

- **n = 5 per scenario, 35 runs total.** One run moves a scenario by 20 pp.
- **The fixes were designed after seeing v1's failures on these same faults.**
  They are general rules (no fault-specific code), but v2 is not an
  independent test set; a held-out set of new faults would be.
- **The harness changed too.** v2 uses a stricter recovery check between runs
  (p95 < 2 s, no error logs, no open incident), so runs start from a cleaner
  state. Part of the gain may come from that rather than from Kira.
- **One v1 failure was infrastructure, not reasoning:** F1 run 4 got no answer
  (Ollama CUDA out of memory). v2's model retry covers that case.
- Same model (`qwen2.5:7b`, local), same machine; the seeded faults are known
  to the author.

## v3 (2026-12-02): a REPEAT of v2, not an improvement

[`kira-eval-v3-2026-12-02-1812.md`](kira-eval-v3-2026-12-02-1812.md) / `.csv`:
**34/35**. Read this before quoting it:

- **Kira's diagnosis code is identical between v2 and v3.** v2 ran at commit
  `4fd093e`, v3 at `085296b`; `git diff 4fd093e 085296b` is empty for every
  file on the diagnosis path - `agent.js`, `tools/` (fetch_metrics,
  fetch_logs, fetch_health), `consistency.js` (guards), `model/`, `config.js`,
  `trace.js`, the incident question - and for the harness and scorer
  (`scripts/eval-kira`). What changed in between sits around her (dashboard
  labels, postmortems, SLOs, "draft a fix", the repo lock) and is never called
  by `POST /api/kira/investigate`.
- **What did change is the system under test**: the Arbor+ storefront (new
  routes, a fulfilment worker, a status endpoint) and hardened images. So v3 is
  the same Kira measured again on a slightly different shop.
- **Therefore v3 is a second sample of v2, and the honest figure is the two
  pooled**: 3 points higher in v3 is not evidence that anything got better.

**v2 + v3 combined: 67/70 = 95.7%, 95% Wilson interval 88.1–98.5%**
(v2 alone 33/35, 81.4–98.4%; v3 alone 34/35, 85.5–99.5%).

| Scenario | v2 | v3 | Combined | 95% Wilson (combined) | Mean time to diagnosis v2 / v3 |
|---|---|---|---|---|---|
| HEALTHY | 5/5 | 5/5 | 10/10 | 72–100% | 74 / 77 s |
| F1 order code bug | 5/5 | 5/5 | 10/10 | 72–100% | 80 / 81 s |
| F2 product latency | 3/5 | 5/5 | 8/10 | 49–94% | 105 / 140 s |
| F3 user crash loop | 5/5 | 5/5 | 10/10 | 72–100% | 102 / 96 s |
| F4 auth OOM | 5/5 | 5/5 | 10/10 | 72–100% | 59 / 89 s |
| F5 orders bad config | 5/5 | 5/5 | 10/10 | 72–100% | 73 / 84 s |
| F6 gateway bad deploy | 5/5 | 4/5 | 9/10 | 60–98% | 72 / 84 s |
| **Overall** | **33/35** | **34/35** | **67/70 (95.7%)** | **88.1–98.5%** | |

- **F2 (3/5, then 5/5) and F6 (5/5, then 4/5) are run-to-run variation**, not
  a fix and a regression: same code, same model at temperature 0, but the
  telemetry differs between runs. v3's one miss is F6 run 1 - right origin and
  category, but it added `order` to the blast radius.
- F2 remains the weakest scenario (8/10): latency without errors is the
  hardest signal for a 7B model to attribute.
- Mean time to diagnosis was higher in v3 for F2 and F4 (+35 s, +30 s). Not
  investigated; plausibly load from the larger system, not a change in Kira.
- n is still small: per scenario the combined intervals are wide (a 10/10
  scenario is 72–100%). The fixes in v2 were designed after seeing v1's
  failures, and the seeded faults are known to the author.

## Sanity check after the Arbor+ merge (2026-12-01)

Not an evaluation (1–2 runs per fault) — a check that the storefront changes
did not make Kira worse before tagging `endsem-final-v3`.

- [`kira-eval-v3-sanity-2026-11-30-2124.md`](kira-eval-v3-sanity-2026-11-30-2124.md)
  (`--detect`, 1 run): automatic detection + diagnosis **3/3 correct** (F1 181 s,
  F5 144 s, F6 124 s to detect). The manual question: F1 correct, **F5 and F6
  3/4** — right category, but the origin not named in a "Root cause" section.
- Why: in `--detect` mode the manual question is asked only AFTER the incident
  was detected and diagnosed (~3–4 min after arming), so the 5-minute window
  holds the whole outage (F5: 113 gateway errors, 50 readiness failures)
  instead of its first minute (v2: 7 and 2). Kira's code is unchanged since v2
  (only dashboard labels and the separate "Draft a fix" module) and her inputs
  were the same tools at the same size.
- Confirmed under v2's conditions (no `--detect`):
  [`kira-eval-v3-sanity-nodetect-2026-11-30-2156.md`](kira-eval-v3-sanity-nodetect-2026-11-30-2156.md)
  — **F5 2/2, F6 2/2 correct**.
- Consequence for a v3 eval: compare v3 with v2 **without** `--detect` (same
  timing); run `--detect` separately and report it as its own table, because a
  later question over a longer outage is a harder input for a 7B model.

## Known limits of the method

- Pattern-based scoring can be fooled by an answer that names the right
  service and keywords while reasoning badly; read the answer excerpts.
- Three runs per scenario at temperature 0 measure consistency more than
  variety; differences between runs come from changing telemetry.
- The faults are seeded and known to the author (not to Kira); they cover
  common failure classes, not the full space of real incidents.
