@echo off
rem 启动本地 AI 网关（零依赖 Python 标准库）。双击运行，窗口留着；关窗口即停网关。
setlocal
chcp 65001 >nul
cd /d "%~dp0"

if exist "%~dp0..\config\ai_upstream_key.txt" (
  set /p BOARD_UPSTREAM_KEY=<"%~dp0..\config\ai_upstream_key.txt"
) else (
  echo [提示] 未找到 ..\config\ai_upstream_key.txt，board-ai 上游没有真实 Key；
  echo        只想自测请运行 selftest.cmd（走 board-ai-mock 假上游）。
)

echo.
echo 网关：endpoint 填 http://127.0.0.1:4000/v1
echo       真模型 model=board-ai   key=sk-board-demo
echo       自测   model=board-ai-mock key=sk-board-demo
echo 审计：%~dp0audit\日期.jsonl    用量：GET /gateway/usage（管理 Key sk-board-admin-2026）
echo.
python "%~dp0gateway.py"
pause
