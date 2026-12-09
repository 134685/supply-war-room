@echo off
chcp 65001 >nul
cd /d "%~dp0.."
title Supply Chain Board - Data Chain Check
echo.
echo [check] source data  to  data/derived.json  to  js/data.js
echo.
python scripts\data_guard.py
if errorlevel 1 (
  echo.
  echo Blocked. Run the two fix commands printed above, then run this file again.
  echo.
  echo Tip: python scripts\data_guard.py --show data/suppliers.json  lists every guarded field and its value.
  echo.
  pause
) else (
  echo.
  echo All good. You can double-click index.html now.
  echo.
  pause
)
