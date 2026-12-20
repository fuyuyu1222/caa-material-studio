@echo off
chcp 65001 >nul
setlocal DisableDelayedExpansion
title Material Studio - Windows
set "STUDIO_BAT=%~f0"
set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_EXE%" set "PS_EXE=pwsh.exe"
(
    "%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $batPath=$env:STUDIO_BAT; $text=[IO.File]::ReadAllText($batPath, [Text.UTF8Encoding]::new($false)); $body=($text -split '(?m)^# POWERSHELL\r?$',2)[1]; & ([scriptblock]::Create($body)); exit $LASTEXITCODE"
    if errorlevel 1 (
        echo 安装或启动未完成，请查看上方提示后重试。
        pause
        exit /b 1
    )
    pause
    exit /b 0
)
# POWERSHELL
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Here = Split-Path -Parent $batPath
$boot = 'scripts\windows-bootstrap.ps1'
$TargetDir = Join-Path $Here 'material-studio'
if ((Test-Path -LiteralPath "$Here\package.json") -and (Test-Path -LiteralPath "$Here\$boot")) {
  $TargetDir = $Here
}
$repo = 'fuyuyu1222/caa-material-studio'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
try {
  Write-Host "Material Studio 安装目录：$TargetDir"
  if ((Test-Path -LiteralPath $TargetDir) -and !(Test-Path -LiteralPath "$TargetDir\$boot") -and
      (Get-ChildItem -LiteralPath $TargetDir -Force)) {
    throw '目标文件夹已有其他文件。请把安装器移到空目录后重试。'
  }
  if (Test-Path -LiteralPath "$TargetDir\.git") {
    Write-Host '已检测到 Git 工作区，交给本地启动脚本安全更新。'
    & "$TargetDir\$boot" -ProjectRoot $TargetDir
    exit $LASTEXITCODE
  }

  Write-Host '正在查询 GitHub 最新版本…'
  $atom = "https://github.com/$repo/commits/main.atom"
  $sha = $null
  foreach ($url in $atom, "https://ghfast.top/$atom", "https://api.github.com/repos/$repo/commits/main") {
    try {
      $body = (Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 12).Content
      if ($body -is [byte[]]) { $body = [Text.Encoding]::UTF8.GetString($body) }
      if ($body -match 'Grit::Commit/([0-9a-fA-F]{40})') { $sha = $Matches[1]; break }
      if ($url -like 'https://api.*' -and ($body | ConvertFrom-Json).sha -match '^[a-f0-9]{40}$') {
        $sha = $Matches[0]
        break
      }
    } catch {}
  }

  [void][IO.Directory]::CreateDirectory($tmp)
  $zip = Join-Path $tmp 'main.zip'
  $archive = "https://github.com/$repo/archive/refs/heads/main.zip"
  $urls = @("https://codeload.github.com/$repo/zip/refs/heads/main", $archive,
    "https://ghfast.top/$archive", "https://gh-proxy.com/$archive")
  $root = $null
  foreach ($url in $urls) {
    try {
      Write-Host "正在下载工作台：$url"
      Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip -TimeoutSec 180
      if ((Get-Item -LiteralPath $zip).Length -lt 10240) { continue }
      $bytes = [IO.File]::ReadAllBytes($zip)
      $commit = [Text.Encoding]::ASCII.GetString($bytes, $bytes.Length-40, 40)
      if ($sha -and $commit -match '^[a-f0-9]{40}$' -and $sha -ne $commit) { continue }
      if (-not $sha -and $commit -match '^[a-f0-9]{40}$') { $sha = $commit }
      $dest = Join-Path $tmp ([IO.Path]::GetRandomFileName())
      [void][IO.Directory]::CreateDirectory($dest)
      $ok = $false
      if (Get-Command tar.exe -ErrorAction SilentlyContinue) {
        $prevErr = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
          & tar.exe -xf $zip -C $dest 2>$null
          $ok = $LASTEXITCODE -eq 0
        } catch {} finally {
          $ErrorActionPreference = $prevErr
        }
      }
      if (-not $ok) { Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force }
      $root = Get-ChildItem -LiteralPath $dest -Directory | Where-Object {
        Test-Path -LiteralPath "$($_.FullName)\package.json"
      } | Select-Object -First 1
      if ($root) { break }
    } catch { Write-Host "此下载源不可用：$($_.Exception.Message)" }
  }
  if (-not $root) { throw '无法下载最新工作台，请检查网络连接。' }

  Write-Host '正在同步源码并配置运行环境…'
  $sync = Join-Path $root.FullName 'scripts\windows-sync.ps1'
  if (-not (Test-Path -LiteralPath $sync)) { throw '下载的版本尚不支持在线安装，请稍后再试。' }
  Unblock-File -LiteralPath $sync -ErrorAction SilentlyContinue
  & $sync -SourceRoot $root.FullName -ProjectRoot $TargetDir -RemoteSha $sha
  Get-ChildItem -LiteralPath "$TargetDir\scripts" -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
  Get-ChildItem -LiteralPath $TargetDir -Filter '*.bat' -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Set-Location -LiteralPath $TargetDir
  & "$TargetDir\$boot" -ProjectRoot $TargetDir -SkipUpdate
  exit $LASTEXITCODE
} catch {
  Write-Host "安装失败：$($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
