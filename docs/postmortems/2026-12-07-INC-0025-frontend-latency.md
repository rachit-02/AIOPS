# Postmortem INC-0025 — frontend latency

**Severity:** SEV-3 (customer-facing errors used 25% of an error budget) · **Status:** resolved · **Generated:** 2026-12-07 06:03:22 UTC by Kira's server (blameless, from recorded data)

## Summary

A change (7349ed2: "chore(fault): disarm F5 orders bad config") caused a latency incident on frontend, costing 11 failed orders requests. It was detected automatically 2 min 22 s after the first symptom and Kira did not produce a diagnosis. Service recovered 2 min 52 s after the first symptom.

_Summary generated deterministically from the facts below (model not used)._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 2 min 22 s | — | 2 min 52 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| orders | 11 | 100 | 25.0% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-07 05:54:54 UTC (−4 min 44 s) | [`7349ed2`](https://github.com/rachit-02/AIOPS/commit/7349ed237ad14cf0188e2f278eb8cdb808f9bc7e) chore(fault): disarm F5 orders bad config |
| First symptom (alert pending) | 2026-12-07 05:59:37 UTC (+0 s) | AiopsLatencyAnomaly (frontend) |
| Detected automatically | 2026-12-07 06:01:59 UTC (+2 min 22 s) | incident INC-0025 opened from Prometheus alerts |
| Kira diagnosis ready | — | no diagnosis recorded |
| Fix deployed | — | no disarm / rollback commit found |
| Recovered (alerts cleared) | 2026-12-07 06:02:29 UTC (+2 min 52 s) |  |
| Incident closed | 2026-12-07 06:03:15 UTC (+3 min 37 s) | after the quiet period |

## Root cause (Kira)

> _(not available)_

## Evidence (Kira)

> _(not available)_

## Blast radius

> _(not available)_

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- The likely triggering change was identified automatically (7349ed2).

## What to improve

- Detection took 2 min 22 s: the alert's `for:` window trades speed for fewer false alarms — consider a faster alert for this failure mode.
- Kira produced no diagnosis — check the trace and the model.
- The change 7349ed2 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> _(not available)_

## Linked commits

- Trigger: [`7349ed2`](https://github.com/rachit-02/AIOPS/commit/7349ed237ad14cf0188e2f278eb8cdb808f9bc7e) chore(fault): disarm F5 orders bad config
- Fix: —

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0025), Git and ArgoCD._
