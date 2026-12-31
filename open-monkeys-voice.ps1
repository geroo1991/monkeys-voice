$ErrorActionPreference = 'SilentlyContinue'
$appDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$profileDir = Join-Path $appDir 'voice_profile'
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

# Locate Node.js (PATH, Stream Deck bundled Node, or Program Files)
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) {
    $nodeExe = (Get-ChildItem "$env:APPDATA\Elgato\StreamDeck\NodeJS" -Filter "node.exe" -Recurse -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1).FullName
}
if (-not $nodeExe -and (Test-Path "C:\Program Files\nodejs\node.exe")) {
    $nodeExe = "C:\Program Files\nodejs\node.exe"
}
if (-not $nodeExe) { exit 1 }

# Start server.js if port 2945 is not responding
$alive = $false
try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:2945/health" -TimeoutSec 1 -UseBasicParsing
    if ($r.StatusCode -eq 200) { $alive = $true }
} catch {}

if (-not $alive) {
    Start-Process -FilePath $nodeExe -ArgumentList "`"$(Join-Path $appDir 'server.js')`"" -WindowStyle Hidden
    Start-Sleep -Milliseconds 1000
}

# Position cleanly on second monitor (or centered on primary)
Add-Type -AssemblyName System.Windows.Forms
$target = [System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1
if (-not $target) { $target = [System.Windows.Forms.Screen]::PrimaryScreen }
$x = $target.Bounds.X + 40
$y = $target.Bounds.Y + 40

$browser = "C:\Program Files\Google\Chrome\Application\chrome.exe"
if (-not (Test-Path $browser)) { $browser = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" }
if (Test-Path $browser) {
    $argLine = "--app=http://127.0.0.1:2945/voice --user-data-dir=`"$profileDir`" --window-position=$x,$y --window-size=820,660 --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check"
    Start-Process -FilePath $browser -ArgumentList $argLine
}
