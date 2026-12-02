# Postmortem INC-0018 — user crash-loop

**Severity:** SEV-3 (critical alert, limited customer impact) · **Status:** resolved · **Generated:** 2026-12-02 19:07:18 UTC by Kira's server (blameless, from recorded data)

## Summary

The `user` service crashed due to a fatal startup error, indicated by the log message `startup check failed: SEED_CRASH_ON_START is set; exiting`. The issue was detected within 2 minutes, diagnosed in 1 minute 58 seconds, and fixed by disarming the `F3` fault injection. Recovery took 8 minutes 46 seconds.

_Summary written by the local model from the facts below._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 2 min 01 s | 1 min 58 s | 8 min 46 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| user | 0 | 0 | 0.0% (projected window) |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-02 18:56:57 UTC (−41 s) | [`4c68aba`](https://github.com/rachit-02/AIOPS/commit/4c68aba2d3b84e6f6b3c0f74b1a3eda2e4d41860) chore(fault): arm F3 user crash loop |
| First symptom (alert pending) | 2026-12-02 18:57:37 UTC (+0 s) | AiopsPodCrashLooping (user), AiopsPodNotReady (user), AiopsRolloutStuck (user) |
| Detected automatically | 2026-12-02 18:59:38 UTC (+2 min 01 s) | incident INC-0018 opened from Prometheus alerts |
| Kira diagnosis ready | 2026-12-02 19:01:36 UTC (+3 min 58 s) | category **crash-loop** |
| Fix deployed | 2026-12-02 19:05:34 UTC (+7 min 56 s) | [`0af957e`](https://github.com/rachit-02/AIOPS/commit/0af957ea22804df83994b7a55e1ef7a8bf54cef8) chore(fault): disarm F3 user crash loop |
| Recovered (alerts cleared) | 2026-12-02 19:06:24 UTC (+8 min 46 s) |  |
| Incident closed | 2026-12-02 19:07:09 UTC (+9 min 31 s) | after the quiet period |

## Root cause (Kira)

> **Category:** crash-loop
> 
> The `user` service is failing due to a fatal startup error: `SEED_CRASH_ON_START` is set, causing the process to exit immediately. This is indicated by the log message `startup check failed: SEED_CRASH_ON_START is set; exiting` and the service being in a `CrashLoopBackOff` state.

## Evidence (Kira)

> - **Metrics:** The `user` service shows no server errors (`5xx`) in the last 5 minutes (`fetch_metrics`).
> - **Logs:** The `user` service has 6 error lines, all recording a fatal startup error: `startup check failed: SEED_CRASH_ON_START is set; exiting` (`fetch_logs`).
> - **Health:** The `user` service has been restarted 5 times and is currently in a `CrashLoopBackOff` state (`fetch_health`).

## Blast radius

> **Affected services:** user (origin)
> 
> Users may experience issues with user registration and profile management, as the `user` service is the entry point for these operations.

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- Kira produced a diagnosis 1 min 58 s after detection (category: crash-loop).
- The likely triggering change was identified automatically (4c68aba).
- The fix restored service 50 s after it was deployed, via GitOps.

## What to improve

- Detection took 2 min 01 s: the alert's `for:` window trades speed for fewer false alarms — consider a faster alert for this failure mode.
- The change 4c68aba reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> Add a validation layer in the `user` service to check for the presence of `SEED_CRASH_ON_START` and handle it gracefully, returning a `400 Bad Request` with a descriptive message. Additionally, implement a pre-deployment check in the CI/CD pipeline to ensure this variable is not set before deploying the service.
> 
> This incident highlights the importance of thorough testing and validation in the deployment process to catch such configuration issues early. The `CrashLoopBackOff` state and the repeated fatal startup errors clearly indicate a configuration issue, not a runtime failure.

## Linked commits

- Trigger: [`4c68aba`](https://github.com/rachit-02/AIOPS/commit/4c68aba2d3b84e6f6b3c0f74b1a3eda2e4d41860) chore(fault): arm F3 user crash loop
- Fix: [`0af957e`](https://github.com/rachit-02/AIOPS/commit/0af957ea22804df83994b7a55e1ef7a8bf54cef8) chore(fault): disarm F3 user crash loop

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0018), Git and ArgoCD._
