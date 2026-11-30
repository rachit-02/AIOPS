# Shared helpers for start-demo.ps1, stop-demo.ps1 and preflight.ps1.
# Windows PowerShell 5.1 compatible (no ?? / ?. / ternary).

$script:RepoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$script:KubeContext = 'kind-aiops-local'
$script:Namespace  = 'aiops-dev'
$script:Urls = [ordered]@{
  Storefront = 'http://localhost:8090'
  ArgoCD     = 'http://localhost:8091'
  Grafana    = 'http://localhost:3031/d/aiops-three-signals'
  Prometheus = 'http://localhost:9091'
  Loki       = 'http://localhost:3100'
  Kira       = 'http://localhost:7777'
  Dashboard  = 'http://localhost:5173'
  Ollama     = 'http://localhost:11434'
}
$script:OllamaModel = 'qwen2.5:7b'
$script:Checks = New-Object System.Collections.ArrayList

function Write-Step([string]$text) {
  Write-Host ''
  Write-Host "== $text" -ForegroundColor Cyan
}

# Record and print one check. Status: OK | WARN | FAIL.
function Add-Check([string]$status, [string]$label, [string]$detail = '') {
  [void]$script:Checks.Add([pscustomobject]@{ Status = $status; Label = $label; Detail = $detail })
  $color = 'Green'
  if ($status -eq 'WARN') { $color = 'Yellow' }
  if ($status -eq 'FAIL') { $color = 'Red' }
  $line = '  [{0,-4}] {1}' -f $status, $label
  if ($detail) { $line = "$line - $detail" }
  Write-Host $line -ForegroundColor $color
}

function Show-Checklist([string]$title) {
  Write-Host ''
  Write-Host "==== $title ====" -ForegroundColor Cyan
  foreach ($c in $script:Checks) {
    $color = 'Green'
    if ($c.Status -eq 'WARN') { $color = 'Yellow' }
    if ($c.Status -eq 'FAIL') { $color = 'Red' }
    $line = '  [{0,-4}] {1}' -f $c.Status, $c.Label
    if ($c.Detail) { $line = "$line - $($c.Detail)" }
    Write-Host $line -ForegroundColor $color
  }
  $fails = @($script:Checks | Where-Object { $_.Status -eq 'FAIL' }).Count
  $warns = @($script:Checks | Where-Object { $_.Status -eq 'WARN' }).Count
  Write-Host ''
  if ($fails -eq 0) {
    Write-Host "  ALL GREEN ($warns warning(s))" -ForegroundColor Green
  } else {
    Write-Host "  $fails FAILED, $warns warning(s)" -ForegroundColor Red
  }
  return $fails
}

# HTTP status code, or 0 if unreachable.
function Get-HttpStatus([string]$url, [int]$timeoutSec = 5) {
  try {
    $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec $timeoutSec -ErrorAction Stop
    return [int]$r.StatusCode
  } catch {
    if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
    return 0
  }
}

# A SIMPLE function on purpose (no param block): an advanced function would
# treat kubectl's "-o" as an ambiguous PowerShell common parameter.
function Invoke-Kubectl {
  $out = & kubectl --context $script:KubeContext --request-timeout=15s @args 2>$null
  return ($out -join "`n")
}

function Test-DockerRunning {
  & docker info *> $null
  return ($LASTEXITCODE -eq 0)
}

function Get-CurrentKubeContext {
  $ctx = & kubectl config current-context 2>$null
  return ($ctx -join '').Trim()
}

# Docker Desktop's own Kubernetes takes over the kubectl context when enabled.
function Test-DockerDesktopKubernetesEnabled {
  foreach ($p in @("$env:APPDATA\Docker\settings-store.json", "$env:APPDATA\Docker\settings.json")) {
    if (Test-Path $p) {
      try {
        $j = Get-Content $p -Raw | ConvertFrom-Json
        if ($j.KubernetesEnabled -eq $true -or $j.kubernetesEnabled -eq $true) { return $true }
      } catch { }
    }
  }
  return $false
}

# All pods: namespace, name, ready, phase, reason (waiting reason or last termination).
function Get-PodStates {
  $json = Invoke-Kubectl get pods -A -o json
  if (-not $json) { return @() }
  $items = ($json | ConvertFrom-Json).items
  $list = @()
  foreach ($p in $items) {
    if ($p.status.phase -eq 'Succeeded') { continue }
    $statuses = @($p.status.containerStatuses)
    $ready = ($statuses.Count -gt 0) -and (@($statuses | Where-Object { -not $_.ready }).Count -eq 0)
    $reason = ''
    foreach ($cs in $statuses) {
      if ($cs.state.waiting) { $reason = $cs.state.waiting.reason }
    }
    $restarts = 0
    foreach ($cs in $statuses) { $restarts += [int]$cs.restartCount }
    $list += [pscustomobject]@{
      Namespace = $p.metadata.namespace; Name = $p.metadata.name; Ready = $ready
      Phase = $p.status.phase; Reason = $reason; Restarts = $restarts
      Terminating = [bool]$p.metadata.deletionTimestamp
    }
  }
  return $list
}

# Which fault the cluster and Git say is armed.
function Get-ActiveFault {
  $cluster = Invoke-Kubectl get namespace $script:Namespace -o 'jsonpath={.metadata.annotations.aiops\.dev/active-fault}'
  if (-not $cluster) { $cluster = 'none' }
  $git = 'unknown'
  $file = Join-Path $script:RepoRoot 'infra\k8s\overlays\dev\fault.yaml'
  if (Test-Path $file) {
    $m = Select-String -Path $file -Pattern 'aiops\.dev/active-fault:\s*"?([A-Za-z0-9]+)' | Select-Object -First 1
    if ($m) { $git = $m.Matches[0].Groups[1].Value } else { $git = 'none' }
  }
  return [pscustomobject]@{ Cluster = $cluster.Trim(); Git = $git }
}

# Running traffic.sh copies; flags WSL ones (C:\Windows\System32\bash.exe / wsl.exe).
function Get-TrafficProcesses {
  $procs = Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -and $_.CommandLine -match 'traffic\.sh' -and $_.CommandLine -notmatch 'Get-CimInstance'
  }
  foreach ($p in $procs) {
    [pscustomobject]@{
      ProcessId = $p.ProcessId; Name = $p.Name
      IsWsl = ($p.Name -eq 'wsl.exe' -or $p.CommandLine -match 'System32\\bash\.exe')
      CommandLine = $p.CommandLine
    }
  }
}

function Get-GitBash {
  $git = (Get-Command git -ErrorAction SilentlyContinue)
  if ($git) {
    $candidate = Join-Path (Split-Path (Split-Path $git.Source)) 'bin\bash.exe'
    if (Test-Path $candidate) { return $candidate }
  }
  foreach ($p in @('C:\Program Files\Git\bin\bash.exe', 'C:\Program Files (x86)\Git\bin\bash.exe')) {
    if (Test-Path $p) { return $p }
  }
  return $null
}

# Process ids listening on a TCP port.
function Get-PortOwners([int]$port) {
  $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  return @($conns | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -gt 0 })
}

function Stop-PortOwners([int]$port, [string]$what) {
  foreach ($procId in (Get-PortOwners $port)) {
    $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if ($p) {
      Write-Host "  stopping stale $what on :$port (pid $procId, $($p.ProcessName))"
      Stop-Process -Id $procId -Force -Confirm:$false -ErrorAction SilentlyContinue
    }
  }
}

# Docker VM memory used by the kind nodes, in GiB (sum of `docker stats`).
function Get-KindMemoryGiB {
  $lines = & docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' 2>$null | Where-Object { $_ -match 'aiops-local' }
  $total = 0.0
  foreach ($l in $lines) {
    if ($l -match '\s([\d\.]+)(GiB|MiB)\s*/') {
      $v = [double]$Matches[1]
      if ($Matches[2] -eq 'MiB') { $v = $v / 1024 }
      $total += $v
    }
  }
  return [math]::Round($total, 2)
}
