@echo off
setlocal
pushd "%~dp0"
chcp 65001 >nul
title WarFlag LAN
if exist "runtime\python.exe" goto portable
where python >nul 2>&1 || goto missing
if not exist ".venv\Scripts\python.exe" python -m venv .venv
if errorlevel 1 goto failed
if not exist ".venv\warflag.ready" (
  ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt
  if errorlevel 1 goto failed
  echo ready > .venv\warflag.ready
)
if not exist "dist\index.html" (
  call npm ci --no-audit --no-fund
  if errorlevel 1 goto failed
  call npm run build
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -X utf8 launch.py %*
if errorlevel 1 goto failed
goto done
:portable
"runtime\python.exe" -X utf8 -B launch.py %*
if errorlevel 1 goto failed
goto done
:missing
echo Source checkout requires Python 3.11+ and Node.js 22.12+. Try the portable zip instead.
:failed
echo WarFlag could not start. Check the error above and whether the port is in use.
pause
popd
exit /b 1
:done
popd
endlocal
