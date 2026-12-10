@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist "node_modules\electron\install.js" (
    call npm.cmd ci --no-audit --no-fund
    if errorlevel 1 goto failed
)
if not exist "node_modules\electron\dist\electron.exe" (
    node "node_modules\electron\install.js"
    if errorlevel 1 goto failed
)
if not exist "node_modules\electron\dist\electron.exe" goto failed
start "" "node_modules\electron\dist\electron.exe" "." %*
popd
exit /b 0

:failed
echo Could not start DeskAssistant. See README.md for setup instructions.
pause
popd
exit /b 1
