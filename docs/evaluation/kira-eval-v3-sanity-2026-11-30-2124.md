# Kira evaluation v3-sanity — 2026-11-30T21:24:42.780Z

- Model: `ollama:qwen2.5:7b` · commit `6195a92` · 1 run(s) per scenario · question window: last 5m
- Scoring: a run is **correct** only if all four checks pass (origin, category, evidence, blast radius) — see [README](README.md).
- Raw results: `kira-eval-v3-sanity-2026-11-30-2124.csv`

## v2 vs v3-sanity

v2: `kira-eval-v2-2026-11-30-1714.csv` (same scorer). Same scenarios, same question, same 4 checks.

| Scenario | v2 correct | v3-sanity correct | Δ accuracy | v2 mean time | v3-sanity mean time |
|---|---|---|---|---|---|
| F1 | 5/5 (100%) | 1/1 (100%) | +0 pp | 80 s | 75 s |
| F5 | 5/5 (100%) | 0/1 (0%) | -100 pp | 73 s | 82 s |
| F6 | 5/5 (100%) | 0/1 (0%) | -100 pp | 72 s | 64 s |
| **Overall** | **15/15 (100%)** | **1/3 (33%)** | **-67 pp** | | |

## v3-sanity in detail

| Scenario | Expected | Runs | Correct | Accuracy | Mean score /4 | Mean time to diagnosis | Time to visible | Notes |
|---|---|---|---|---|---|---|---|---|
| F1 | order / code-bug | 1 | 1 | 100% | 4.00 | 75 s | 56 s | all checks passed |
| F5 | orders / bad-config | 1 | 0 | 0% | 3.00 | 82 s | 16 s | origin: expected orders not named in Root cause and no (origin) marker |
| F6 | gateway / bad-deploy | 1 | 0 | 0% | 3.00 | 64 s | 16 s | origin: expected gateway not named in Root cause (no Root cause section) and no (origin) marker |
| **Overall** | | **3** | **1** | **33%** | | | | |

## Automatic detection (--detect)

| Scenario | Detected? | Incident | Time to detect (from arming commit) | Automatic diagnosis | Time to diagnose | Notes |
|---|---|---|---|---|---|---|
| F1 | yes | INC-0010 | 181 s | correct (4/4) | 70.5 s | / |
| F5 | yes | INC-0011 | 144 s | correct (4/4) | 96 s | / |
| F6 | yes | INC-0012 | 124 s | correct (4/4) | 52.1 s | / |

Started 2026-11-30T21:24:42.780Z, finished 2026-11-30T21:55:01.755Z. Failures are results: every run is in the CSV, including the answer excerpt and the reasons a check failed.
