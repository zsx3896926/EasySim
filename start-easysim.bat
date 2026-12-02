@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   EasySim 智仿 — 嘉立创电路板与原理图仿真智能工作台
echo   Web UI: http://127.0.0.1:5186
echo   API:    http://127.0.0.1:8786
echo ========================================================
if not exist "node_modules" (
  echo [EasySim] Installing frontend dependencies...
  call npm install
)
call npm run dev
