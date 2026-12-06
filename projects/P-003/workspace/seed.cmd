@echo off
rem Creates the first director account. Safe to run again: it does nothing if the user exists.
rem Credentials are read from environment variables, never from this file. Run it from a cmd window:
rem   set SEED_DIRECTOR_USER=your_username
rem   set SEED_DIRECTOR_PASSWORD=at_least_10_characters
rem   seed.cmd
setlocal EnableExtensions
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH. Install Node.js 22.13 or newer from nodejs.org, then run this file again.
  pause
  exit /b 1
)

if not defined SEED_DIRECTOR_USER (
  echo [ERROR] SEED_DIRECTOR_USER is not set. See the comments at the top of seed.cmd.
  pause
  exit /b 1
)
if not defined SEED_DIRECTOR_PASSWORD (
  echo [ERROR] SEED_DIRECTOR_PASSWORD is not set. See the comments at the top of seed.cmd.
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

node scripts\seed.js
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo [ERROR] Seeding failed with code %EXIT_CODE%.
)
pause
exit /b %EXIT_CODE%

:load_secret
rem Same secret file as start.cmd, so all scripts share one SESSION_SECRET.
if exist "data\.secret" for %%A in ("data\.secret") do if %%~zA LSS 32 del /q "data\.secret"
if not exist "data\.secret" node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > "data\.secret"
set /p SESSION_SECRET=<"data\.secret"
exit /b 0
