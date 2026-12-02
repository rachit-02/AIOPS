# Postmortem INC-0017 — product latency (also affected: frontend, gateway, order)

**Severity:** SEV-4 (no meaningful customer impact) · **Status:** resolved · **Generated:** 2026-12-02 18:55:31 UTC by Kira's server (blameless, from recorded data)

## Summary

The `product` service experienced a significant increase in p95 latency, triggering alerts and causing a latency anomaly across the `frontend`, `gateway`, and `order` services. The issue was detected after 2 minutes and 29 seconds, diagnosed in 2 minutes and 23 seconds, and resolved by disarming the F2 latency fault after 13 minutes and 30 seconds.

_Summary written by the local model from the facts below._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 2 min 29 s | 2 min 23 s | 13 min 30 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| product | 0 | 299 | 0.0% (projected window) |
| order | 0 | 116 | 0.0% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-02 18:40:04 UTC (−1 min 04 s) | [`72d9103`](https://github.com/rachit-02/AIOPS/commit/72d91031417a6b030d2adf940fe0137af9b6b26e) chore(fault): arm F2 product latency |
| First symptom (alert pending) | 2026-12-02 18:41:07 UTC (+0 s) | AiopsLatencyAnomaly (frontend, gateway, product, order), AiopsLatencyHigh (product) |
| Detected automatically | 2026-12-02 18:43:37 UTC (+2 min 29 s) | incident INC-0017 opened from Prometheus alerts |
| Kira diagnosis ready | 2026-12-02 18:46:00 UTC (+4 min 53 s) | category **latency** |
| Fix deployed | 2026-12-02 18:52:45 UTC (+11 min 37 s) | [`2d5aad1`](https://github.com/rachit-02/AIOPS/commit/2d5aad1a8836820ff4a4f065a3468dbd27c88e9e) chore(fault): disarm F2 product latency |
| Recovered (alerts cleared) | 2026-12-02 18:54:38 UTC (+13 min 30 s) |  |
| Incident closed | 2026-12-02 18:55:23 UTC (+14 min 16 s) | after the quiet period |

## Root cause (Kira)

> **Category:** latency
> 
> The root cause of the latency anomalies is the `product` service. The `p95` latency for `product` has significantly increased, far above its own baseline, indicating a performance issue in the `product` service.

## Evidence (Kira)

> - **Metrics:**
>   - `product` shows a `p95` latency of 2.425s, which is far above its own baseline of 0.0094s.
>   - `frontend`, `gateway`, and `order` also show latency anomalies, but `product` is the deepest slow service in the call graph.
>   - `order` and `gateway` are propagating the latency issue from `product`.
> 
> - **Logs:**
>   - No matching log lines were found for the services, indicating that the logs are not currently providing detailed error information.
> 
> - **Health:**
>   - `product` has a recent warning event indicating that its readiness probe failed: `Readiness probe failed: Get "http://10.244.2.6:3000/ready": dial tcp 10.244.2.6:3000: connect: connection refused`.
>   - All pods are `Ready` with no restarts in the last 10 minutes, ruling out crashes, OOM kills, image-pull failures, and scheduling problems.

## Blast radius

> **Affected services:** product (origin), frontend, gateway, order (collateral).
> 
> Users will experience increased latency when accessing the product service and any services that depend on it, such as `frontend`, `gateway`, and `order`.

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- Kira produced a diagnosis 2 min 23 s after detection (category: latency).
- The likely triggering change was identified automatically (72d9103).
- The fix restored service 1 min 53 s after it was deployed, via GitOps.

## What to improve

- Detection took 2 min 29 s: the alert's `for:` window trades speed for fewer false alarms — consider a faster alert for this failure mode.
- The change 72d9103 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> To prevent similar issues in the future, consider implementing the following changes:
> - Add input validation layers to the `product` service to catch and handle invalid input before it reaches the database.
> - Implement a latency monitoring alert threshold to trigger notifications when the `p95` latency exceeds a certain threshold.
> - Perform code reviews to ensure that input validation is consistently applied across all services.

## Linked commits

- Trigger: [`72d9103`](https://github.com/rachit-02/AIOPS/commit/72d91031417a6b030d2adf940fe0137af9b6b26e) chore(fault): arm F2 product latency
- Fix: [`2d5aad1`](https://github.com/rachit-02/AIOPS/commit/2d5aad1a8836820ff4a4f065a3468dbd27c88e9e) chore(fault): disarm F2 product latency

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0017), Git and ArgoCD._
