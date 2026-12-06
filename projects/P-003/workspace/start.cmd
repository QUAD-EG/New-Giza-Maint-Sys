@echo off
rem Starts the Halaqa Tracker server on Windows. Double-click it or run it from cmd.
rem If SESSION_SECRET is not set, a random one is created once in data\.secret (gitignored).
setlocal EnableExtensions
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH. Install Node.js 22.13 or newer from nodejs.org, then run this file again.
  pause
  exit /b 1
)

if not exist "data" mkdir "data"

if not defined SESSION_SECRET call :load_secret
if not defined SESSION_SECRET (
  echo [ERROR] Could not create or read data\.secret
  pause
  exit /b 1
)

if not defined PORT set "PORT=3000"
if not defined DB_PATH set "DB_PATH=data/app.db"
if not defined COOKIE_SECURE set "COOKIE_SECURE=0"
if not defined TZ_NAME set "TZ_NAME=Africa/Cairo"
if not defined BACKUP_DIR set "BACKUP_DIR=backups"

echo Starting on http://localhost:%PORT%  ^(press Ctrl+C to stop^)
node server\index.js
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo [ERROR] Server stopped with code %EXIT_CODE%.
  pause
)
exit /b %EXIT_CODE%

:load_secret
rem Create data\.secret with 32 random bytes (64 hex chars) on first run; recreate it if it is too short.
if exist "data\.secret" for %%A in ("data\.secret") do if %%~zA LSS 32 del /q "data\.secret"
if not exist "data\.secret" node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > "data\.secret"
set /p SESSION_SECRET=<"data\.secret"
exit /b 0
