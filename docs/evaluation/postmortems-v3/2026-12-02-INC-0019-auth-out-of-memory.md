# Postmortem INC-0019 — auth out-of-memory (also affected: gateway, frontend, orders)

**Severity:** SEV-2 (customer-facing errors used 218% of an error budget) · **Status:** resolved · **Generated:** 2026-12-02 19:27:52 UTC by Kira's server (blameless, from recorded data)

## Summary

The `auth` service experienced an out-of-memory issue, causing it to be OOMKilled. This led to a high 5xx error rate in the `gateway` and `frontend` services. The incident was detected by alerting tools after one minute, diagnosed within one minute and fifty-one seconds, and the `auth` service was fixed by disarming the F4 configuration, taking seventeen minutes and eighteen seconds to fully recover.

_Summary written by the local model from the facts below._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 1 min 01 s | 1 min 51 s | 17 min 18 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| orders | 213 | 553 | 217.6% (projected window) |
| auth | 0 | 0 | 0.0% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-02 19:07:57 UTC (−1 min 41 s) | [`0fcb575`](https://github.com/rachit-02/AIOPS/commit/0fcb575c12e644dc41eabedc4c52a2b5009e4aa1) chore(fault): arm F4 auth out of memory |
| First symptom (alert pending) | 2026-12-02 19:09:37 UTC (+0 s) | AiopsContainerOOMKilled (auth), AiopsPodCrashLooping (auth), AiopsHigh5xxRate (gateway, frontend), AiopsPodNotReady (orders) |
| Detected automatically | 2026-12-02 19:10:39 UTC (+1 min 01 s) | incident INC-0019 opened from Prometheus alerts |
| Kira diagnosis ready | 2026-12-02 19:12:30 UTC (+2 min 53 s) | category **out-of-memory** |
| Fix deployed | 2026-12-02 19:16:47 UTC (+7 min 09 s) | [`4a913e5`](https://github.com/rachit-02/AIOPS/commit/4a913e5d321c615aa14d3a08e7f2740d96c51264) chore(fault): disarm F4 auth out of memory |
| Recovered (alerts cleared) | 2026-12-02 19:26:55 UTC (+17 min 18 s) |  |
| Incident closed | 2026-12-02 19:27:40 UTC (+18 min 03 s) | after the quiet period |

## Root cause (Kira)

> **Category:** out-of-memory
> 
> The `auth` service was OOMKilled, meaning it exceeded its memory limit and was terminated. This is the origin of the failure.

## Evidence (Kira)

> - **Metrics:** 
>   - `auth` has 2 restarts in the last 5 minutes (`fetch_metrics`).
>   - The `auth` pod is not ready and was terminated due to OOMKilled (`fetch_health`).
>   - The `auth` service has a high client error rate of 29 `400` errors in the last 5 minutes (`fetch_metrics`).
> 
> - **Logs:** 
>   - No matching log lines were found at the `error` level (`fetch_logs`).
> 
> - **Health:** 
>   - `auth` is not ready and was terminated due to OOMKilled (`fetch_health`).

## Blast radius

> **Affected services:** auth (origin)
> 
> Users may experience issues with authentication, as the `auth` service is not functioning properly. The collateral services (`frontend`, `gateway`, `order`, `orders`) will also show errors as they proxy the `auth` service's failures.
> _Evidence check: removed frontend, gateway, order, orders from the blast radius - no tool shows evidence for them (no 5xx, latency anomaly, health problem or recent error logs)._

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- Kira produced a diagnosis 1 min 51 s after detection (category: out-of-memory).
- The likely triggering change was identified automatically (0fcb575).
- The fix restored service 10 min 09 s after it was deployed, via GitOps.

## What to improve

- The change 0fcb575 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> - Implement memory usage monitoring and alerts for the `auth` service.
> - Add a validation layer to ensure that the service does not receive excessive memory-intensive requests.
> - Review the codebase for potential memory leaks or inefficient memory usage.

## Linked commits

- Trigger: [`0fcb575`](https://github.com/rachit-02/AIOPS/commit/0fcb575c12e644dc41eabedc4c52a2b5009e4aa1) chore(fault): arm F4 auth out of memory
- Fix: [`4a913e5`](https://github.com/rachit-02/AIOPS/commit/4a913e5d321c615aa14d3a08e7f2740d96c51264) chore(fault): disarm F4 auth out of memory

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0019), Git and ArgoCD._
