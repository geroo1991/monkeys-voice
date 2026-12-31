param(
    [switch]$Demo
)

$ErrorActionPreference = 'SilentlyContinue'
$appDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$profileDir = Join-Path $appDir 'browser_profile'
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

# 1. Locate Node.js (Elgato Stream Deck bundled Node 24 or PATH)
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) {
    $nodeExe = (Get-ChildItem "$env:APPDATA\Elgato\StreamDeck\NodeJS" -Filter "node.exe" -Recurse -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1).FullName
}
if (-not $nodeExe) { exit 1 }

# 2. Start server.js if port 2945 is not already responding
$alive = $false
try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:2945/health" -TimeoutSec 1 -UseBasicParsing
    if ($r.StatusCode -eq 200) { $alive = $true }
} catch {}

if (-not $alive) {
    Start-Process -FilePath $nodeExe -ArgumentList "`"$(Join-Path $appDir 'server.js')`"" -WindowStyle Hidden
    Start-Sleep -Milliseconds 900
}

# 3. Find second monitor bounds (fallback to primary)
Add-Type -AssemblyName System.Windows.Forms
$target = [System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1
if (-not $target) { $target = [System.Windows.Forms.Screen]::PrimaryScreen }
$x = $target.Bounds.X
$y = $target.Bounds.Y
$w = $target.Bounds.Width
$h = $target.Bounds.Height

# 4. Open clean dedicated app window directly on second monitor
$url = if ($Demo) { "http://127.0.0.1:2945/?demo=1" } else { "http://127.0.0.1:2945/" }
$browser = "C:\Program Files\Google\Chrome\Application\chrome.exe"
if (-not (Test-Path $browser)) { $browser = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" }

if (Test-Path $browser) {
    $argLine = "--app=$url --user-data-dir=`"$profileDir`" --window-position=$x,$y --window-size=$w,$h --no-first-run --no-default-browser-check"
    Start-Process -FilePath $browser -ArgumentList $argLine
}
