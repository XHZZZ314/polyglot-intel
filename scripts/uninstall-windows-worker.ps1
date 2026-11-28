<#
.SYNOPSIS
    Uninstall Yudu Windows Worker Task Scheduler tasks and stop Tailscale Serve proxy.
#>
[CmdletBinding()]
param(
    [int]$WorkerPort = 8787,
    [switch]$KeepTailscaleServe
)

$ErrorActionPreference = "Continue"

foreach ($taskName in @("YuduWorkerLogon", "YuduWorkerWatchdog")) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
        Write-Host "[Removed] Scheduled Task: $taskName"
    }
}

# Stop running local uvicorn worker processes bound to the worker port
$procs = Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -match "uvicorn\s+server:app" -and $_.CommandLine -match "$WorkerPort"
}
foreach ($p in $procs) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "[Stopped] Worker PID $($p.ProcessId)"
}

if (-not $KeepTailscaleServe -and (Get-Command tailscale -ErrorAction SilentlyContinue)) {
    & tailscale serve --https=443 off 2>$null | Out-Null
    Write-Host "[Disabled] Tailscale Serve HTTPS proxy"
}
