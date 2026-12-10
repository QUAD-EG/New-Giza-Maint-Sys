@echo off
REM One-click GitHub Setup & Project + Cloud Database Auto-Sync
REM Target: https://github.com/QUAD-EG/New-Giza-Maint-Sys
setlocal
cd /d "%~dp0..\.."
".\node-runtime\node.exe" "%~dp0sync-github.js" %*
echo.
pause
