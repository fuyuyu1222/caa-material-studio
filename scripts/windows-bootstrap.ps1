param(
  [string]$ProjectRoot = "",
  [switch]$SetupOnly,
  [switch]$ForceReinstall
)

$ErrorActionPreference = "Stop"

try {
  [Console]::InputEncoding = [System.Text.Encoding]::UTF8
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13
} catch {
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  } catch {}
}

if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
  $ProjectRoot = Split-Path -Parent $PSScriptRoot
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path

$ToolsDir = Join-Path $ProjectRoot "tools"
$NodeDir = Join-Path $ToolsDir "node"
$PlatformToolsDir = Join-Path $ToolsDir "platform-tools"
$TmpDir = Join-Path $ToolsDir ".tmp"

function Write-Section([string]$Title) {
  Write-Host ""
  Write-Host "------------------------------------------------------------" -ForegroundColor DarkCyan
  Write-Host "  $Title" -ForegroundColor Cyan
  Write-Host "------------------------------------------------------------" -ForegroundColor DarkCyan
}

function Write-Ok([string]$Message) {
  Write-Host "[完成] $Message" -ForegroundColor Green
}

function Write-Info([string]$Message) {
  Write-Host "[信息] $Message" -ForegroundColor Gray
}

function Write-Warn([string]$Message) {
  Write-Host "[提示] $Message" -ForegroundColor Yellow
}

function Invoke-NativeQuiet([string]$ExePath, [string[]]$Arguments) {
  $prevErr = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $output = & $ExePath @Arguments 2>$null
    return @{
      ExitCode = $LASTEXITCODE
      Output = $output
    }
  } catch {
    return @{
      ExitCode = 1
      Output = @()
    }
  } finally {
    $ErrorActionPreference = $prevErr
  }
}

function Invoke-NativeStreaming([string]$ExePath, [string[]]$Arguments) {
  $prevErr = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $ExePath @Arguments | Out-Host
    return [int]$LASTEXITCODE
  } catch {
    return 1
  } finally {
    $ErrorActionPreference = $prevErr
  }
}

function Get-WindowsArch {
  $arch = $env:PROCESSOR_ARCHITEW6432
  if ([string]::IsNullOrWhiteSpace($arch)) {
    $arch = $env:PROCESSOR_ARCHITECTURE
  }
  switch ($arch.ToUpperInvariant()) {
    "ARM64" { return "arm64" }
    "AMD64" { return "x64" }
    "X86" {
      if ([Environment]::Is64BitOperatingSystem) { return "x64" }
      throw "暂不支持 32 位 Windows 系统，请使用 64 位 Windows 10 或 Windows 11。"
    }
    default { return "x64" }
  }
}

function Add-ToUserPath([string]$DirPath) {
  try {
    $normalized = $DirPath.TrimEnd("\")
    $current = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if (-not [string]::IsNullOrWhiteSpace($current)) {
      $parts = @($current -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    }
    foreach ($p in $parts) {
      if ($p.TrimEnd("\").Equals($normalized, [StringComparison]::OrdinalIgnoreCase)) {
        return $false
      }
    }
    $newPath = if ($parts.Count -gt 0) { ($parts -join ";") + ";" + $normalized } else { $normalized }
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    return $true
  } catch {
    return $false
  }
}

function Prepend-SessionPath([string]$DirPath) {
  if ([string]::IsNullOrWhiteSpace($DirPath)) { return }
  $normalized = $DirPath.TrimEnd("\")
  $existing = @($env:PATH -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($existing.Count -gt 0 -and $existing[0].TrimEnd("\").Equals($normalized, [StringComparison]::OrdinalIgnoreCase)) {
    return
  }
  $env:PATH = "$normalized;$env:PATH"
}

function Test-NodeBinary([string]$ExePath) {
  if ([string]::IsNullOrWhiteSpace($ExePath) -or -not (Test-Path -LiteralPath $ExePath)) {
    return $null
  }
  $res = Invoke-NativeQuiet -ExePath $ExePath -Arguments @("-v")
  if ($res.ExitCode -ne 0) { return $null }
  $ver = ($res.Output | Select-Object -First 1)
  if (-not $ver) { return $null }
  $ver = ([string]$ver).Trim()
  if ($ver -match "^v(\d+)\.") {
    $major = [int]$Matches[1]
    if ($major -ge 18) {
      $dir = Split-Path -Parent $ExePath
      $npmCli = Join-Path $dir "node_modules\npm\bin\npm-cli.js"
      $npmCmd = Join-Path $dir "npm.cmd"
      if ((Test-Path -LiteralPath $npmCli) -or (Test-Path -LiteralPath $npmCmd)) {
        return @{
          Exe = $ExePath
          Dir = $dir
          Version = $ver
          Major = $major
          NpmCli = if (Test-Path -LiteralPath $npmCli) { $npmCli } else { $null }
          NpmCmd = if (Test-Path -LiteralPath $npmCmd) { $npmCmd } else { $null }
        }
      }
    }
  }
  return $null
}

function Get-TextFromUrl([string]$Url) {
  $curl = Get-Command "curl.exe" -ErrorAction SilentlyContinue
  if ($curl) {
    $res = Invoke-NativeQuiet -ExePath $curl.Source -Arguments @("-fsSL", "--connect-timeout", "12", "--max-time", "25", "--retry", "2", $Url)
    if ($res.ExitCode -eq 0 -and $res.Output) {
      return (($res.Output | ForEach-Object { [string]$_ }) -join "`n")
    }
  }
  $oldProgress = $ProgressPreference
  $ProgressPreference = "SilentlyContinue"
  try {
    $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 25
    return [string]$resp.Content
  } finally {
    $ProgressPreference = $oldProgress
  }
}

function Download-FileWithFallback([string[]]$Urls, [string]$OutFile, [string]$Label, [string]$ExpectedSha256 = "") {
  $parent = Split-Path -Parent $OutFile
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  $curl = Get-Command "curl.exe" -ErrorAction SilentlyContinue
  $lastErr = ""
  foreach ($url in $Urls) {
    if ([string]::IsNullOrWhiteSpace($url)) { continue }
    if (Test-Path -LiteralPath $OutFile) {
      Remove-Item -LiteralPath $OutFile -Force -ErrorAction SilentlyContinue
    }
    Write-Info "正在下载 $Label：$url"
    $ok = $false
    if ($curl) {
      $code = Invoke-NativeStreaming -ExePath $curl.Source -Arguments @(
        "-fL", "--retry", "3", "--retry-delay", "2", "--connect-timeout", "15", "--progress-bar", "-o", $OutFile, $url
      )
      if ($code -eq 0 -and (Test-Path -LiteralPath $OutFile) -and (Get-Item -LiteralPath $OutFile).Length -gt 102400) {
        $ok = $true
      } else {
        $lastErr = "curl.exe 下载失败（退出码 $code）"
      }
    }
    if (-not $ok) {
      $oldProgress = $ProgressPreference
      $ProgressPreference = "SilentlyContinue"
      try {
        Invoke-WebRequest -Uri $url -OutFile $OutFile -UseBasicParsing -TimeoutSec 180
        if ((Test-Path -LiteralPath $OutFile) -and (Get-Item -LiteralPath $OutFile).Length -gt 102400) {
          $ok = $true
        }
      } catch {
        $lastErr = $_.Exception.Message
      } finally {
        $ProgressPreference = $oldProgress
      }
    }
    if ($ok) {
      if (-not [string]::IsNullOrWhiteSpace($ExpectedSha256)) {
        $actual = (Get-FileHash -LiteralPath $OutFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $ExpectedSha256.ToLowerInvariant()) {
          Write-Warn "文件校验和不一致，尝试备用源…"
          $lastErr = "SHA-256 校验失败"
          continue
        }
      }
      return
    }
    Write-Warn "当前下载源失败（$lastErr），正在切换备用源…"
  }
  throw "无法下载 $Label。请检查网络连接后重试。（最后错误：$lastErr）"
}

function Expand-ZipFast([string]$ZipPath, [string]$DestDir) {
  if (Test-Path -LiteralPath $DestDir) {
    Remove-Item -LiteralPath $DestDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  New-Item -ItemType Directory -Path $DestDir -Force | Out-Null

  $tar = Get-Command "tar.exe" -ErrorAction SilentlyContinue
  if ($tar) {
    $res = Invoke-NativeQuiet -ExePath $tar.Source -Arguments @("-xf", $ZipPath, "-C", $DestDir)
    if ($res.ExitCode -eq 0) {
      return
    }
  }
  $oldProgress = $ProgressPreference
  $ProgressPreference = "SilentlyContinue"
  try {
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $DestDir -Force
  } finally {
    $ProgressPreference = $oldProgress
  }
}

function Unblock-Tree([string]$DirPath) {
  try {
    Get-ChildItem -LiteralPath $DirPath -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
  } catch {}
}

function Resolve-NodeDownload([string]$Arch) {
  $mirrors = @(
    "https://cdn.npmmirror.com/binaries/node/latest-v22.x",
    "https://nodejs.org/dist/latest-v22.x"
  )
  $pattern = "([0-9a-fA-F]{64})\s+(node-v22\.\d+\.\d+-win-$Arch\.zip)"
  foreach ($base in $mirrors) {
    try {
      $sums = Get-TextFromUrl "$base/SHASUMS256.txt"
      if ($sums -match $pattern) {
        $sha = $Matches[1]
        $file = $Matches[2]
        return @{
          File = $file
          Sha256 = $sha
          Urls = @("$base/$file")
        }
      }
    } catch {}
  }
  $fallbackFile = "node-v22.20.0-win-$Arch.zip"
  return @{
    File = $fallbackFile
    Sha256 = ""
    Urls = @(
      "https://cdn.npmmirror.com/binaries/node/v22.20.0/$fallbackFile",
      "https://nodejs.org/dist/v22.20.0/$fallbackFile"
    )
  }
}

function Ensure-Node([string]$Arch) {
  Write-Section "步骤 1 / 3 · 检查并配置 Node.js 运行环境"

  $bundledExe = Join-Path $NodeDir "node.exe"
  if (-not $ForceReinstall) {
    $bundled = Test-NodeBinary $bundledExe
    if ($bundled) {
      Prepend-SessionPath $bundled.Dir
      Write-Ok "已检测到内置便携版 Node.js $($bundled.Version)（$($bundled.Exe)）"
      return $bundled
    }

    $candidates = @()
    $cmdNode = Get-Command "node.exe" -ErrorAction SilentlyContinue
    if ($cmdNode) { $candidates += $cmdNode.Source }
    if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles "nodejs\node.exe") }
    if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe") }

    foreach ($cand in ($candidates | Select-Object -Unique)) {
      $sys = Test-NodeBinary $cand
      if ($sys) {
        Prepend-SessionPath $sys.Dir
        Write-Ok "已检测到系统 Node.js $($sys.Version)（$($sys.Exe)）"
        return $sys
      }
    }
  }

  Write-Info "未检测到可用 Node.js（需要 v18+），正在自动下载便携版 Node.js 22 LTS（无需管理员权限）…"
  $plan = Resolve-NodeDownload -Arch $Arch
  $zipPath = Join-Path $TmpDir $plan.File
  $extractDir = Join-Path $TmpDir "node-extract"

  Download-FileWithFallback -Urls $plan.Urls -OutFile $zipPath -Label "Node.js 22 LTS ($Arch)" -ExpectedSha256 $plan.Sha256
  Write-Info "正在解压 Node.js…"
  Expand-ZipFast -ZipPath $zipPath -DestDir $extractDir

  $inner = Get-ChildItem -LiteralPath $extractDir -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "node.exe") } | Select-Object -First 1
  if (-not $inner) {
    throw "解压 Node.js 失败：未在压缩包中找到 node.exe。"
  }

  if (Test-Path -LiteralPath $NodeDir) {
    Remove-Item -LiteralPath $NodeDir -Recurse -Force
  }
  Move-Item -LiteralPath $inner.FullName -Destination $NodeDir
  Unblock-Tree $NodeDir

  $installed = Test-NodeBinary (Join-Path $NodeDir "node.exe")
  if (-not $installed) {
    throw "Node.js 解压后校验失败，请检查杀毒软件是否拦截了 tools\node\node.exe。"
  }
  Prepend-SessionPath $installed.Dir
  if (Add-ToUserPath $installed.Dir) {
    Write-Info "已将便携版 Node.js 加入当前用户 PATH（后续打开终端也可直接使用 node / npm）。"
  }
  Write-Ok "Node.js $($installed.Version) 自动配置完成：$($installed.Exe)"
  return $installed
}

function Test-AdbBinary([string]$ExePath) {
  if ([string]::IsNullOrWhiteSpace($ExePath) -or -not (Test-Path -LiteralPath $ExePath)) {
    return $null
  }
  $res = Invoke-NativeQuiet -ExePath $ExePath -Arguments @("version")
  if ($res.ExitCode -eq 0 -and $res.Output) {
    $ver = ($res.Output | Select-Object -First 1)
    if ($ver) { return ([string]$ver).Trim() }
  }
  return $null
}

function Ensure-PlatformTools {
  Write-Section "步骤 2 / 3 · 检查并配置 Google platform-tools (ADB)"

  $bundledAdb = Join-Path $PlatformToolsDir "adb.exe"
  $bundledDll = Join-Path $PlatformToolsDir "AdbWinApi.dll"

  if (-not $ForceReinstall -and (Test-Path -LiteralPath $bundledDll)) {
    $ver = Test-AdbBinary $bundledAdb
    if ($ver) {
      Prepend-SessionPath $PlatformToolsDir
      Write-Ok "已检测到内置 ADB：$ver（$bundledAdb）"
      return $bundledAdb
    }
  }

  Write-Info "正在自动下载 Google Android platform-tools（用于 PICO 4 Ultra USB 一键直连）…"
  $zipPath = Join-Path $TmpDir "platform-tools-latest-windows.zip"
  $extractDir = Join-Path $TmpDir "pt-extract"
  $urls = @(
    "https://googledownloads.cn/android/repository/platform-tools-latest-windows.zip",
    "https://dl.google.com/android/repository/platform-tools-latest-windows.zip"
  )

  Download-FileWithFallback -Urls $urls -OutFile $zipPath -Label "Google platform-tools (ADB)"
  Write-Info "正在解压 platform-tools…"
  Expand-ZipFast -ZipPath $zipPath -DestDir $extractDir

  $inner = Join-Path $extractDir "platform-tools"
  if (-not (Test-Path -LiteralPath (Join-Path $inner "adb.exe"))) {
    $innerObj = Get-ChildItem -LiteralPath $extractDir -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "adb.exe") } | Select-Object -First 1
    if ($innerObj) { $inner = $innerObj.FullName }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $inner "adb.exe"))) {
    throw "解压 platform-tools 失败：未找到 adb.exe。"
  }

  if (Test-Path -LiteralPath $PlatformToolsDir) {
    # Stop running adb daemon before replacing files on Windows
    $null = Invoke-NativeQuiet -ExePath $bundledAdb -Arguments @("kill-server")
    Start-Sleep -Milliseconds 400
    Remove-Item -LiteralPath $PlatformToolsDir -Recurse -Force
  }
  Move-Item -LiteralPath $inner -Destination $PlatformToolsDir
  Unblock-Tree $PlatformToolsDir

  $ver = Test-AdbBinary $bundledAdb
  if (-not $ver) {
    throw "platform-tools 解压后校验失败，请检查杀毒软件是否拦截了 tools\platform-tools\adb.exe。"
  }
  Prepend-SessionPath $PlatformToolsDir
  if (Add-ToUserPath $PlatformToolsDir) {
    Write-Info "已将 platform-tools 加入当前用户 PATH（后续终端可直接使用 adb 命令）。"
  }
  Write-Ok "ADB 自动配置完成：$ver（$bundledAdb）"
  return $bundledAdb
}

function Test-DependenciesReady([string]$Arch) {
  $viteBin = Join-Path $ProjectRoot "node_modules\vite\bin\vite.js"
  if (-not (Test-Path -LiteralPath $viteBin)) { return $false }

  $esbuildPkg = Join-Path $ProjectRoot "node_modules\@esbuild\win32-$Arch"
  if (-not (Test-Path -LiteralPath $esbuildPkg)) { return $false }

  $rollupMsvc = Join-Path $ProjectRoot "node_modules\@rollup\rollup-win32-$Arch-msvc"
  $rollupGnu = Join-Path $ProjectRoot "node_modules\@rollup\rollup-win32-$Arch-gnu"
  if (-not (Test-Path -LiteralPath $rollupMsvc) -and -not (Test-Path -LiteralPath $rollupGnu)) {
    return $false
  }
  return $true
}

function Invoke-NpmInstall($NodeInfo, [string]$Registry) {
  $argsList = @("install", "--no-audit", "--no-fund")
  if (-not [string]::IsNullOrWhiteSpace($Registry)) {
    $argsList += "--registry=$Registry"
  }
  Push-Location $ProjectRoot
  try {
    if ($NodeInfo.NpmCli) {
      return Invoke-NativeStreaming -ExePath $NodeInfo.Exe -Arguments (@($NodeInfo.NpmCli) + $argsList)
    }
    return Invoke-NativeStreaming -ExePath $NodeInfo.NpmCmd -Arguments $argsList
  } finally {
    Pop-Location
  }
}

function Ensure-Dependencies($NodeInfo, [string]$Arch) {
  Write-Section "步骤 3 / 3 · 检查并安装工作台依赖 (node_modules)"

  if (-not $ForceReinstall -and (Test-DependenciesReady -Arch $Arch)) {
    Write-Ok "工作台依赖与 Windows 原生组件均已就绪。"
    return
  }

  $nodeModulesDir = Join-Path $ProjectRoot "node_modules"
  $hasOtherOsEsbuild = (Test-Path -LiteralPath (Join-Path $nodeModulesDir "@esbuild")) -and
    (-not (Test-Path -LiteralPath (Join-Path $nodeModulesDir "@esbuild\win32-$Arch")))

  if ($hasOtherOsEsbuild) {
    Write-Warn "检测到 node_modules 来自 macOS / 其他平台，正在自动重装 Windows 原生依赖…"
    Remove-Item -LiteralPath $nodeModulesDir -Recurse -Force -ErrorAction SilentlyContinue
  } else {
    Write-Info "首次运行：正在自动安装项目依赖（约 30 秒～2 分钟），请耐心等待…"
  }

  $registries = @("https://registry.npmmirror.com", "https://registry.npmjs.org")
  $installed = $false
  foreach ($reg in $registries) {
    Write-Info "使用镜像源安装依赖：$reg"
    $code = Invoke-NpmInstall -NodeInfo $NodeInfo -Registry $reg
    if ($code -eq 0 -and (Test-DependenciesReady -Arch $Arch)) {
      $installed = $true
      break
    }
    if ($code -eq 0 -and -not (Test-DependenciesReady -Arch $Arch)) {
      Write-Warn "检测到平台可选组件未完整写入，正在清理后重试…"
      Remove-Item -LiteralPath $nodeModulesDir -Recurse -Force -ErrorAction SilentlyContinue
      $code = Invoke-NpmInstall -NodeInfo $NodeInfo -Registry $reg
      if ($code -eq 0 -and (Test-DependenciesReady -Arch $Arch)) {
        $installed = $true
        break
      }
    }
    Write-Warn "当前镜像源安装未完成，尝试切换备用源…"
  }

  if (-not $installed) {
    throw "npm 依赖安装失败，请检查网络连接后重新双击本脚本。"
  }
  Write-Ok "项目依赖安装完成。"
}

function Clean-Temp {
  if (Test-Path -LiteralPath $TmpDir) {
    Remove-Item -LiteralPath $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

try {
  Write-Host "============================================================" -ForegroundColor Blue
  Write-Host "  材料探索 / MATERIAL STUDIO · Windows 一键自动配置与启动" -ForegroundColor White
  Write-Host "============================================================" -ForegroundColor Blue
  Write-Host "项目目录：$ProjectRoot"

  if (-not (Test-Path -LiteralPath $ToolsDir)) {
    New-Item -ItemType Directory -Path $ToolsDir -Force | Out-Null
  }

  $arch = Get-WindowsArch
  Write-Info "系统架构：Windows $arch"

  $nodeInfo = Ensure-Node -Arch $arch
  $adbExe = Ensure-PlatformTools
  Ensure-Dependencies -NodeInfo $nodeInfo -Arch $arch
  Clean-Temp

  # Warm up ADB server (non-fatal)
  $null = Invoke-NativeQuiet -ExePath $adbExe -Arguments @("start-server")

  Write-Host ""
  Write-Host "============================================================" -ForegroundColor Green
  Write-Host "  所有环境配置已完成！（Node.js + platform-tools + 项目依赖）" -ForegroundColor Green
  Write-Host "  * 后续再次双击即可秒开，无需重复下载 *" -ForegroundColor Gray
  Write-Host "  * 若 Windows 弹出防火墙提示，点「允许访问」即可 *" -ForegroundColor Gray
  Write-Host "============================================================" -ForegroundColor Green

  if ($SetupOnly) {
    Write-Host ""
    Write-Host "现在插上 PICO 4 Ultra 数据线，双击「启动工作台_Windows.bat」即可开始使用。" -ForegroundColor Cyan
    exit 0
  }

  Write-Host ""
  $ErrorActionPreference = "Continue"
  & $nodeInfo.Exe (Join-Path $ProjectRoot "scripts\launch-studio.mjs")
  exit $LASTEXITCODE
} catch {
  Clean-Temp
  Write-Host ""
  Write-Host "============================================================" -ForegroundColor Red
  Write-Host "  自动配置过程中出现错误：" -ForegroundColor Red
  Write-Host "  $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "============================================================" -ForegroundColor Red
  exit 1
}
