param(
  [string]$ProjectRoot = "",
  [switch]$SetupOnly,
  [switch]$ForceReinstall,
  [switch]$SkipUpdate,
  [switch]$UpdateOnly,
  [switch]$ForceDeps,
  [string]$RepoSlug = "fuyuyu1222/caa-material-studio",
  [string]$Branch = "main"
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
$DepsMarker = Join-Path $ToolsDir ".deps-hash"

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

function Download-FileWithFallback(
  [string[]]$Urls, [string]$OutFile, [string]$Label, [string]$ExpectedSha256 = "",
  [int]$MinBytes = 102400, [string]$ArchiveCommit = ""
) {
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
      if ($code -eq 0 -and (Test-Path -LiteralPath $OutFile) -and (Get-Item -LiteralPath $OutFile).Length -ge $MinBytes) {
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
        if ((Test-Path -LiteralPath $OutFile) -and (Get-Item -LiteralPath $OutFile).Length -ge $MinBytes) {
          $ok = $true
        }
      } catch {
        $lastErr = $_.Exception.Message
      } finally {
        $ProgressPreference = $oldProgress
      }
    }
    if ($ok) {
      if ($ArchiveCommit) {
        # GitHub git-archive ZIPs end with a 40-byte commit comment.
        $stream = [IO.File]::OpenRead($OutFile)
        try {
          if ($stream.ReadByte() -ne 80 -or $stream.ReadByte() -ne 75) {
            $lastErr = "下载内容不是 ZIP 文件"
            Write-Warn "$lastErr，正在切换备用源…"
            continue
          }
          $stream.Position = $stream.Length - 40
          $tail = New-Object byte[] 40
          [void]$stream.Read($tail, 0, 40)
          $commit = [Text.Encoding]::ASCII.GetString($tail)
        } finally { $stream.Dispose() }
        if ($commit -match '^[0-9a-f]{40}$' -and $commit -ne $ArchiveCommit) {
          $lastErr = "压缩包版本与 GitHub 提交号不一致"
          Write-Warn "$lastErr，正在切换备用源…"
          continue
        }
      }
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

function Get-PackageLockHash {
  $parts = foreach ($name in "package.json", "package-lock.json") {
    $file = Join-Path $ProjectRoot $name
    if (Test-Path -LiteralPath $file -PathType Leaf) {
      "$name=$((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash)"
    }
  }
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($parts -join "|"))
    return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace("-", "")
  } finally { $sha.Dispose() }
}

function Get-RemoteLatestCommitSha([string]$RepoSlug, [string]$Branch) {
  $atom = "https://github.com/$RepoSlug/commits/$Branch.atom"
  $api = "https://api.github.com/repos/$RepoSlug/commits/$Branch"
  $curl = Get-Command "curl.exe" -ErrorAction SilentlyContinue
  $ProgressPreference = "SilentlyContinue"
  foreach ($url in @($atom, "https://ghfast.top/$atom", $api)) {
    try {
      if ($curl) {
        $res = Invoke-NativeQuiet $curl.Source @("-fsSL", "--connect-timeout", "6", "--max-time", "12", $url)
        if ($res.ExitCode -ne 0) { continue }
        $body = $res.Output -join "`n"
      } else {
        $body = (Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 12).Content
        if ($body -is [byte[]]) { $body = [Text.Encoding]::UTF8.GetString($body) }
      }
      if ($url -eq $api) {
        $commit = ($body | ConvertFrom-Json).sha
        if ($commit -match '^[0-9a-fA-F]{40}$') { return $commit }
      } elseif ($body -match 'Grit::Commit/([0-9a-fA-F]{40})') {
        return $Matches[1]
      }
    } catch { continue }
  }
  return $null
}

function Invoke-StudioGit([string[]]$Arguments) {
  $result = Invoke-NativeQuiet "git.exe" (@("-C", $ProjectRoot) + $Arguments)
  if ($result.ExitCode -ne 0) { throw "git $($Arguments -join ' ') 失败" }
  return $result.Output
}

function Sync-LatestSource {
  if ($UpdateOnly) { Write-Section "检查 GitHub 工作台更新" }
  else { Write-Section "步骤 0 / 3 · 检查 GitHub 工作台更新" }
  $sync = @{ Updated = $false; DepsChanged = $false; BootstrapChanged = $false }
  if ($SkipUpdate) {
    Write-Info "已跳过代码同步。"
    return $sync
  }

  $beforeDeps = Get-PackageLockHash
  $beforeScript = (Get-FileHash -LiteralPath $PSCommandPath).Hash
  $isGit = Test-Path -LiteralPath (Join-Path $ProjectRoot ".git")
  if ($isGit) {
    if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) {
      Write-Warn "检测到 Git 工作区但未安装 Git，已跳过同步以保留本地修改。"
      return $sync
    }
    try {
      if (Invoke-StudioGit @("status", "--porcelain")) {
        Write-Warn "检测到本地有未提交修改，已跳过自动同步，保留本地代码。"
        return $sync
      }
      $current = Invoke-StudioGit @("rev-parse", "--abbrev-ref", "HEAD")
      if ($current -cne $Branch) {
        Write-Warn "当前分支为 $current，已跳过 $Branch 分支的同步。"
        return $sync
      }
      $old = Invoke-StudioGit @("rev-parse", "HEAD")
      $null = Invoke-StudioGit @("fetch", "origin", $Branch)
      $remoteSha = Invoke-StudioGit @("rev-parse", "origin/$Branch")
      if ($old -eq $remoteSha) {
        Write-Ok "代码已是最新版本 ($($old.Substring(0,7)))。"
        return $sync
      }
      $null = Invoke-StudioGit @("merge-base", "--is-ancestor", "HEAD", "origin/$Branch")
    } catch {
      Write-Warn "无法同步 Git（$($_.Exception.Message)）。请检查网络或分支是否已分叉，将继续使用本地代码。"
      return $sync
    }
  } else {
    $remoteSha = Get-RemoteLatestCommitSha $RepoSlug $Branch
    if (-not $remoteSha) {
      if ($UpdateOnly) { throw "当前无法连接 GitHub，无法检查更新，请检查网络连接后重试。" }
      Write-Warn "当前无法连接 GitHub（或处于离线环境），将使用本地现有代码继续。"
      return $sync
    }
    $marker = Join-Path $ToolsDir ".studio-commit"
    if (-not $ForceReinstall -and (Test-Path -LiteralPath $marker) -and [IO.File]::ReadAllText($marker).Trim() -eq $remoteSha) {
      Write-Ok "本地代码已是最新版本 ($($remoteSha.Substring(0,7)))。"
      return $sync
    }
    $archive = "https://github.com/$RepoSlug/archive/refs/heads/$Branch.zip"
    $urls = @(
      "https://codeload.github.com/$RepoSlug/zip/refs/heads/$Branch",
      $archive, "https://ghfast.top/$archive", "https://gh-proxy.com/$archive"
    )
    $zip = Join-Path $TmpDir "repo.zip"
    $extract = Join-Path $TmpDir "repo-extract"
    try {
      Download-FileWithFallback -Urls $urls -OutFile $zip -Label "工作台源码" -MinBytes 10240 -ArchiveCommit $remoteSha
      Expand-ZipFast $zip $extract
      $root = Get-ChildItem -LiteralPath $extract -Directory | Where-Object {
        Test-Path -LiteralPath (Join-Path $_.FullName "package.json") -PathType Leaf
      } | Select-Object -First 1
      if (-not $root) { throw "未找到工作台 package.json。" }
    } catch {
      if ($UpdateOnly) { throw "更新失败：$($_.Exception.Message)" }
      Write-Warn "无法下载或解压最新源码，将继续使用本地代码。$($_.Exception.Message)"
      return $sync
    }
  }

  if ($isGit) {
    try {
      $null = Invoke-StudioGit @("pull", "--ff-only", "origin", $Branch)
      $new = Invoke-StudioGit @("rev-parse", "HEAD")
      Write-Ok "已同步最新代码：$($old.Substring(0,7)) → $($new.Substring(0,7))"
    } catch {
      Write-Warn "Git 快进更新失败，将继续使用本地代码。$($_.Exception.Message)"
      return $sync
    }
  } else {
    & (Join-Path $PSScriptRoot "windows-sync.ps1") -SourceRoot $root.FullName -ProjectRoot $ProjectRoot -RemoteSha $remoteSha
    Unblock-Tree (Join-Path $ProjectRoot "scripts")
    Get-ChildItem -LiteralPath $ProjectRoot -Filter "*.bat" -File | Unblock-File -ErrorAction SilentlyContinue
    Write-Ok "已同步 GitHub 最新代码（$($remoteSha.Substring(0,7))）。"
  }
  $sync.Updated = $true
  $sync.DepsChanged = $beforeDeps -ne (Get-PackageLockHash)
  $sync.BootstrapChanged = $beforeScript -ne (Get-FileHash -LiteralPath $PSCommandPath).Hash
  return $sync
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
  if ($UpdateOnly) { Write-Section "检查并配置 Node.js 运行环境" }
  else { Write-Section "步骤 1 / 3 · 检查并配置 Node.js 运行环境" }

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
  Push-Location -LiteralPath $ProjectRoot
  try {
    if ($NodeInfo.NpmCli) {
      return Invoke-NativeStreaming -ExePath $NodeInfo.Exe -Arguments (@($NodeInfo.NpmCli) + $argsList)
    }
    return Invoke-NativeStreaming -ExePath $NodeInfo.NpmCmd -Arguments $argsList
  } finally {
    Pop-Location
  }
}

function Test-NeedsInstall([string]$Arch, [bool]$DepsChanged) {
  return $ForceReinstall -or $ForceDeps -or $DepsChanged -or
    -not (Test-DependenciesReady -Arch $Arch) -or
    -not (Test-Path -LiteralPath $DepsMarker) -or
    [IO.File]::ReadAllText($DepsMarker).Trim() -ne (Get-PackageLockHash)
}

function Ensure-Dependencies($NodeInfo, [string]$Arch, [bool]$DepsChanged) {
  if ($UpdateOnly) { Write-Section "检查并安装工作台依赖 (node_modules)" }
  else { Write-Section "步骤 3 / 3 · 检查并安装工作台依赖 (node_modules)" }

  if (-not (Test-NeedsInstall $Arch $DepsChanged)) {
    Write-Ok "工作台依赖与 Windows 原生组件均已就绪。"
    return
  }

  $nodeModulesDir = Join-Path $ProjectRoot "node_modules"
  $esbuild = Join-Path $nodeModulesDir "@esbuild"
  $hasOtherOsEsbuild = -not (Test-Path -LiteralPath (Join-Path $esbuild "win32-$Arch")) -and
    (Get-ChildItem -LiteralPath $esbuild -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '^(darwin|linux|android|freebsd|openbsd|netbsd|sunos|aix)-' })

  if ($hasOtherOsEsbuild) {
    Write-Warn "检测到 node_modules 来自 macOS / 其他平台，正在自动重装 Windows 原生依赖…"
    Remove-Item -LiteralPath $nodeModulesDir -Recurse -Force -ErrorAction SilentlyContinue
  } else {
    Write-Info "正在安装或更新项目依赖（约 30 秒～2 分钟），请耐心等待…"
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
    Write-Warn "当前镜像源安装未完成，尝试切换备用源…"
  }

  if (-not $installed) {
    throw "npm 依赖安装失败，请检查网络连接后重新双击本脚本。"
  }
  [IO.File]::WriteAllText($DepsMarker, (Get-PackageLockHash), [Text.UTF8Encoding]::new($false))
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

  $sync = Sync-LatestSource
  if ($sync.BootstrapChanged) {
    Write-Info "启动脚本已更新，正在切换到新版本…"
    & $PSCommandPath -ProjectRoot $ProjectRoot -SkipUpdate -SetupOnly:$SetupOnly -UpdateOnly:$UpdateOnly `
      -ForceReinstall:$ForceReinstall -ForceDeps:($ForceDeps -or $sync.DepsChanged) -RepoSlug $RepoSlug -Branch $Branch
    exit $LASTEXITCODE
  }

  $arch = Get-WindowsArch
  Write-Info "系统架构：Windows $arch"

  if ($UpdateOnly) {
    if (Test-NeedsInstall $arch $sync.DepsChanged) {
      $nodeInfo = Ensure-Node -Arch $arch
      Ensure-Dependencies -NodeInfo $nodeInfo -Arch $arch -DepsChanged $sync.DepsChanged
    }
    Clean-Temp
    Write-Ok "更新检查结束，未启动工作台。"
    exit 0
  }

  $nodeInfo = Ensure-Node -Arch $arch
  $adbExe = Ensure-PlatformTools
  Ensure-Dependencies -NodeInfo $nodeInfo -Arch $arch -DepsChanged $sync.DepsChanged
  Clean-Temp

  # Warm up ADB server (non-fatal)
  $null = Invoke-NativeQuiet -ExePath $adbExe -Arguments @("start-server")

  Write-Host ""
  Write-Host "============================================================" -ForegroundColor Green
  Write-Host "  所有环境配置已完成！（Node.js + platform-tools + 项目依赖）" -ForegroundColor Green
  Write-Host "  * 后续启动会检查 GitHub 更新，离线时使用已有代码 *" -ForegroundColor Gray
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
