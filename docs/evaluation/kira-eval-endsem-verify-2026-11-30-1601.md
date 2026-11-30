# Kira evaluation endsem-verify — 2026-11-30T16:01:14.991Z

- Model: `ollama:qwen2.5:7b` · commit `fb59bd1` · 1 run(s) per scenario · question window: last 5m
- Scoring: a run is **correct** only if all four checks pass (origin, category, evidence, blast radius) — see [README](README.md).
- Raw results: `kira-eval-endsem-verify-2026-11-30-1601.csv`

| Scenario | Expected | Runs | Correct | Accuracy | Mean score /4 | Mean time to diagnosis | Time to visible | Notes |
|---|---|---|---|---|---|---|---|---|
| F1 | order / code-bug | 1 | 1 | 100% | 4.00 | 73 s | 36 s | all checks passed |
| **Overall** | | **1** | **1** | **100%** | | | | |

## Automatic detection (--detect)

| Scenario | Detected? | Incident | Time to detect (from arming commit) | Automatic diagnosis | Time to diagnose | Notes |
|---|---|---|---|---|---|---|
| F1 | yes | INC-0001 | 116 s | correct (4/4) | 87.6 s | / |

Started 2026-11-30T16:01:14.991Z, finished 2026-11-30T16:11:07.278Z. Failures are results: every run is in the CSV, including the answer excerpt and the reasons a check failed.
