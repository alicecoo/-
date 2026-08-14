@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"
title 询单原声分析器 - 团队网页版
echo.
echo ========================================
echo   询单原声分析器 - 团队网页版
echo ========================================
echo.
echo 启动后请将「Team」链接发给同事
echo 请勿关闭此窗口
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
pause
