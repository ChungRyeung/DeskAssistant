@echo off
rem Install / repair the Python packages DeskAssistant needs, into .venv only.
rem Writes the result to install-packages.log in this folder.
cd /d "%~dp0"
tasklist /fi "imagename eq electron.exe" | find /i "electron.exe" >nul
if not errorlevel 1 (
  echo [DeskAssistant] DeskAssistant is running. Close it first - also from the tray icon - then press a key.
  pause
)
set LOG=install-packages.log
echo [DeskAssistant] %date% %time% > %LOG%
if not exist ".venv\Scripts\python.exe" (
  echo [DeskAssistant] Creating Python virtual environment...
  py -3 -m venv .venv 2>>%LOG% || python -m venv .venv 2>>%LOG%
)
echo [DeskAssistant] Installing packages into .venv - numpy, onnxruntime, tokenizers, pypdf...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check --upgrade pip >> %LOG% 2>&1
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check --upgrade --force-reinstall --no-deps -r requirements.txt >> %LOG% 2>&1
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt >> %LOG% 2>&1
echo --- check >> %LOG%
".venv\Scripts\python.exe" -m pip check >> %LOG% 2>&1
".venv\Scripts\python.exe" -c "import numpy, onnxruntime, tokenizers, pypdf; print('IMPORT OK', numpy.__version__, onnxruntime.__version__, tokenizers.__version__, pypdf.__version__)" >> %LOG% 2>&1
if errorlevel 1 (
  echo IMPORT FAILED>> %LOG%
  echo [DeskAssistant] Some packages still fail to load. See install-packages.log
  if exist ".venv\.deps-ok" del ".venv\.deps-ok"
) else (
  echo ok> ".venv\.deps-ok"
  echo [DeskAssistant] All packages are installed.
)
type %LOG% | findstr /b "IMPORT No broken"
pause
