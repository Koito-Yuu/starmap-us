@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
set "PYTHONUTF8=1"
set "PY=.venv\Scripts\python.exe"

if not exist "%PY%" (
    echo 正在创建 Python 虚拟环境...
    where.exe py.exe >nul 2>&1
    if errorlevel 1 (
        python -m venv .venv
    ) else (
        py -3 -m venv .venv
    )
    if errorlevel 1 goto failed
)

"%PY%" -c "from importlib.util import find_spec; import sys; sys.exit(not all(map(find_spec, 'fastapi uvicorn httpx lxml pandas numpy tzdata'.split())))"
if errorlevel 1 (
    echo 正在安装项目依赖...
    "%PY%" -m pip install -r requirements.txt
    if errorlevel 1 goto failed
)

echo 正在启动星图，按 Ctrl+C 停止服务。
if not "%~1"=="" goto run
echo http://127.0.0.1:8000/app
start "" /b powershell.exe -NoProfile -NonInteractive -Command ^
    "foreach ($i in 1..30) { try { $api = Invoke-RestMethod 'http://127.0.0.1:8000/api' -TimeoutSec 1; if ($api.service -eq 'starmap-us-terminal') { Start-Process 'http://127.0.0.1:8000/app' }; break } catch { Start-Sleep -Milliseconds 400 } }"

:run
"%PY%" app.py %*
if errorlevel 1 goto failed
popd
exit /b 0

:failed
echo 启动失败，请检查上方报错、Python 3.11 或更高版本及端口占用情况。
popd
pause
exit /b 1
