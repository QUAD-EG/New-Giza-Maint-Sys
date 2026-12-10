@echo off
REM One-click Free 24/7 Website Deployer (Cloudflare Workers + Cloud SQLite D1)
REM Uses bundled node-runtime - no global Node.js or credit card required.
setlocal
cd /d "%~dp0..\.."
".\node-runtime\node.exe" "%~dp0deploy-cloudflare.js" %*
echo.
pause
