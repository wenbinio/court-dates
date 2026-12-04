@echo off
rem Starts the Court Dates demo on this computer and opens it in the browser.
rem Close this window to stop the demo.
title Court Dates demo
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

echo Starting the Court Dates demo at http://localhost:3000
echo Close this window to stop it.
echo.
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"
node server\index.js
pause
