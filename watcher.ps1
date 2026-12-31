$ErrorActionPreference = 'SilentlyContinue'
$appDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$openVoice = Join-Path $appDir 'open-monkeys-voice.ps1'

function Stop-MonkeysVoice {
    param([string]$Dir)
    $voiceProfile = Join-Path $Dir 'voice_profile'
    $hudProfile = Join-Path $Dir 'browser_profile'
    $serverJs = Join-Path $Dir 'server.js'

    # 1. Close dedicated Chrome/Edge app windows gracefully so profile prefs stay intact
    $browserProcs = @(Get-CimInstance Win32_Process | Where-Object {
        ($_.Name -eq 'chrome.exe' -or $_.Name -eq 'msedge.exe') -and
        ($_.CommandLine -like "*$voiceProfile*" -or $_.CommandLine -like "*$hudProfile*")
    })
    foreach ($bp in $browserProcs) {
        $p = Get-Process -Id $bp.ProcessId -ErrorAction SilentlyContinue
        if ($p -and $p.MainWindowHandle -ne 0) {
            $null = $p.CloseMainWindow()
        }
    }
    if ($browserProcs.Count -gt 0) {
        Start-Sleep -Milliseconds 1500
        $remaining = @(Get-CimInstance Win32_Process | Where-Object {
            ($_.Name -eq 'chrome.exe' -or $_.Name -eq 'msedge.exe') -and
            ($_.CommandLine -like "*$voiceProfile*" -or $_.CommandLine -like "*$hudProfile*")
        })
        foreach ($bp in $remaining) {
            Stop-Process -Id $bp.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }

    # 2. Stop local server.js and its child helper processes (e.g. key-sender / ffmpeg)
    $serverProcs = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'node.exe' -and $_.CommandLine -like "*$serverJs*"
    })
    foreach ($sp in $serverProcs) {
        $children = @(Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $sp.ProcessId })
        foreach ($ch in $children) {
            Stop-Process -Id $ch.ProcessId -Force -ErrorAction SilentlyContinue
        }
        Stop-Process -Id $sp.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

# Single-instance guard
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\SCTelemetryHUDWatcher", [ref]$createdNew)
if (-not $createdNew) { exit 0 }

$wasRunning = ($null -ne (Get-Process -Name "StarCitizen" -ErrorAction SilentlyContinue))
try {
    while ($true) {
        $sc = Get-Process -Name "StarCitizen" -ErrorAction SilentlyContinue
        $isRunning = ($null -ne $sc)
        if ($isRunning -and -not $wasRunning) {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $openVoice
            $wasRunning = $true
        } elseif (-not $isRunning -and $wasRunning) {
            Stop-MonkeysVoice -Dir $appDir
            $wasRunning = $false
        }
        Start-Sleep -Seconds 4
    }
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
