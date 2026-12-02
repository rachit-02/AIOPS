# Postmortem INC-0015 — orders bad-config (also affected: gateway, frontend)

**Severity:** SEV-2 (customer-facing errors used 10% of an error budget) · **Status:** resolved · **Generated:** 2026-12-02 00:07:59 UTC by Kira's server (blameless, from recorded data)

## Summary

The `orders` service failed its readiness check, returning a 503 status code, causing 59 failed requests. The issue was detected by alert triggers and was resolved by disarming the F5 configuration for the `orders` service, restoring service availability within 4 minutes and 47 seconds.

_Summary written by the local model from the facts below._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 1 min 32 s | 1 min 36 s | 4 min 47 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| orders | 59 | 78 | 10.3% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-01 23:57:13 UTC (−25 s) | [`00d58da`](https://github.com/rachit-02/AIOPS/commit/00d58dabe718c1626bef0e878365b1101aa5e3da) chore(fault): arm F5 orders bad config |
| First symptom (alert pending) | 2026-12-01 23:57:37 UTC (+0 s) | AiopsHigh5xxRate (gateway, frontend), AiopsPodNotReady (orders) |
| Detected automatically | 2026-12-01 23:59:10 UTC (+1 min 32 s) | incident INC-0015 opened from Prometheus alerts |
| Kira diagnosis ready | 2026-12-02 00:00:46 UTC (+3 min 08 s) | category **bad-config** |
| Fix deployed | 2026-12-02 00:00:54 UTC (+3 min 16 s) | [`2d210d8`](https://github.com/rachit-02/AIOPS/commit/2d210d8792ba3b67b08f0f9c804dcd6ae81a3a70) chore(fault): disarm F5 orders bad config |
| Recovered (alerts cleared) | 2026-12-02 00:02:25 UTC (+4 min 47 s) |  |
| Incident closed | 2026-12-02 00:03:10 UTC (+5 min 32 s) | after the quiet period |

## Root cause (Kira)

> **Category:** bad-config
> 
> The `orders` service is running but not ready, failing its readiness check with a 503 status code. This indicates that the service is unable to handle traffic due to a configuration or startup issue, rather than a runtime error.

## Evidence (Kira)

> - **Metrics:** 
>   - `gateway` and `frontend` show 502 errors (`server_errors_5xx_in_window`), indicating that they are unable to reach the `orders` service.
>   - `orders` itself has no server errors (`server_errors_5xx_in_window`), but it has a high client error rate (`client_errors_4xx_in_window`), with 400 errors.
> - **Logs:** 
>   - The logs show `upstream_error: connect ECONNREFUSED orders (ClusterIP 10.96.88.198:3000)` for `gateway`, indicating that `gateway` is unable to connect to `orders`.
>   - The logs also show `request` entries for `frontend` and `gateway`, with a 502 status code, indicating that they are forwarding errors from `orders`.
>   - There are no stack traces, as these are access-log entries, not error logs.
> - **Health:** 
>   - `orders` has a readiness check failure (`problem: running but NOT Ready (readiness probe failing)`), indicating that the service is not able to handle traffic.
>   - `orders` has not restarted recently (`restarted_recently: false`), and it is the only service with this issue.

## Blast radius

> **Affected services:** gateway, frontend (collateral)
> 
> Users will experience 502 errors when trying to place orders or view order history, as these services are propagating the errors from `orders`.

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- Kira produced a diagnosis 1 min 36 s after detection (category: bad-config).
- The likely triggering change was identified automatically (00d58da).
- The fix restored service 1 min 31 s after it was deployed, via GitOps.

## What to improve

- The change 00d58da reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> - Implement a validation layer in the `orders` service to ensure that it can handle traffic before marking itself as ready.
> - Add a readiness probe that checks the service's health and configuration before marking it as ready.
> - Set up alerts for readiness probe failures to catch such issues early.

## Linked commits

- Trigger: [`00d58da`](https://github.com/rachit-02/AIOPS/commit/00d58dabe718c1626bef0e878365b1101aa5e3da) chore(fault): arm F5 orders bad config
- Fix: [`2d210d8`](https://github.com/rachit-02/AIOPS/commit/2d210d8792ba3b67b08f0f9c804dcd6ae81a3a70) chore(fault): disarm F5 orders bad config

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0015), Git and ArgoCD._
