@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist data\programa.pid (echo El programa no estaba abierto. & pause & exit /b)
set /p PID=<data\programa.pid
taskkill /PID %PID% /F >nul 2>nul && echo Programa detenido. || echo El programa no estaba abierto.
del data\programa.pid >nul 2>nul
pause
