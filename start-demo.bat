@echo off
setlocal
cd /d "%~dp0"
if exist ".venv-gui\Scripts\pythonw.exe" (
  start "" ".venv-gui\Scripts\pythonw.exe" "hiesg_demo.py"
  exit /b 0
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "" python "hiesg_demo.py"
  exit /b 0
)
echo Python not found. Run install-gui.ps1 first.
pause
exit /b 1
