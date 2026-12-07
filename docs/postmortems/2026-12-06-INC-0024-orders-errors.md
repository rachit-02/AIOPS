# Postmortem INC-0024 — orders errors (also affected: gateway, frontend, order)

**Severity:** SEV-2 (customer-facing errors used 903% of an error budget) · **Status:** resolved · **Generated:** 2026-12-07 05:58:36 UTC by Kira's server (blameless, from recorded data)

## Summary

A change (5ad04b7: "chore(fault): arm F5 orders bad config") caused a errors incident on orders, gateway, frontend, order, costing 391 failed orders requests. It was detected automatically 1 min 08 s after the first symptom and Kira did not produce a diagnosis. chore(fault): disarm F5 orders bad config (7349ed2) restored service; full recovery 457 min 51 s after the first symptom.

_Summary generated deterministically from the facts below (model not used)._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 1 min 08 s | — | 457 min 51 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| order | 0 | 193 | 0.0% (projected window) |
| orders | 391 | 493 | 903.0% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-06 22:19:10 UTC (−28 s) | [`5ad04b7`](https://github.com/rachit-02/AIOPS/commit/5ad04b709550d250e61ac6a2e914737890afeed3) chore(fault): arm F5 orders bad config |
| First symptom (alert pending) | 2026-12-06 22:19:37 UTC (+0 s) | AiopsHigh5xxRate (gateway, frontend), AiopsPodNotReady (orders), AiopsLatencyAnomaly (order) |
| Detected automatically | 2026-12-06 22:20:45 UTC (+1 min 08 s) | incident INC-0024 opened from Prometheus alerts |
| Kira diagnosis ready | — | no diagnosis recorded |
| Fix deployed | 2026-12-07 05:54:54 UTC (+455 min 16 s) | [`7349ed2`](https://github.com/rachit-02/AIOPS/commit/7349ed237ad14cf0188e2f278eb8cdb808f9bc7e) chore(fault): disarm F5 orders bad config |
| Recovered (alerts cleared) | 2026-12-07 05:57:29 UTC (+457 min 51 s) |  |
| Incident closed | 2026-12-07 05:58:14 UTC (+458 min 36 s) | after the quiet period |

## Root cause (Kira)

> _(not available)_

## Evidence (Kira)

> _(not available)_

## Blast radius

> _(not available)_

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- The likely triggering change was identified automatically (5ad04b7).
- The fix restored service 2 min 35 s after it was deployed, via GitOps.

## What to improve

- Kira produced no diagnosis — check the trace and the model.
- The change 5ad04b7 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> _(not available)_

## Linked commits

- Trigger: [`5ad04b7`](https://github.com/rachit-02/AIOPS/commit/5ad04b709550d250e61ac6a2e914737890afeed3) chore(fault): arm F5 orders bad config
- Fix: [`7349ed2`](https://github.com/rachit-02/AIOPS/commit/7349ed237ad14cf0188e2f278eb8cdb808f9bc7e) chore(fault): disarm F5 orders bad config

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0024), Git and ArgoCD._
