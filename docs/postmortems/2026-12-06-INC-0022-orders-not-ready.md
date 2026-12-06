# Postmortem INC-0022 — orders not-ready (also affected: frontend, gateway)

**Severity:** SEV-3 (critical alert, limited customer impact) · **Status:** resolved · **Generated:** 2026-12-06 21:29:45 UTC by Kira's server (blameless, from recorded data)

## Summary

A change (9cdc420: "chore(fault): arm F5 orders bad config") caused a not-ready incident on orders, frontend, gateway. It was detected automatically 2 min 18 s after the first symptom and Kira did not produce a diagnosis. chore(fault): disarm F5 orders bad config (cc36bf9) restored service; full recovery 21 min 34 s after the first symptom.

_Summary generated deterministically from the facts below (model not used)._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 2 min 18 s | — | 21 min 34 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| orders | 0 | 11 | 0.0% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-06 21:06:34 UTC (−34 s) | [`9cdc420`](https://github.com/rachit-02/AIOPS/commit/9cdc42042da01a4b079237f1feb96233dd9744fe) chore(fault): arm F5 orders bad config |
| First symptom (alert pending) | 2026-12-06 21:07:07 UTC (+0 s) | AiopsPodNotReady (orders), AiopsLatencyAnomaly (frontend, gateway) |
| Detected automatically | 2026-12-06 21:09:25 UTC (+2 min 18 s) | incident INC-0022 opened from Prometheus alerts |
| Kira diagnosis ready | — | no diagnosis recorded |
| Fix deployed | 2026-12-06 21:22:22 UTC (+15 min 14 s) | [`cc36bf9`](https://github.com/rachit-02/AIOPS/commit/cc36bf946283610e4b77e480dc5242cb886eec82) chore(fault): disarm F5 orders bad config |
| Recovered (alerts cleared) | 2026-12-06 21:28:42 UTC (+21 min 34 s) |  |
| Incident closed | 2026-12-06 21:29:42 UTC (+22 min 34 s) | after the quiet period |

## Root cause (Kira)

> _(not available)_

## Evidence (Kira)

> _(not available)_

## Blast radius

> _(not available)_

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- The likely triggering change was identified automatically (9cdc420).
- The fix restored service 6 min 20 s after it was deployed, via GitOps.

## What to improve

- Detection took 2 min 18 s: the alert's `for:` window trades speed for fewer false alarms — consider a faster alert for this failure mode.
- Kira produced no diagnosis — check the trace and the model.
- The change 9cdc420 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> _(not available)_

## Linked commits

- Trigger: [`9cdc420`](https://github.com/rachit-02/AIOPS/commit/9cdc42042da01a4b079237f1feb96233dd9744fe) chore(fault): arm F5 orders bad config
- Fix: [`cc36bf9`](https://github.com/rachit-02/AIOPS/commit/cc36bf946283610e4b77e480dc5242cb886eec82) chore(fault): disarm F5 orders bad config

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0022), Git and ArgoCD._
