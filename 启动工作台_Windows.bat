@echo off
chcp 65001 >nul
setlocal
title Material Studio - Windows 一键配置并启动（PICO 直连）

cd /d "%~dp0"

set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_EXE%" (
    where pwsh >nul 2>nul && set "PS_EXE=pwsh" || set "PS_EXE=powershell"
)

rem Parse the whole tail before the updater can replace this batch file.
setlocal EnableDelayedExpansion
(
    "%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "scripts\windows-bootstrap.ps1"
    set "EXIT_CODE=!errorlevel!"
    echo.
    if not "!EXIT_CODE!"=="0" (
        echo 运行过程中出现错误，请查看上方提示信息。
    )
    pause
    exit /b !EXIT_CODE!
)
