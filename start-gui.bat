@echo off
setlocal
cd /d "%~dp0"
if exist "HiESG-AutoFill.exe" (
  start "" "HiESG-AutoFill.exe"
  exit /b 0
)
if exist "HiESG-AutoFill-v8.exe" (
  start "" "HiESG-AutoFill-v8.exe"
  exit /b 0
)
if exist ".venv-gui\Scripts\pythonw.exe" (
  start "" ".venv-gui\Scripts\pythonw.exe" "hiesg_gui.py"
  exit /b 0
)
echo GUI is not installed. Run install-gui.ps1 first.
pause
exit /b 1
