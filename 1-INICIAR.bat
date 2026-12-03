@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Falta instalar Node.js. Se abre la pagina: elegi la version LTS. & start https://nodejs.org & pause & exit /b)
if not exist node_modules (echo Instalando por unica vez, espera... & call npm install)
if not exist .env copy .env.example .env >nul
if not exist cuentas.json copy cuentas.example.json cuentas.json >nul
call npm start
pause
