$ErrorActionPreference = 'SilentlyContinue'
$appDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$openHud = Join-Path $appDir 'open-hud.ps1'
$openVoice = Join-Path $appDir 'open-monkeys-voice.ps1'

# Single-instance guard
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\SCTelemetryHUDWatcher", [ref]$createdNew)
if (-not $createdNew) { exit 0 }

$wasRunning = $false
try {
    while ($true) {
        $sc = Get-Process -Name "StarCitizen" -ErrorAction SilentlyContinue
        $isRunning = ($null -ne $sc)
        if ($isRunning -and -not $wasRunning) {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $openHud
            Start-Sleep -Seconds 1
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $openVoice
            $wasRunning = $true
        } elseif (-not $isRunning -and $wasRunning) {
            $wasRunning = $false
        }
        Start-Sleep -Seconds 4
    }
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
