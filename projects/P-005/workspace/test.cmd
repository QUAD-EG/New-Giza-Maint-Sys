@echo off
rem Runs the test suite through npm test (see package.json). Stdlib node:test only, no PowerShell.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [test] Node.js was not found on PATH. Install Node.js 22 ^(see .nvmrc^) and run again.
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo [test] npm was not found on PATH. It is installed together with Node.js 22.
  exit /b 1
)

echo [test] Node version:
node --version
call npm test
exit /b %errorlevel%
