<#
.SYNOPSIS
    Install and verify the Yudu (Polyglot Intel) pure-CPU Windows Worker daemon + Tailscale Serve (tailnet-only HTTPS).
.DESCRIPTION
    1. Ensures a launcher script exists under %LOCALAPPDATA%\yudu\run-worker-watchdog.ps1.
    2. Registers two Windows Task Scheduler jobs for the current user (no Admin UAC required):
       - YuduWorkerLogon: starts Worker automatically on user logon.
       - YuduWorkerWatchdog: checks every 5 minutes (MultipleInstances=IgnoreNew) and restarts Worker if down.
    3. Enables `tailscale serve --bg http://127.0.0.1:8787` (private Tailnet HTTPS ONLY — NEVER Tailscale Funnel).
    4. Updates NODE_PRIORITY=20, ENABLE_BACKGROUND_SCHEDULER=true, TAILSCALE_URL in .env cleanly.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [int]$WorkerPort = 8787,
    [int]$NodePriority = 20,
    [switch]$SkipTailscale
)

$ErrorActionPreference = "Stop"

if (-not $RepoRoot) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $RepoRoot = (Resolve-Path (Join-Path $scriptDir "..")).Path
}

$WorkerDir = Join-Path $RepoRoot "services\worker"
$VenvPython = Join-Path $WorkerDir ".venv\Scripts\python.exe"
$EnvFile = Join-Path $RepoRoot ".env"
$LocalYuduDir = Join-Path $env:LOCALAPPDATA "yudu"
$LogDir = Join-Path $LocalYuduDir "logs"
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

if (-not (Test-Path $VenvPython)) {
    throw "Python 3.13 venv not found at $VenvPython. Run worker setup first."
}

# 1. Resolve Tailscale MagicDNS HTTPS URL (never Funnel) with bounded timeout
$TailscaleUrl = ""
if (-not $SkipTailscale) {
    $tsCmd = Get-Command tailscale -ErrorAction SilentlyContinue
    if ($tsCmd) {
        try {
            $statusJson = & tailscale status --json | ConvertFrom-Json
            $dnsName = ($statusJson.Self.DNSName).TrimEnd(".")
            if ($dnsName) {
                $TailscaleUrl = "https://$dnsName"
                Write-Host "[Tailscale] Configuring tailnet-only HTTPS serve -> http://127.0.0.1:$WorkerPort ..."
                $tsOut = Join-Path $LogDir "tailscale_serve.out.log"
                $tsErr = Join-Path $LogDir "tailscale_serve.err.log"
                $tsProc = Start-Process -FilePath $tsCmd.Source `
                    -ArgumentList "serve","--bg","http://127.0.0.1:$WorkerPort" `
                    -NoNewWindow -PassThru `
                    -RedirectStandardOutput $tsOut `
                    -RedirectStandardError $tsErr
                if (-not $tsProc.WaitForExit(10000)) {
                    Stop-Process -Id $tsProc.Id -Force -ErrorAction SilentlyContinue
                    Write-Warning "tailscale serve waited >10s (likely awaiting one-time Serve activation in Tailscale Admin Console)."
                }
                if (Test-Path $tsOut) { Get-Content $tsOut | ForEach-Object { Write-Host "[Tailscale] $_" } }
                if (Test-Path $tsErr) { Get-Content $tsErr | ForEach-Object { Write-Warning "[Tailscale] $_" } }
            }
        } catch {
            Write-Warning "Tailscale status/serve check failed: $_"
        }
    } else {
        Write-Warning "tailscale CLI not found in PATH; skipping Tailscale Serve configuration."
    }
}

# 2. Helper to upsert non-secret keys in .env without echoing sensitive keys
function Set-EnvKey {
    param([string]$Path, [string]$Key, [string]$Value)
    if (-not (Test-Path $Path)) { return }
    $lines = Get-Content -Path $Path -Encoding UTF8
    $found = $false
    $updated = foreach ($line in $lines) {
        if ($line -match "^\s*$([regex]::Escape($Key))\s*=") {
            $found = $true
            "$Key=$Value"
        } else {
            $line
        }
    }
    if (-not $found) {
        $updated = @($updated) + "$Key=$Value"
    }
    Set-Content -Path $Path -Value $updated -Encoding UTF8
}

if (Test-Path $EnvFile) {
    Set-EnvKey -Path $EnvFile -Key "ENABLE_BACKGROUND_SCHEDULER" -Value "true"
    Set-EnvKey -Path $EnvFile -Key "NODE_PRIORITY" -Value "$NodePriority"
    Set-EnvKey -Path $EnvFile -Key "SCHEDULE_TIMEZONE" -Value "Asia/Shanghai"
    if ($TailscaleUrl) {
        Set-EnvKey -Path $EnvFile -Key "TAILSCALE_URL" -Value $TailscaleUrl
    }
}

# 3. Write self-healing watchdog launcher script
$WatchdogScript = Join-Path $LocalYuduDir "run-worker-watchdog.ps1"
$watchdogContent = @"
`$ErrorActionPreference = 'Stop'
# Guard 1: Never spawn a duplicate uvicorn if port $WorkerPort is already bound
`$existingListener = Get-NetTCPConnection -LocalPort $WorkerPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if (`$existingListener) { exit 0 }
# Guard 2: Fast health check
`$healthUrl = 'http://127.0.0.1:$WorkerPort/health'
try {
    `$resp = Invoke-WebRequest -Uri `$healthUrl -UseBasicParsing -TimeoutSec 3
    if (`$resp.StatusCode -eq 200) { exit 0 }
} catch {
    # Worker not responding -> start fresh instance
}
`$stdoutLog = Join-Path '$LogDir' 'worker.stdout.log'
`$stderrLog = Join-Path '$LogDir' 'worker.stderr.log'
Start-Process -FilePath '$VenvPython' ``
    -ArgumentList '-m','uvicorn','server:app','--host','127.0.0.1','--port','$WorkerPort' ``
    -WorkingDirectory '$WorkerDir' ``
    -WindowStyle Hidden ``
    -RedirectStandardOutput `$stdoutLog ``
    -RedirectStandardError `$stderrLog
"@
Set-Content -Path $WatchdogScript -Value $watchdogContent -Encoding UTF8

# 4. Register Windows Task Scheduler logon + 5-min IgnoreNew watchdog
$action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$WatchdogScript`""
$settings = New-ScheduledTaskSettingsSet `
    -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 2)

$triggerLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName "YuduWorkerLogon" `
    -Action $action -Trigger $triggerLogon -Settings $settings -Force | Out-Null

$triggerRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 5) `
    -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName "YuduWorkerWatchdog" `
    -Action $action -Trigger $triggerRepeat -Settings $settings -Force | Out-Null

# 5. Start Worker immediately and verify local + Tailscale health
& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $WatchdogScript

$healthy = $false
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 1
    try {
        $r = Invoke-RestMethod -Uri "http://127.0.0.1:$WorkerPort/health" -TimeoutSec 2
        if ($r.status -eq "ok") {
            $healthy = $true
            Write-Host "[OK] Local Worker healthy at http://127.0.0.1:$WorkerPort/health (mode=$($r.mode))"
            break
        }
    } catch { }
}
if (-not $healthy) {
    Write-Warning "Worker did not respond within 15s. Check logs in $LogDir"
}

if ($TailscaleUrl) {
    try {
        $tr = Invoke-RestMethod -Uri "$TailscaleUrl/health" -TimeoutSec 5
        Write-Host "[OK] Tailscale HTTPS Serve healthy at $TailscaleUrl/health (mode=$($tr.mode))"
    } catch {
        Write-Warning "Tailscale HTTPS health probe failed for $TailscaleUrl/health: $_"
    }
}
