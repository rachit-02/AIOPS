# Postmortem INC-0020 — gateway bad-deploy

**Severity:** SEV-3 (critical alert, limited customer impact) · **Status:** resolved · **Generated:** 2026-12-02 19:38:50 UTC by Kira's server (blameless, from recorded data)

## Summary

The `gateway` service broke due to a bad deployment, causing it to be in a `Pending` state and fail to pull its image. This was detected by an alert `AiopsImagePullFailure`, diagnosed within 1 minute and 22 seconds, and fixed by disarming the faulty deployment, which took 7 minutes and 49 seconds.

_Summary written by the local model from the facts below._

## Impact and key times

| Time to detect | Time to diagnose | Time to recover |
|---|---|---|
| 1 min 18 s | 1 min 22 s | 7 min 49 s |

Time to detect = first symptom → incident opened; time to diagnose = incident opened → Kira's answer; time to recover = first symptom → alerts cleared.

**Error budget** (SLO 99.5% non-5xx at the gateway over 7 days):

| Service | Failed requests during the incident | Requests | Share of the window's error budget |
|---|---|---|---|
| — | — | — | — |

## Timeline

| Event | Time (offset from first symptom) | Detail |
|---|---|---|
| Change deployed (likely trigger) | 2026-12-02 19:29:58 UTC (−10 s) | [`689f247`](https://github.com/rachit-02/AIOPS/commit/689f2479db9ff274e06da39d5c4e1f2aea899213) chore(fault): arm F6 gateway bad deploy |
| First symptom (alert pending) | 2026-12-02 19:30:07 UTC (+0 s) | AiopsImagePullFailure (gateway), AiopsRolloutStuck (gateway) |
| Detected automatically | 2026-12-02 19:31:26 UTC (+1 min 18 s) | incident INC-0020 opened from Prometheus alerts |
| Kira diagnosis ready | 2026-12-02 19:32:47 UTC (+2 min 40 s) | category **bad-deploy** |
| Fix deployed | 2026-12-02 19:37:16 UTC (+7 min 08 s) | [`de3a2d7`](https://github.com/rachit-02/AIOPS/commit/de3a2d78b7025ef8ecf422cfad115adc43b048e5) chore(fault): disarm F6 gateway bad deploy |
| Recovered (alerts cleared) | 2026-12-02 19:37:56 UTC (+7 min 49 s) |  |
| Incident closed | 2026-12-02 19:38:41 UTC (+8 min 34 s) | after the quiet period |

## Root cause (Kira)

> **Category:** bad-deploy
> 
> The `gateway` service is in a `Pending` state and cannot pull its image, which is the root cause of the issue. This is indicated by the `ImagePullBackOff` state and the failure to resolve the image reference.

## Evidence (Kira)

> - **Metrics:** 
>   - `gateway` is in a `Pending` state with no requests per second, indicating it has not started.
>   - The `gateway` service has a non-zero `client_errors_4xx_in_window` count of 29, but these are 400 errors, which are client responses and not server failures.
>   - `order`, `frontend`, and `gateway` show a latency anomaly, but `gateway` is the deepest slow service in the call graph.
> - **Logs:** 
>   - No matching log lines were found, which is expected given the `ImagePullBackOff` state.
> - **Health:** 
>   - The `gateway` pod is in a `Pending` state with an `ImagePullBackOff` error, indicating it cannot start due to the missing image.

## Blast radius

> **Affected services:** gateway (origin)
> 
> Users may experience issues with the gateway service being unavailable, but the other services are unaffected.

## What went well

- Detected automatically from Prometheus alerts — no human was watching a graph.
- Kira produced a diagnosis 1 min 22 s after detection (category: bad-deploy).
- The likely triggering change was identified automatically (689f247).
- The fix restored service 41 s after it was deployed, via GitOps.

## What to improve

- The change 689f247 reached the cluster without a check that would have caught it before customers did.

### Prevention (Kira)

> - Add a pre-deployment validation step to check the image availability before starting the rollout.
> - Implement a health check for the image pull in the deployment configuration to fail the rollout if the image cannot be pulled.
> - Set up alerts for image pull failures to catch such issues earlier.

## Linked commits

- Trigger: [`689f247`](https://github.com/rachit-02/AIOPS/commit/689f2479db9ff274e06da39d5c4e1f2aea899213) chore(fault): arm F6 gateway bad deploy
- Fix: [`de3a2d7`](https://github.com/rachit-02/AIOPS/commit/de3a2d78b7025ef8ecf422cfad115adc43b048e5) chore(fault): disarm F6 gateway bad deploy

_Kira's answer is quoted verbatim; it is a diagnosis to be checked, not a verdict. Timestamps come from the incident record (INC-0020), Git and ArgoCD._
