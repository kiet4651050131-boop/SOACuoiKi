@echo off
cd /d %~dp0
call npm run build
start "email" cmd /k node dist\email-main.js
start "config" cmd /k node dist\config-main.js
start "employee" cmd /k node dist\employee-main.js
start "leave" cmd /k node dist\leave-main.js
start "attendance" cmd /k node dist\attendance-main.js
start "payroll" cmd /k node dist\payroll-main.js
start "identity" cmd /k node dist\identity-main.js
start "face" cmd /k face-service\.venv\Scripts\python.exe face-service\run.py
timeout /t 5 >nul
start "core" cmd /k node dist\main.js
timeout /t 5 >nul
start "gateway" cmd /k node dist\gateway-main.js