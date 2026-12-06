# Postmortem INC-0023 — orders errors (also affected: gateway, frontend)

**Severity:** SEV-2 (customer-facing errors used 810% of an error budget) · **Status:** resolved · **Generated:** 2026-12-06 22:08:41 UTC by Kira's server (blameless, from recorded data)

## Summary

A change (5dba339: "chore(fault): arm F5 orders bad config") caused a errors incident on orders, gateway, frontend, costing 337 failed orders requests. It was detected automatically 1 min 10 s after the first symptom and Kira did not produce a diagnosis. chore(fault): disarm F5 orders bad config (18c8b4a) restored service; full recovery 19 min 11 s after the first symptom.

_Summary generated deterministically from the facts below (model not used)._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 1 min 10 s | — | 19 min 11 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| orders | 337 | 415 | 810.1% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-06 21:47:56 UTC (−42 s) | [`5dba339`](https://github.com/rachit-02/AIOPS/commit/5dba339ca1d3e3952f12aac6d3b6c4e8e563ce11) chore(fault): arm F5 orders bad config |
| First symptom (alert pending) | 2026-12-06 21:48:37 UTC (+0 s) | AiopsHigh5xxRate (gateway, frontend), AiopsPodNotReady (orders) |
| Detected automatically | 2026-12-06 21:49:47 UTC (+1 min 10 s) | incident INC-0023 opened from Prometheus alerts |
| Kira diagnosis ready | — | no diagnosis recorded |
| Fix deployed | 2026-12-06 22:05:11 UTC (+16 min 33 s) | [`18c8b4a`](https://github.com/rachit-02/AIOPS/commit/18c8b4aff26100ec6551b6e9275f54938f5fed8b) chore(fault): disarm F5 orders bad config |
| Recovered (alerts cleared) | 2026-12-06 22:07:48 UTC (+19 min 11 s) |  |
| Incident closed | 2026-12-06 22:08:33 UTC (+19 min 56 s) | after the quiet period |

## Root cause (Kira)

> _(not available)_

## Evidence (Kira)

> _(not available)_

## Blast radius

> _(not available)_

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- The likely triggering change was identified automatically (5dba339).
- The fix restored service 2 min 38 s after it was deployed, via GitOps.

## What to improve

- Kira produced no diagnosis — check the trace and the model.
- The change 5dba339 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> _(not available)_

## Linked commits

- Trigger: [`5dba339`](https://github.com/rachit-02/AIOPS/commit/5dba339ca1d3e3952f12aac6d3b6c4e8e563ce11) chore(fault): arm F5 orders bad config
- Fix: [`18c8b4a`](https://github.com/rachit-02/AIOPS/commit/18c8b4aff26100ec6551b6e9275f54938f5fed8b) chore(fault): disarm F5 orders bad config

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0023), Git and ArgoCD._
