@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules call npm install
echo Escribi /id en cada tema del grupo de Telegram (tenes 60 segundos)...
call npm run temas
pause
