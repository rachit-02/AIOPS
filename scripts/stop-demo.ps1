<#
.SYNOPSIS
  Stops what start-demo.ps1 started: traffic.sh, the Kira server (:7777) and
  the dashboard (:5173). Leaves Docker, the cluster and Ollama running.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\stop-demo.ps1
#>
. (Join-Path $PSScriptRoot 'lib\DemoCommon.ps1')

Write-Step 'Stopping traffic.sh'
$traffic = @(Get-TrafficProcesses)
if ($traffic.Count -eq 0) { Write-Host '  none running' }
foreach ($t in $traffic) {
  Write-Host "  stopping pid $($t.ProcessId) ($($t.Name))"
  Stop-Process -Id $t.ProcessId -Force -Confirm:$false -ErrorAction SilentlyContinue
}

Write-Step 'Stopping Kira server and dashboard'
Stop-PortOwners 7777 'Kira server'
Stop-PortOwners 5173 'dashboard'

Start-Sleep -Seconds 2
if (@(Get-TrafficProcesses).Count -eq 0) { Add-Check OK 'traffic.sh stopped' } else { Add-Check FAIL 'traffic.sh still running' }
if (@(Get-PortOwners 7777).Count -eq 0) { Add-Check OK 'Kira server stopped' } else { Add-Check FAIL 'something still listens on :7777' }
if (@(Get-PortOwners 5173).Count -eq 0) { Add-Check OK 'dashboard stopped' } else { Add-Check FAIL 'something still listens on :5173' }
$fault = Get-ActiveFault
if ($fault.Cluster -ne 'none') { Add-Check WARN "fault $($fault.Cluster) is still armed" 'disarm it from the dashboard before stopping next time' }
[void](Show-Checklist 'STOP-DEMO')
Write-Host '  Docker, the cluster and Ollama are left running.'
