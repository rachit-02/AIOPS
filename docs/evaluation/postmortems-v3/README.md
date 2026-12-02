# Postmortems from the v3 evaluation run (evidence, not demo incidents)

Written automatically by Kira's server during the v3 evaluation
([kira-eval-v3-2026-12-02-1812.md](../kira-eval-v3-2026-12-02-1812.md)),
which ran with `KIRA_POSTMORTEM_COMMIT=0`. Kept here, not in
`docs/postmortems/`, so the dashboard's Postmortems panel lists only real demo
incidents.

| File | Fault the harness armed |
|---|---|
| INC-0016 order code-bug | F1 |
| INC-0017 product latency | F2 |
| INC-0018 user crash-loop | F3 |
| INC-0019 auth out-of-memory | **F4 and F5 together** (see below) |
| INC-0020 gateway bad-deploy | F6 |

HEALTHY opened no incident (correct).

**Why there is no separate F5 postmortem.** The harness armed F5 at 19:17:03 UTC,
22 s after disarming F4, while INC-0019 was still open waiting out its quiet
period (alerts must stay clear for 60 s). F5's alerts - `AiopsPodNotReady/orders`
and gateway/frontend 5xx - were therefore attached to INC-0019, which closed at
19:27:40 after both faults cleared. Its postmortem is titled for auth (the
origin Kira named) and lists orders among the affected services.

This is a limitation of the alert-driven incident detector, not of the
diagnosis being scored: a second fault that starts before the first incident
has closed joins that incident. It does not affect the eval scores - the
harness asks Kira directly for every run - but it would in production. A fix
would split an incident when new alerts start on a service the open
incident's diagnosis did not name.
