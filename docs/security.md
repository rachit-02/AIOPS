# Security

What the pipeline checks, what it deliberately does not, and the risks that are
accepted for a laptop-scale project - stated plainly rather than implied away.

## Checks in CI (`.github/workflows/ci.yml`)

| Check | Where | Blocks a deploy? |
|---|---|---|
| **gitleaks** secret scan of the commits in each push / pull request | job `security` | **Yes** - `build` needs it |
| **npm audit** summary of production dependencies, per service | job `security` (job summary) | No - a report |
| **Trivy** image scan: CRITICAL vulnerabilities **with a fix available** | job `build`, after push | **Yes** - `gitops` needs `build`, so the tag is never written and ArgoCD never deploys the image |
| **Trivy** image scan: HIGH (fixable) | job `build` | No - uploaded as `trivy-high-<service>.txt` |
| **SBOM** (CycloneDX) per image | job `build` | No - uploaded as `sbom-<service>.cdx.json` (artifact `security-<service>`, 30 days) |
| Lint, unit tests, end-to-end checkout tests | jobs `check`, `e2e` | Yes |

Images are scanned after they are pushed (the build already pushes by SHA), so
a vulnerable image can exist in GHCR - but it is never referenced by
`infra/k8s/overlays/dev`, which is the only thing ArgoCD deploys.

## Runtime hardening already in place

- Every service runs as non-root uid 1000, `readOnlyRootFilesystem`,
  `allowPrivilegeEscalation: false`, all capabilities dropped.
- One Postgres role per service with least-privilege grants; the read service
  (`orders`) has SELECT only - enforced by the database.
- The gateway strips client-supplied `x-user-id` and verifies JWTs itself;
  internal endpoints are not routed at all (explicit allow-list).
- CI has no cluster credentials. It can push an image and a commit; ArgoCD
  pulls. A compromised pipeline cannot deploy around review.
- Kira's Kubernetes access is read-only by construction (only list calls).
  Rollback and fault changes are Git commits made on a human's click.

## Accepted risks (development-only)

| Risk | Why accepted here | What production would do |
|---|---|---|
| Plain-text **development** secrets in `infra/k8s/base/secrets.yaml`, `docker-compose.yml`, `db/init/01-schemas.sql` (`postgres_dev_pw`, `*_dev_pw`, `local-dev-secret-change-me`) | Local kind cluster only, no external exposure; values are obvious placeholders and listed in `.gitleaks.toml` so the scanner stays useful for everything else | Sealed Secrets or SOPS-encrypted secrets in Git, or an external secret store; rotate all of the above |
| **Sealed Secrets not installed** | Its controller image would have to be pulled from the internet (not allowed for this setup), and it adds a moving part to a demo-critical cluster for no runtime benefit on a laptop | Install the controller via the same Terraform/Helm path; commit `SealedSecret` objects |
| **No canary / Argo Rollouts** | Same: the controller image must be downloaded; it also makes every demo rollout slower. Measured memory headroom was not the blocker - the download rule was | Argo Rollouts canary on one service with a Prometheus `AnalysisTemplate` on the 5xx rate and p95 |
| Demo **admin account** `admin@arbor.local` / `arbor-admin-dev`, seeded by `db/init/02-arbor-plus.sql` (bcrypt hash only in the file) | Needed to show the admin panel in a demo; the role is enforced server-side by the gateway from the signed JWT, so a customer token gets 403; local cluster only | No seeded admin: create staff accounts out of band, with MFA; separate admin hostname |
| HIGH vulnerabilities do not fail the build | Base-image HIGHs often have no fix in `node:22-alpine` yet; failing on them would block every deploy without making anything safer | Track via the uploaded report; set a policy window for fixing |
| Grafana admin / ArgoCD initial password are local defaults | Bound to localhost only | SSO, rotated credentials |
