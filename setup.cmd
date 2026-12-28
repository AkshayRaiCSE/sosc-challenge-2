@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js was not found.
  echo Install the Node.js LTS version from https://nodejs.org/ and run setup.cmd again.
  echo.
  pause
  exit /b 1
)

node "tools\setup.js"
set "RESULT=%ERRORLEVEL%"
echo.
pause
exit /b %RESULT%
