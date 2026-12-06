@echo off
rem Runs the automated test suite (unit, API and acceptance tests). No npm install is needed.
setlocal EnableExtensions
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH. Install Node.js 22.13 or newer from nodejs.org, then run this file again.
  pause
  exit /b 1
)

node --test "tests/**/*.test.js"
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" (
  echo All tests passed.
) else (
  echo [ERROR] Tests failed with code %EXIT_CODE%.
)
pause
exit /b %EXIT_CODE%
