@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Instalando Comprobantes...
echo Instalando la app de Comprobantes, un momento...
if not exist node_modules call npm install --no-audit --no-fund
rem 1) Que arranque sola (escondida) al prender la compu
copy /y "Comprobantes Nayes.vbs" "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Comprobantes Nayes.vbs" >nul
rem 2) Cerrar la version vieja si estaba abierta y prender la nueva, escondida
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3456 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
timeout /t 2 >nul
wscript "%~dp0iniciar-escondido.vbs"
rem 3) Icono "Comprobantes" en el escritorio y en el menu Inicio
set "CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
set "ICONO=%~dp0app\icon.ico"
powershell -NoProfile -Command "$s=New-Object -ComObject WScript.Shell; foreach($d in @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs'))){ $l=$s.CreateShortcut((Join-Path $d 'Comprobantes.lnk')); $l.TargetPath=$env:CHROME; $l.Arguments='--app=http://localhost:3456/ --window-size=1280,860'; $l.IconLocation=$env:ICONO; $l.Description='Comprobantes de pago'; $l.Save() }"
rem Esperar a que el programa este listo (hasta 30 segundos) antes de abrir la ventana
powershell -NoProfile -Command "for($i=0;$i -lt 30;$i++){ try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://localhost:3456/manifest.webmanifest | Out-Null; break } catch { Start-Sleep 1 } }"
start "" "%CHROME%" --app=http://localhost:3456/ --window-size=1280,860
exit
