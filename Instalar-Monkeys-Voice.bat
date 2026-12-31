@echo off
title Instalar Monkeys Voice (Star Citizen)
echo ======================================================
echo     MONKEYS VOICE - Instalador Portable (ES / EN)
echo ======================================================
echo.
set "APPDIR=%~dp0"
if "%APPDIR:~-1%"=="\" set "APPDIR=%APPDIR:~0,-1%"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$appDir = '%APPDIR%';" ^
  "$node = (Get-Command node -ErrorAction SilentlyContinue).Source;" ^
  "if (-not $node) { $node = (Get-ChildItem \"$env:APPDATA\Elgato\StreamDeck\NodeJS\" -Filter 'node.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1).FullName };" ^
  "if (-not $node -and (Test-Path 'C:\Program Files\nodejs\node.exe')) { $node = 'C:\Program Files\nodejs\node.exe' };" ^
  "if (-not $node) { Write-Host '[!] No se detecto Node.js. Descargalo gratis en https://nodejs.org (version LTS) y vuelve a ejecutar este instalador.' -ForegroundColor Yellow; Start-Process 'https://nodejs.org/'; exit 1 };" ^
  "$wsh = New-Object -ComObject WScript.Shell;" ^
  "$desk = [Environment]::GetFolderPath('Desktop');" ^
  "$ico = Join-Path $appDir 'monkeys-voice.ico';" ^
  "$s1 = $wsh.CreateShortcut((Join-Path $desk 'Monkeys Voice.lnk')); $s1.TargetPath = 'powershell.exe'; $s1.Arguments = \"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `\"$(Join-Path $appDir 'open-monkeys-voice.ps1')`\"\"; $s1.WorkingDirectory = $appDir; if (Test-Path $ico) { $s1.IconLocation = $ico }; $s1.Save();" ^
  "$sHud = $wsh.CreateShortcut((Join-Path $desk 'SC Telemetry HUD.lnk')); $sHud.TargetPath = 'powershell.exe'; $sHud.Arguments = \"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `\"$(Join-Path $appDir 'open-hud.ps1')`\"\"; $sHud.WorkingDirectory = $appDir; if (Test-Path $ico) { $sHud.IconLocation = $ico }; $sHud.Save();" ^
  "$s2 = $wsh.CreateShortcut(\"$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\MonkeysVoice-AutoStart.lnk\"); $s2.TargetPath = 'wscript.exe'; $s2.Arguments = \"`\"$(Join-Path $appDir 'start-watcher.vbs')`\"\"; $s2.WorkingDirectory = $appDir; $s2.Save();" ^
  "Start-Process 'wscript.exe' -ArgumentList \"`\"$(Join-Path $appDir 'start-watcher.vbs')`\"\";" ^
  "& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $appDir 'open-monkeys-voice.ps1');" ^
  "Write-Host '[OK] Monkeys Voice instalado, con acceso directo en Escritorio e inicio automatico con Star Citizen!' -ForegroundColor Green;"

echo.
pause
