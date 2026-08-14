@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "SRC=询单原声分析器-便携版"
set "ZIP=询单原声分析器-便携版-v1.0.zip"

if not exist "%SRC%" (
  echo [错误] 找不到文件夹 %SRC%
  pause
  exit /b 1
)

powershell -NoProfile -Command "Compress-Archive -Path '%SRC%\*' -DestinationPath '%ZIP%' -Force"

if exist "%ZIP%" (
  echo.
  echo 打包完成: %CD%\%ZIP%
  echo 可直接发送此 ZIP 给同事，解压后双击「启动.bat」即可使用
  echo.
) else (
  echo 打包失败
)
pause
