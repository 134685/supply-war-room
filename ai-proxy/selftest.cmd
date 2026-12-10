@echo off
rem 无真实 Key 自测：起假上游 4010 + 网关 4000，两个窗口都留着。
setlocal
chcp 65001 >nul
cd /d "%~dp0"

tasklist /fi "imagename eq python.exe" | find /i "python.exe" >nul
start "board-mock-upstream" cmd /k python "%~dp0mock_upstream.py" 4010
timeout /t 2 >nul

echo.
echo 自测：endpoint=http://127.0.0.1:4000/v1  model=board-ai-mock  key=sk-board-demo
echo.
python "%~dp0gateway.py"
pause
