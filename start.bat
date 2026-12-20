@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Wedding QR Check-in Server

if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
    if errorlevel 1 (
        echo Failed to install dependencies.
        pause
        exit /b 1
    )
)

echo Starting server on http://localhost:3000/scanner.html ...
echo Press Ctrl+C to stop the server.
echo.
node server.js
pause
