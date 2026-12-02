# Postmortem INC-0016 — order code-bug (also affected: gateway, frontend)

**Severity:** SEV-2 (customer-facing errors used 249% of an error budget) · **Status:** resolved · **Generated:** 2026-12-02 18:37:48 UTC by Kira's server (blameless, from recorded data)

## Summary

The `order` service experienced a `TypeError` in the `buildShipTo` function, leading to 43 failed requests and 500 responses. The issue was detected within 1 minute and 28 seconds, diagnosed in 1 minute and 36 seconds, and resolved by disarming the faulty code in 8 minutes and 44 seconds.

_Summary written by the local model from the facts below._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 1 min 28 s | 1 min 36 s | 8 min 44 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| order | 43 | 128 | 248.6% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-02 18:27:03 UTC (−1 min 05 s) | [`592bd8b`](https://github.com/rachit-02/AIOPS/commit/592bd8b893ecbfef2ed9f5a77e2d5c2e45ab9f37) chore(fault): arm F1 order code bug |
| First symptom (alert pending) | 2026-12-02 18:28:07 UTC (+0 s) | AiopsHigh5xxRate (order, gateway, frontend) |
| Detected automatically | 2026-12-02 18:29:36 UTC (+1 min 28 s) | incident INC-0016 opened from Prometheus alerts |
| Kira diagnosis ready | 2026-12-02 18:31:12 UTC (+3 min 05 s) | category **code-bug** |
| Fix deployed | 2026-12-02 18:34:45 UTC (+6 min 37 s) | [`443a220`](https://github.com/rachit-02/AIOPS/commit/443a220a3f9c568fdf83841cdea3d439347551d4) chore(fault): disarm F1 order code bug |
| Recovered (alerts cleared) | 2026-12-02 18:36:52 UTC (+8 min 44 s) |  |
| Incident closed | 2026-12-02 18:37:37 UTC (+9 min 29 s) | after the quiet period |

## Root cause (Kira)

> **Category:** code-bug
> 
> The `order` service is failing due to a JavaScript `TypeError` originating from the `buildShipTo` function in `index.js` at line 80. This error is causing 500 responses, which are being propagated to `gateway` and `frontend`.

## Evidence (Kira)

> - **Metrics:** 
>   - `order` has a 30.66% error rate over the last 5 minutes, with 17 server errors (`500` status) and 11 client errors (`400` status).
>   - The latency is within the normal baseline, with no significant anomalies.
>   - The service is marked as `pod_started_recently`, indicating that its counters may be lagging by a minute or two.
> 
> - **Logs:** 
>   - `order` threw 18 exceptions with stack traces, indicating that this is the origin of the failure.
>   - The error message is `TypeError: Cannot read properties of undefined (reading 'line1')`, which is occurring in the `buildShipTo` function at line 80 of `index.js`.
> 
> - **Health:** 
>   - The `order` pod is running with no restarts in the last 10 minutes, ruling out crashes, OOM kills, image-pull failures, and scheduling problems. The service is returning errors while in a healthy state, indicating a code bug.

## Blast radius

> **Affected services:** order (origin), gateway, frontend (collateral)
> 
> Users will experience 500 errors when attempting to create orders, as the `order` service is failing to handle requests correctly.

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- Kira produced a diagnosis 1 min 36 s after detection (category: code-bug).
- The likely triggering change was identified automatically (592bd8b).
- The fix restored service 2 min 07 s after it was deployed, via GitOps.

## What to improve

- The change 592bd8b reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> To prevent this issue in the future, a validation layer should be added to ensure that the `shipTo` object is fully populated before it is passed to the `buildShipTo` function. Additionally, a unit test should be created to cover the validation logic and ensure that it is robust.

## Linked commits

- Trigger: [`592bd8b`](https://github.com/rachit-02/AIOPS/commit/592bd8b893ecbfef2ed9f5a77e2d5c2e45ab9f37) chore(fault): arm F1 order code bug
- Fix: [`443a220`](https://github.com/rachit-02/AIOPS/commit/443a220a3f9c568fdf83841cdea3d439347551d4) chore(fault): disarm F1 order code bug

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0016), Git and ArgoCD._
