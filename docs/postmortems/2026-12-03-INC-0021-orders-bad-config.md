# Postmortem INC-0021 — orders bad-config (also affected: frontend, gateway)

**Severity:** SEV-2 (customer-facing errors used 197% of an error budget) · **Status:** resolved · **Generated:** 2026-12-03 23:20:51 UTC by Kira's server (blameless, from recorded data)

## Summary

The `orders` service experienced a bad configuration issue, failing its readiness check and causing 140 failed requests. The incident was detected by AIOps alerts and diagnosed within 1 minute and 35 seconds. The problem was fixed by reverting the triggering change, which took 8 minutes and 52 seconds.

_Summary written by the local model from the facts below._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 1 min 21 s | 1 min 35 s | 8 min 52 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| orders | 140 | 213 | 197.2% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-03 23:10:33 UTC (−35 s) | [`5d9a837`](https://github.com/rachit-02/AIOPS/commit/5d9a83789d25e2fa1851bb29e60890c3e0664706) chore(fault): arm F5 orders bad config |
| First symptom (alert pending) | 2026-12-03 23:11:07 UTC (+0 s) | AiopsHigh5xxRate (frontend, gateway), AiopsPodNotReady (orders) |
| Detected automatically | 2026-12-03 23:12:29 UTC (+1 min 21 s) | incident INC-0021 opened from Prometheus alerts |
| Kira diagnosis ready | 2026-12-03 23:14:04 UTC (+2 min 56 s) | category **bad-config** |
| Fix deployed | 2026-12-03 23:17:25 UTC (+6 min 17 s) | [`3c88773`](https://github.com/rachit-02/AIOPS/commit/3c88773225bb7040684308b0296ed07e06178cb8) revert: chore(fault): arm F5 orders bad config |
| Recovered (alerts cleared) | 2026-12-03 23:19:59 UTC (+8 min 52 s) |  |
| Incident closed | 2026-12-03 23:20:44 UTC (+9 min 37 s) | after the quiet period |

## Root cause (Kira)

> **Category:** bad-config
> 
> The `orders` service is running but not ready, failing its readiness check. This indicates a configuration or startup issue, not a runtime error.

## Evidence (Kira)

> - **Metrics:** 
>   - `frontend` and `gateway` show 502 errors (`server_errors_5xx_in_window`), with 43 occurrences each.
>   - `orders` shows no 5xx errors (`server_errors_5xx_in_window` is 0).
> - **Logs:** 
>   - `gateway` and `frontend` logs show `upstream_error: connect ECONNREFUSED orders (ClusterIP 10.96.88.198:3000)`, indicating that the `gateway` and `frontend` are unable to reach the `orders` service.
>   - `orders` logs show `readiness_check_failed` with `getaddrinfo ENOTFOUND postgres-replica.aiops-dev.svc.cluster.local`, indicating that the `orders` service is having issues with its readiness check.
> - **Health:** 
>   - `orders` pod is not ready (`ready`: false), and it is failing its readiness check (`problem`: "running but NOT Ready (readiness probe failing)"). The `gateway` and `frontend` pods have 2 restarts each, but they are still running.

## Blast radius

> **Affected services:** gateway, frontend (collateral)
> 
> Users will experience 502 errors when trying to access the `/api/orders` endpoint, as the `gateway` and `frontend` are unable to reach the `orders` service.

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- Kira produced a diagnosis 1 min 35 s after detection (category: bad-config).
- The likely triggering change was identified automatically (5d9a837).
- The fix restored service 2 min 35 s after it was deployed, via GitOps.

## What to improve

- The change 5d9a837 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> - Implement a validation layer in the `orders` service to ensure that the `postgres-replica` service is available before starting the application.
> - Add a health check threshold alert for the `orders` service to notify the team if the readiness check fails for an extended period.

## Linked commits

- Trigger: [`5d9a837`](https://github.com/rachit-02/AIOPS/commit/5d9a83789d25e2fa1851bb29e60890c3e0664706) chore(fault): arm F5 orders bad config
- Fix: [`3c88773`](https://github.com/rachit-02/AIOPS/commit/3c88773225bb7040684308b0296ed07e06178cb8) revert: chore(fault): arm F5 orders bad config

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0021), Git and ArgoCD._
