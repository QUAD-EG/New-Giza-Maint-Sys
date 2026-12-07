@echo off
rem Starts the internal test server: node src\server.js (stdlib only, no PowerShell).
rem Optional env vars: PORT (default 3000), HOST (default 127.0.0.1).
rem This file does not read .env. Set variables in the shell before running it.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [start] Node.js was not found on PATH. Install Node.js 22 ^(see .nvmrc^) and run again.
  exit /b 1
)

echo [start] Node version:
node --version
echo [start] When "Listening on" appears, open http://127.0.0.1:3000/ ^(or your PORT^).
echo [start] Stop the server with Ctrl+C.
node src\server.js
exit /b %errorlevel%
