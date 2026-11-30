# Kira evaluation v3-sanity-nodetect — 2026-11-30T21:56:19.104Z

- Model: `ollama:qwen2.5:7b` · commit `6e44e6b` · 2 run(s) per scenario · question window: last 5m
- Scoring: a run is **correct** only if all four checks pass (origin, category, evidence, blast radius) — see [README](README.md).
- Raw results: `kira-eval-v3-sanity-nodetect-2026-11-30-2156.csv`

| Scenario | Expected | Runs | Correct | Accuracy | Mean score /4 | Mean time to diagnosis | Time to visible | Notes |
|---|---|---|---|---|---|---|---|---|
| F5 | orders / bad-config | 2 | 2 | 100% | 4.00 | 80 s | 16 s | all checks passed |
| F6 | gateway / bad-deploy | 2 | 2 | 100% | 4.00 | 68 s | 16 s | all checks passed |
| **Overall** | | **4** | **4** | **100%** | | | | |

Started 2026-11-30T21:56:19.104Z, finished 2026-11-30T22:07:32.638Z. Failures are results: every run is in the CSV, including the answer excerpt and the reasons a check failed.
