@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0\.."

echo ==================================================
echo   Ravansanj Sanati - Windows Server Launcher
echo ==================================================

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is not installed or not in PATH.
  echo Download Node.js LTS/22+ from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] Installing dependencies...
  call npm install
  if errorlevel 1 exit /b 1
)

if not exist "dist\index.html" (
  echo [2/3] Building frontend bundle...
  call npm run build
  if errorlevel 1 exit /b 1
)

if not exist ".env" (
  if exist ".env.example" (
    copy ".env.example" ".env" >nul
  )
)

set NODE_ENV=production
if "%PORT%"=="" set PORT=3000
if "%HOST%"=="" set HOST=0.0.0.0

echo [3/3] Starting central server on http://%HOST%:%PORT% ...
node server.ts
pause
