<#
.SYNOPSIS
  Bring the cluster database schema up to date (Arbor+). Idempotent: safe to run
  any number of times; start-demo.ps1 runs it on every start.

.DESCRIPTION
  Applies db/init/02-arbor-plus.sql to the EXISTING cluster database, inside the
  postgres-0 pod over its local socket. A fresh database already gets the same
  file from docker-entrypoint-initdb.d (compose, CI); this covers the live one,
  whose init scripts ran long ago.

  Why a script and not an ArgoCD hook Job: a hook re-runs on EVERY sync -
  including every fault arm - and leaves a short-lived pod that Kira's health
  tool would count as "not Ready" during an investigation. A script run at
  startup changes nothing Kira can see.

  The SQL only ADDS (tables, columns, indexes, a demo admin) and never deletes
  or rewrites existing rows, so the old service code keeps working on the new
  schema: run this BEFORE deploying the services that need it.

.PARAMETER Check     Only report whether the schema is current; change nothing.
.PARAMETER Database  Target database (default aiops; used to rehearse on a copy).
#>
param([switch]$Check, [string]$Database = 'aiops')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\DemoCommon.ps1')

$Pod = 'postgres-0'
$Sql = Join-Path $RepoRoot 'db\init\02-arbor-plus.sql'

# Every object the migration creates. All present = current.
$Probe = "SELECT (to_regclass('order_svc.reviews') IS NOT NULL) AND (to_regclass('order_svc.order_status_events') IS NOT NULL) AND (to_regclass('user_svc.wishlist') IS NOT NULL) AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='auth_svc' AND table_name='credentials' AND column_name='role') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='product_svc' AND table_name='products' AND column_name='base_rating')"

function Test-SchemaCurrent {
  $out = & kubectl --context $KubeContext -n $Namespace exec $Pod -- psql -U postgres -d $Database -tAc $Probe 2>$null
  return (($out -join '').Trim() -eq 't')
}

if ($Check) {
  if (Test-SchemaCurrent) { Write-Host '  schema current (Arbor+)'; exit 0 }
  Write-Host '  schema NOT current - run scripts\db-migrate.ps1'; exit 1
}

if (-not (Test-Path $Sql)) { throw "missing $Sql" }
# Redirect the file with cmd: PowerShell 5's pipe would re-encode it.
$cmd = "kubectl --context $KubeContext -n $Namespace exec -i $Pod -- psql -U postgres -d $Database -v ON_ERROR_STOP=1 -q < `"$Sql`""
$out = & cmd /c "$cmd 2>&1"
if ($LASTEXITCODE -ne 0) {
  Write-Host ($out -join "`n")
  throw "migration failed (exit $LASTEXITCODE) - nothing after the failing statement ran"
}
if (Test-SchemaCurrent) { Write-Host '  schema current (Arbor+ migration applied; idempotent)' }
else { throw 'migration ran but the schema probe still fails' }
