# Postmortems

Written automatically by Kira's server when an incident resolves (Disarm,
rollback, or the alerts clearing), and committed to `main` with the dashboard
identity - docs only, so no CI build and nothing for ArgoCD to deploy.

Each file is `<date>-<incident>-<service>-<category>.md` and contains: severity,
a 2-3 sentence summary (local model under a short timeout, otherwise a
deterministic one - the file says which), time to detect / diagnose / recover,
the error budget the incident consumed, a timeline (change deployed, first
symptom, detected, Kira's diagnosis, fix deployed, recovered), Kira's root
cause / evidence / blast radius / prevention quoted verbatim, what went well /
what to improve, and links to the triggering and fixing commits.

Generator: `aiops/kira/src/postmortem.js` (pure, unit-tested). Switches on the
Kira server: `KIRA_POSTMORTEM_LLM=0` (never call the model),
`KIRA_POSTMORTEM_COMMIT=0` (write the file, don't commit). Regenerate one:
`POST http://localhost:7777/api/postmortems/<INC-id>/regenerate`.
