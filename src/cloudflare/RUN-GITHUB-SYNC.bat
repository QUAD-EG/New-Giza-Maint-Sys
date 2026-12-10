@echo off
REM Double-click THIS file (Windows Batch File) to set up and run GitHub Auto-Sync!
REM Target: https://github.com/QUAD-EG/New-Giza-Maint-Sys
setlocal
cd /d "%~dp0..\.."
".\node-runtime\node.exe" "%~dp0sync-github.js" %*
echo.
pause
