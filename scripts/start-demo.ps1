<#
.SYNOPSIS
  One-command demo startup. Run from anywhere:

    powershell -ExecutionPolicy Bypass -File D:\Major\AiOps\scripts\start-demo.ps1

  1. Docker running? kubectl context kind-aiops-local (switches if needed)?
     Warns if Docker Desktop's built-in Kubernetes is enabled.
  2. Waits for every pod to be Ready. A pod in CrashLoopBackOff in the
     `monitoring` namespace (typically kube-state-metrics after a laptop
     reboot) is deleted ONCE so it restarts cleanly; nothing else is touched.
  3. Warms Ollama (qwen2.5:7b, kept loaded for hours).
  4. Starts the Kira server and the dashboard, each in its own window,
     after stopping anything stale on :7777 / :5173.
  5. Brings the database schema up to date (idempotent, scripts\db-migrate.ps1),
     restocks products, restarts traffic.sh under Git Bash (never WSL bash).
  6. Checks no fault is armed, opens the browser tabs in demo order, and
     prints a green/red checklist (scripts\preflight.ps1).

.PARAMETER NoBrowser   Do not open browser tabs.
.PARAMETER NoTraffic   Do not start traffic.sh.
.PARAMETER PodTimeoutSec  How long to wait for pods (default 420).
#>
param([switch]$NoBrowser, [switch]$NoTraffic, [int]$PodTimeoutSec = 420)
. (Join-Path $PSScriptRoot 'lib\DemoCommon.ps1')
$ErrorActionPreference = 'Continue'
$started = Get-Date

# ---- 1. Docker and kubectl context ---------------------------------------------
Write-Step '1/7 Docker and kubectl context'
if (-not (Test-DockerRunning)) {
  Write-Host '  Docker Desktop is not running. Start it, wait for the whale icon to settle, then re-run.' -ForegroundColor Red
  exit 1
}
Write-Host '  Docker is running'
if (Test-DockerDesktopKubernetesEnabled) {
  Write-Host "  WARNING: Docker Desktop's built-in Kubernetes is enabled. It takes over the kubectl context." -ForegroundColor Yellow
  Write-Host '           Disable it: Docker Desktop > Settings > Kubernetes > untick "Enable Kubernetes".' -ForegroundColor Yellow
}
$ctx = Get-CurrentKubeContext
if ($ctx -ne $KubeContext) {
  Write-Host "  kubectl context is '$ctx' - switching to $KubeContext"
  & kubectl config use-context $KubeContext | Out-Null
  if ((Get-CurrentKubeContext) -ne $KubeContext) {
    Write-Host "  could not switch to $KubeContext (does the kind cluster exist?)" -ForegroundColor Red
    exit 1
  }
}
Write-Host "  context: $KubeContext"

# ---- 2. Pods Ready ----------------------------------------------------------------
Write-Step "2/7 Waiting for all pods to be Ready (up to $PodTimeoutSec s; 90-120 s is normal after a reboot)"
$deadline = (Get-Date).AddSeconds($PodTimeoutSec)
$deletedOnce = @{}
$lastMsg = ''
while ($true) {
  $pods = Get-PodStates
  $notReady = @($pods | Where-Object { -not $_.Ready -and -not $_.Terminating })
  if ($pods.Count -gt 0 -and $notReady.Count -eq 0) { Write-Host "  all $($pods.Count) pods Ready"; break }
  # One-time self-heal for the monitoring stack only (e.g. kube-state-metrics
  # crash-looping because it started before the API server was ready).
  foreach ($p in ($notReady | Where-Object { $_.Namespace -eq 'monitoring' -and $_.Reason -eq 'CrashLoopBackOff' })) {
    if (-not $deletedOnce.ContainsKey($p.Name)) {
      Write-Host "  $($p.Name) is in CrashLoopBackOff - deleting it once so its Deployment recreates it" -ForegroundColor Yellow
      & kubectl --context $KubeContext -n monitoring delete pod $p.Name --wait=false | Out-Null
      $deletedOnce[$p.Name] = $true
    }
  }
  $msg = ($notReady | ForEach-Object { "$($_.Namespace)/$($_.Name)$(if ($_.Reason) { " ($($_.Reason))" })" }) -join ', '
  if ($msg -ne $lastMsg) { Write-Host "  waiting: $msg"; $lastMsg = $msg }
  if ((Get-Date) -gt $deadline) {
    Write-Host "  still not Ready after $PodTimeoutSec s: $msg" -ForegroundColor Red
    Write-Host '  Continuing; the checklist at the end will show what is missing.' -ForegroundColor Yellow
    break
  }
  Start-Sleep -Seconds 10
}

# ---- 3. Ollama ---------------------------------------------------------------------
Write-Step "3/7 Warming Ollama ($OllamaModel)"
try {
  $body = @{ model = $OllamaModel; prompt = 'ok'; stream = $false; keep_alive = '6h' } | ConvertTo-Json
  $t0 = Get-Date
  Invoke-RestMethod -Uri "$($Urls.Ollama)/api/generate" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 300 | Out-Null
  Write-Host ("  loaded and kept warm for 6 h ({0:N0} s)" -f ((Get-Date) - $t0).TotalSeconds)
} catch {
  Write-Host "  Ollama not reachable at $($Urls.Ollama) - start the Ollama app; Kira cannot answer without it." -ForegroundColor Red
}

# ---- 4. Kira server and dashboard -------------------------------------------------
Write-Step '4/7 Kira server and dashboard'
Stop-PortOwners 7777 'Kira server'
Stop-PortOwners 5173 'dashboard'
$kiraDir = Join-Path $RepoRoot 'aiops\kira'
$dashDir = Join-Path $RepoRoot 'aiops\dashboard'
Start-Process powershell -WorkingDirectory $kiraDir -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle='Kira server :7777'; npm run server"
Start-Process powershell -WorkingDirectory $dashDir -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle='Dashboard :5173'; npm run dev"
$ok = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  if ((Get-HttpStatus "$($Urls.Kira)/api/healthz" 2) -eq 200 -and (Get-HttpStatus $Urls.Dashboard 2) -eq 200) { $ok = $true; break }
}
if ($ok) { Write-Host '  Kira :7777 and dashboard :5173 are up' } else { Write-Host '  Kira or the dashboard did not come up within 60 s - check their windows' -ForegroundColor Red }

# ---- 5. Restock + traffic -----------------------------------------------------------
Write-Step '5/7 Database schema + restock products'
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot 'scripts\db-migrate.ps1')
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot 'scripts\restock.ps1') | Select-Object -Last 4

Write-Step '6/7 Traffic (Git Bash, never WSL bash)'
foreach ($t in @(Get-TrafficProcesses)) {
  Write-Host "  stopping old traffic.sh pid $($t.ProcessId)$(if ($t.IsWsl) { ' (WSL)' })"
  Stop-Process -Id $t.ProcessId -Force -Confirm:$false -ErrorAction SilentlyContinue
}
if (-not $NoTraffic) {
  $bash = Get-GitBash
  if ($bash) {
    Start-Process powershell -WorkingDirectory $RepoRoot -ArgumentList '-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle='traffic.sh'; & '$bash' scripts/traffic.sh"
    Write-Host "  started: $bash scripts/traffic.sh (own window)"
  } else {
    Write-Host '  Git Bash not found - install Git for Windows, or run scripts/traffic.sh from Git Bash yourself' -ForegroundColor Red
  }
}

# ---- 7. Fault state + browser ------------------------------------------------------
Write-Step '7/7 Fault state and browser tabs'
$fault = Get-ActiveFault
if ($fault.Cluster -ne 'none' -or $fault.Git -ne 'none') {
  Write-Host "  A FAULT IS ARMED (cluster: $($fault.Cluster), git: $($fault.Git)). Disarm it in the dashboard before the demo." -ForegroundColor Yellow
} else { Write-Host '  no fault armed' }
if (-not $NoBrowser) {
  # Arbor is opened LAST so it is the tab in front: the demo starts on Arbor.
  foreach ($u in @($Urls.ArgoCD, $Urls.Grafana, $Urls.Dashboard, $Urls.Storefront)) { Start-Process $u; Start-Sleep -Milliseconds 400 }
  Write-Host '  opened: ArgoCD, Grafana, dashboard, then Arbor (in front)'
}

Write-Host ''
Write-Host ("Startup took {0:N0} s. Final checklist:" -f ((Get-Date) - $started).TotalSeconds) -ForegroundColor Cyan
Start-Sleep -Seconds 5   # let traffic.sh sign in before the check looks for it
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'preflight.ps1')
exit $LASTEXITCODE
