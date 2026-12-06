@echo off
rem Writes a consistent daily copy of the database to BACKUP_DIR (default: backups\app-YYYY-MM-DD.db).
rem Keeps the newest 30 copies. Schedule it daily with Windows Task Scheduler (see README.md).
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
if not defined DB_PATH set "DB_PATH=data/app.db"
if not defined BACKUP_DIR set "BACKUP_DIR=backups"

node scripts\backup.js
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo [ERROR] Backup failed with code %EXIT_CODE%.
  pause
)
exit /b %EXIT_CODE%

:load_secret
rem Same secret file as start.cmd. A backup does not need the secret itself, but loadConfig() requires it.
if exist "data\.secret" for %%A in ("data\.secret") do if %%~zA LSS 32 del /q "data\.secret"
if not exist "data\.secret" node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > "data\.secret"
set /p SESSION_SECRET=<"data\.secret"
exit /b 0
