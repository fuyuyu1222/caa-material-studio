# Shared by the installed bootstrap and the online installer's freshly extracted copy.
param(
  [Parameter(Mandatory)][string]$SourceRoot,
  [Parameter(Mandatory)][string]$ProjectRoot,
  [string]$RemoteSha
)

$ErrorActionPreference = "Stop"
$managed = @("src", "scripts", "public", "server", "api", "functions", "worker")
$protected = @("tools", "node_modules", ".git", "dist")

function Test-ProtectedName([string]$Name) {
  return $Name -in $protected -or $Name -like ".env*"
}

function Assert-RegularPath([string]$Path) {
  if (([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw "为避免修改链接指向的文件，已停止同步：$Path"
  }
}

# Walk only managed trees. Never recursively remove a directory that might
# contain local settings, a nested checkout or a junction.
function Sync-Directory([string]$Source, [string]$Target, [switch]$Root) {
  if (Test-Path -LiteralPath $Target) { Assert-RegularPath $Target }
  if (Test-Path -LiteralPath $Source) {
    Assert-RegularPath $Source
    [void][IO.Directory]::CreateDirectory($Target)
    foreach ($item in Get-ChildItem -LiteralPath $Source -Force) {
      $dest = Join-Path $Target $item.Name
      if (Test-ProtectedName $item.Name) {
        if ($item.Name -ne ".env.example" -or (Test-Path -LiteralPath $dest)) { continue }
      }
      Assert-RegularPath $item.FullName
      if ($item.PSIsContainer) {
        if (-not $Root -or $item.Name -in $managed) { Sync-Directory $item.FullName $dest }
        continue
      }
      if (Test-Path -LiteralPath $dest) {
        Assert-RegularPath $dest
        if ($Root -and (Get-FileHash -LiteralPath $dest).Hash -eq (Get-FileHash -LiteralPath $item.FullName).Hash) {
          continue
        }
      }
      [IO.File]::Copy($item.FullName, $dest, $true)
    }
  }
  foreach ($item in Get-ChildItem -LiteralPath $Target -Force) {
    if ($Root -and $item.Name -notin $managed) { continue }
    if (Test-ProtectedName $item.Name) { continue }
    $original = Join-Path $Source $item.Name
    if (Test-Path -LiteralPath $original) { continue }
    Assert-RegularPath $item.FullName
    if ($item.PSIsContainer) {
      Sync-Directory $original $item.FullName
      if (-not (Get-ChildItem -LiteralPath $item.FullName -Force)) {
        [IO.Directory]::Delete($item.FullName)
      }
    } elseif (-not $Root) {
      Remove-Item -LiteralPath $item.FullName -Force
    }
  }
}

foreach ($required in "package.json", "src", "scripts\windows-bootstrap.ps1", "scripts\windows-sync.ps1") {
  if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $required))) {
    throw "下载的工作台源码不完整，缺少 $required。"
  }
}
if (Test-Path -LiteralPath (Join-Path $ProjectRoot ".git")) { throw "请在 Git 工作区使用一键更新。" }
$tools = Join-Path $ProjectRoot "tools"
$marker = Join-Path $tools ".studio-commit"
[void][IO.Directory]::CreateDirectory($tools)
Assert-RegularPath $tools
if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker -Force }
Sync-Directory $SourceRoot $ProjectRoot -Root
if ($RemoteSha -match '^[0-9a-f]{40}$') {
  [IO.File]::WriteAllText($marker, $RemoteSha, [Text.UTF8Encoding]::new($false))
}
