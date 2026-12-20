@echo off
cd /d "%~dp0"
if exist "E:\anaconda\anaconda\python.exe" (
  "E:\anaconda\anaconda\python.exe" -X utf8 local.py
) else (
  python -X utf8 local.py
)
if errorlevel 1 pause
