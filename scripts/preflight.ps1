<#
.SYNOPSIS
  Read-only health check of the whole demo setup. Green/red checklist.
  Safe to run at any time - it changes nothing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\preflight.ps1
  Exit code 0 = all green (warnings allowed), 1 = something failed.
#>
param([switch]$Quiet)
. (Join-Path $PSScriptRoot 'lib\DemoCommon.ps1')

Write-Step 'Docker and Kubernetes'
if (Test-DockerRunning) { Add-Check OK 'Docker Desktop running' } else { Add-Check FAIL 'Docker Desktop running' 'start Docker Desktop' }
$ctx = Get-CurrentKubeContext
if ($ctx -eq $KubeContext) { Add-Check OK "kubectl context $KubeContext" } else { Add-Check FAIL 'kubectl context' "is '$ctx' - run: kubectl config use-context $KubeContext" }
if (Test-DockerDesktopKubernetesEnabled) {
  Add-Check WARN "Docker Desktop's built-in Kubernetes is ENABLED" 'disable it (Settings > Kubernetes): it takes over the kubectl context'
} else { Add-Check OK "Docker Desktop's built-in Kubernetes disabled" }

$pods = Get-PodStates
if ($pods.Count -eq 0) {
  Add-Check FAIL 'cluster pods' 'no pods visible - is the kind cluster running?'
} else {
  $notReady = @($pods | Where-Object { -not $_.Ready -and -not $_.Terminating })
  if ($notReady.Count -eq 0) { Add-Check OK "all $($pods.Count) pods Ready" }
  else { Add-Check FAIL "$($notReady.Count) pod(s) not Ready" (($notReady | ForEach-Object { "$($_.Namespace)/$($_.Name) $($_.Reason)" }) -join '; ') }
}
$app = Invoke-Kubectl -n argocd get application aiops-dev -o 'jsonpath={.status.sync.status}/{.status.health.status}'
if ($app -eq 'Synced/Healthy') { Add-Check OK 'ArgoCD aiops-dev Synced/Healthy' } else { Add-Check WARN 'ArgoCD aiops-dev' "status '$app'" }

$fault = Get-ActiveFault
if ($fault.Cluster -eq 'none' -and $fault.Git -eq 'none') { Add-Check OK 'no fault armed (cluster and Git)' }
else { Add-Check WARN 'a fault is armed' "cluster: $($fault.Cluster), git: $($fault.Git) - disarm from the dashboard unless intended" }

Write-Step 'Surfaces'
foreach ($name in @('Storefront', 'ArgoCD', 'Prometheus', 'Loki')) {
  $u = $Urls[$name]
  $probe = $u
  if ($name -eq 'Storefront') { $probe = "$u/health" }
  if ($name -eq 'Prometheus') { $probe = "$u/-/ready" }
  if ($name -eq 'Loki') { $probe = "$u/ready" }
  if ($name -eq 'ArgoCD') { $probe = "$u/healthz" }
  $code = Get-HttpStatus $probe
  if ($code -eq 200) { Add-Check OK "$name $u" } else { Add-Check FAIL "$name $u" "HTTP $code" }
}
$g = Get-HttpStatus 'http://localhost:3031/api/health'
if ($g -eq 200) { Add-Check OK 'Grafana http://localhost:3031' } else { Add-Check WARN 'Grafana http://localhost:3031' "HTTP $g (Grafana is the slow starter)" }

Write-Step 'Kira, Ollama, dashboard, traffic'
try {
  $tags = Invoke-RestMethod -Uri "$($Urls.Ollama)/api/tags" -TimeoutSec 5
  if (@($tags.models | Where-Object { $_.name -eq $OllamaModel }).Count -gt 0) { Add-Check OK "Ollama has $OllamaModel" }
  else { Add-Check FAIL "Ollama model $OllamaModel" 'not pulled' }
  $ps = Invoke-RestMethod -Uri "$($Urls.Ollama)/api/ps" -TimeoutSec 5
  if (@($ps.models | Where-Object { $_.name -eq $OllamaModel }).Count -gt 0) { Add-Check OK "$OllamaModel loaded (warm)" }
  else { Add-Check WARN "$OllamaModel not loaded" 'first Kira answer will be slow - run start-demo.ps1 (warms it)' }
} catch { Add-Check FAIL 'Ollama http://localhost:11434' 'not reachable - start Ollama' }
if ((Get-HttpStatus "$($Urls.Kira)/api/healthz") -eq 200) {
  Add-Check OK 'Kira server :7777'
  if ((Get-HttpStatus "$($Urls.Kira)/api/faults") -eq 200) { Add-Check OK 'Kira fault API' } else { Add-Check FAIL 'Kira fault API' 'old Kira code - restart the Kira server' }
} else { Add-Check FAIL 'Kira server :7777' 'not running - start-demo.ps1 starts it' }
if ((Get-HttpStatus $Urls.Dashboard) -eq 200) { Add-Check OK 'Dashboard :5173' } else { Add-Check FAIL 'Dashboard :5173' 'not running - start-demo.ps1 starts it' }

$traffic = @(Get-TrafficProcesses)
$wsl = @($traffic | Where-Object { $_.IsWsl })
$gitBashCopies = @($traffic | Where-Object { -not $_.IsWsl -and $_.Name -eq 'bash.exe' })
if ($wsl.Count -gt 0) { Add-Check WARN 'traffic.sh running under WSL bash' 'stop it; run from Git Bash (start-demo.ps1 does this)' }
if ($traffic.Count -eq 0) { Add-Check WARN 'traffic.sh not running' 'charts will be empty' }
elseif ($gitBashCopies.Count -ge 1) { Add-Check OK 'traffic.sh running (Git Bash)' "$($traffic.Count) process(es)" }

try {
  $products = Invoke-RestMethod -Uri "$($Urls.Storefront)/api/products" -TimeoutSec 5
  $inStock = @($products | Where-Object { $_.stock -gt 0 }).Count
  if ($inStock -eq @($products).Count) { Add-Check OK "all $inStock products in stock" }
  elseif ($inStock -gt 0) { Add-Check WARN "$inStock of $(@($products).Count) products in stock" 'run scripts\restock.ps1' }
  else { Add-Check FAIL 'no products in stock' 'run scripts\restock.ps1' }
} catch { Add-Check FAIL 'product API' 'not reachable' }
# Read-only probe (SELECT) - see scripts\db-migrate.ps1.
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot 'scripts\db-migrate.ps1') -Check | Out-Null
if ($LASTEXITCODE -eq 0) { Add-Check OK 'database schema current (Arbor+)' }
else { Add-Check FAIL 'database schema out of date' 'run scripts\db-migrate.ps1 (start-demo.ps1 does it)' }

Write-Step 'Resources and Git'
$mem = Get-KindMemoryGiB
if ($mem -gt 0) {
  if ($mem -lt 6.0) { Add-Check OK "kind nodes use $mem GiB of the 8 GB Docker VM" }
  else { Add-Check WARN "kind nodes use $mem GiB" 'close to the 8 GB Docker VM - close other containers' }
}
Push-Location $RepoRoot
$branch = (& git rev-parse --abbrev-ref HEAD).Trim()
$dirty = @(& git status --porcelain).Count
Pop-Location
if ($branch -eq 'main') { Add-Check OK 'Git on main' } else { Add-Check WARN "Git on branch '$branch'" 'fault arming is refused off main: switch to main for the demo' }
if ($dirty -gt 0) { Add-Check WARN "$dirty uncommitted change(s) in the repo" }

$failed = Show-Checklist 'PREFLIGHT'
if ($failed -gt 0) { exit 1 } else { exit 0 }
