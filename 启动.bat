@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist "node_modules\" (
  echo 正在安装依赖...
  call npm install
  if errorlevel 1 (
    echo.
    echo [错误] 未找到 npm，请先安装 Node.js: https://nodejs.org/
    pause
    exit /b 1
  )
)

if not exist "config.json" (
  copy config.example.json config.json >nul
  echo 已创建 config.json，请根据需要修改数据文件夹路径
)

echo.
echo 启动询单原声分析器...
echo 浏览器打开: http://localhost:3847
echo.
node server/index.js
pause
