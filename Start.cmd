@echo off
cd /d "%~dp0"
if not exist node_modules\ethers\package.json call npm ci --omit=dev --ignore-scripts --no-audit --no-fund
if errorlevel 1 exit /b 1
node server.cjs
pause
