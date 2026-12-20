@echo off
chcp 65001 >nul
setlocal
title Material Studio - 一键更新工作台
cd /d "%~dp0"
set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_EXE%" set "PS_EXE=pwsh.exe"
(
    "%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -File "scripts\windows-bootstrap.ps1" -UpdateOnly
    if errorlevel 1 (
        echo 更新未完成，请查看上方提示后重试。
        pause
        exit /b 1
    )
    echo 更新检查已结束。需要启动时请双击「启动工作台_Windows.bat」。
    pause
    exit /b 0
)
