@echo off
rem Install AutoRAG (@autorag/librarian) into this folder. Needs Node.js 24+.
cd /d "%~dp0"
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 24 (
  echo [AutoRAG] Node.js 24 or newer is required. Current major version: %NODEMAJOR%
  echo  Install Node.js 24 LTS from https://nodejs.org and run this again.
  pause
  exit /b 1
)
call npm install --no-audit --no-fund
if exist "node_modules\@autorag\librarian\dist\cli\index.js" (
  echo [AutoRAG] Ready. Restart DeskAssistant. The first index downloads the embedding model and can take a few minutes.
) else (
  echo [AutoRAG] Install failed. See the messages above.
)
pause
