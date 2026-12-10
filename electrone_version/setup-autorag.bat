@echo off
rem Build the bundled AutoRAG (AutoRAG-main) so DeskAssistant can use it for search.
rem AutoRAG needs Node.js 24+. Building from source needs Bun (https://bun.sh).
rem If Bun is not installed, this installs the published package instead: npm i -g @autorag/librarian
cd /d "%~dp0"
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 24 (
  echo [AutoRAG] Node.js 24 or newer is required. Current major version: %NODEMAJOR%
  pause
  exit /b 1
)
where bun >nul 2>nul
if not errorlevel 1 (
  if exist "AutoRAG-main\package.json" (
    echo [AutoRAG] Building AutoRAG-main with Bun...
    pushd AutoRAG-main
    call bun install
    call bun run build
    popd
    if exist "AutoRAG-main\dist\cli\index.js" (
      echo [AutoRAG] Ready: AutoRAG-main\dist\cli\index.js
      pause
      exit /b 0
    )
    echo [AutoRAG] Build failed. Trying the published package instead...
  )
)
echo [AutoRAG] Installing @autorag/librarian globally with npm...
call npm i -g @autorag/librarian
where autorag >nul 2>nul
if errorlevel 1 (
  echo [AutoRAG] Install failed. DeskAssistant will keep using the local search fallback.
) else (
  echo [AutoRAG] Ready. Restart DeskAssistant.
)
pause
