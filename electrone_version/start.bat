@echo off
rem DeskAssistant (electrone_version) launcher for Windows.
rem 1) Python venv + mask model packages  2) Electron  3) start the app
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 (
  echo [DeskAssistant] Node.js 18+ is required: https://nodejs.org
  pause
  exit /b 1
)

set "PYEXE="
where py >nul 2>nul && set "PYEXE=py -3"
if not defined PYEXE (
  where python >nul 2>nul && set "PYEXE=python"
)
if not defined PYEXE (
  echo [DeskAssistant] Python 3.10+ is required: https://www.python.org
  pause
  exit /b 1
)

if not exist ".env" (
  if exist ".env.example" copy /y ".env.example" ".env" >nul
  echo [DeskAssistant] Created .env from .env.example. Put your QWEN_API_KEY in .env or in the app settings.
)

rem Python packages for the local masking model (onnxruntime, tokenizers, numpy).
if not exist ".venv\Scripts\python.exe" (
  echo [DeskAssistant] Creating Python virtual environment...
  %PYEXE% -m venv .venv
)
rem Check the packages really import (an old marker file is not enough).
if exist ".venv\.deps-ok" (
  ".venv\Scripts\python.exe" -c "import numpy, onnxruntime, tokenizers, pypdf" >nul 2>nul
  if errorlevel 1 del ".venv\.deps-ok"
)
if exist ".venv\Scripts\python.exe" (
  if not exist ".venv\.deps-ok" (
    echo [DeskAssistant] Installing masking model packages - numpy, onnxruntime, tokenizers, pypdf. This can take a few minutes...
    ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check --upgrade pip >nul 2>nul
    ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt
    if errorlevel 1 (
      echo.
      echo [DeskAssistant] Package install FAILED. See the messages above.
      echo  The app will mask with built-in rules only and cannot read PDF files.
      echo  Fix the error and run start.bat again. Python 3.11 or 3.12 is recommended.
      pause
    ) else (
      echo ok> ".venv\.deps-ok"
    )
  )
)

rem The mask model file is stored with Git LFS. A pointer file is only ~130 bytes.
set "MODEL=..\mask_model\model_onnx\model.int8.onnx"
if exist "%MODEL%" (
  for %%A in ("%MODEL%") do if %%~zA LSS 1000000 echo [DeskAssistant] mask_model is a Git LFS pointer. Run "git lfs pull" in the repo root to use the model.
) else (
  echo [DeskAssistant] mask_model not found. The app will mask with built-in rules only.
)

rem path.txt is written only after the Electron binary is fully downloaded and extracted.
if not exist "node_modules\electron\path.txt" (
  if exist "node_modules\electron" (
    echo [DeskAssistant] Previous Electron install was incomplete. Reinstalling...
    rmdir /s /q "node_modules\electron"
  )
  echo [DeskAssistant] Installing Electron. This downloads about 100MB, please wait...
  call npm install --no-audit --no-fund
  if not exist "node_modules\electron\path.txt" node "scripts\install-electron.js"
  if not exist "node_modules\electron\path.txt" (
    echo.
    echo [DeskAssistant] Electron download or extraction failed.
    echo  - Check your internet connection and run start.bat again.
    echo  - If antivirus blocked it, allow this folder and run again.
    pause
    exit /b 1
  )
)

rem AutoRAG (@autorag/librarian) is installed by npm install as an optional dependency. It needs Node.js 24+.
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODEMAJOR=%%v
if not exist "node_modules\@autorag\librarian\dist\cli\index.js" (
  if %NODEMAJOR% LSS 24 (
    echo [DeskAssistant] AutoRAG needs Node.js 24 or newer. Current: %NODEMAJOR%. Search uses the local fallback.
    echo  Install Node.js 24 LTS from https://nodejs.org and run start.bat again.
  ) else (
    echo [DeskAssistant] Installing AutoRAG - @autorag/librarian 2.17.0...
    call npm install --no-audit --no-fund
    if not exist "node_modules\@autorag\librarian\dist\cli\index.js" echo [DeskAssistant] AutoRAG install failed. Search uses the local fallback.
  )
)

call npm start
if errorlevel 1 pause
