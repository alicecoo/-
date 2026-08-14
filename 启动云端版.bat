@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"
echo.
echo ========================================
echo   询单原声分析器 - 云端版本地预览
echo ========================================
echo.
echo 需要先安装 Node.js: https://nodejs.org
echo.
where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装后再运行
  pause
  exit /b 1
)
if not exist node_modules (
  echo 首次运行，正在安装依赖...
  call npm install
)
echo 启动中... 浏览器打开 http://localhost:3847
echo 云端部署请看 云端部署说明.md
echo.
call npm start
pause
