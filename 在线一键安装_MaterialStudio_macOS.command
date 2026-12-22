#!/usr/bin/env bash
set -euo pipefail

TMP_DIR=""

cleanup() {
  if [ -n "${TMP_DIR:-}" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR" 2>/dev/null || true
  fi
}

trap cleanup EXIT

# Parse the whole function before sync can update this launcher.
main() {
  local repo="fuyuyu1222/caa-material-studio"
  local branch="main"
  local boot="scripts/macos-bootstrap.sh"
  local here target_dir redirected=0
  local exit_code=0

  pause_if_interactive() {
    if [ -t 0 ]; then
      printf '\n'
      read -r -n 1 -p "按任意键关闭窗口..." || true
      printf '\n'
    fi
  }

  here="$(cd "$(dirname "$0")" && pwd)"
  if [ -f "$here/package.json" ] && [ -f "$here/$boot" ]; then
    target_dir="$here"
  else
    case "$here" in
      *"/Library/Containers/com.tencent.xinWeChat/"*|*"/Library/Containers/com.tencent.qq/"*|*"/xwechat_files/"*|*"/WeChat Files/"*|*"/Tencent Files/"*|/var/folders/*|/private/var/folders/*|/tmp|/tmp/*|/private/tmp|/private/tmp/*)
        target_dir="$HOME/MaterialStudio"
        redirected=1
        ;;
      *)
        if [ ! -w "$here" ]; then
          target_dir="$HOME/MaterialStudio"
          redirected=1
        else
          target_dir="$here/material-studio"
        fi
        ;;
    esac
  fi

  printf '============================================================\n'
  printf '  材料探索 / MATERIAL STUDIO · macOS 在线一键安装\n'
  printf '============================================================\n'
  if [ "$redirected" -eq 1 ]; then
    printf '[提示] 检测到安装器位于微信/临时/不可写目录：\n'
    printf '       %s\n' "$here"
    printf '[提示] 为避免权限受限，已自动改安装到：%s\n' "$target_dir"
  else
    printf 'Material Studio 安装目录：%s\n' "$target_dir"
  fi

  if [ -d "$target_dir" ] && [ ! -f "$target_dir/$boot" ]; then
    local other_entry
    other_entry="$(find "$target_dir" -mindepth 1 -maxdepth 1 ! -name '.DS_Store' -print -quit 2>/dev/null || true)"
    if [ -n "$other_entry" ]; then
      printf '\n安装失败：目标文件夹已有其他文件。请把安装器移到空目录后重试。\n' >&2
      pause_if_interactive
      return 1
    fi
  fi

  if [ -e "$target_dir/.git" ]; then
    printf '已检测到 Git 工作区，交给本地启动脚本安全更新。\n'
    if /bin/bash "$target_dir/$boot" --project-root "$target_dir" "$@"; then
      exit_code=0
    else
      exit_code=$?
      printf '\n安装或启动未完成，请查看上方提示后重试。\n' >&2
    fi
    pause_if_interactive
    return "$exit_code"
  fi

  printf '正在查询 GitHub 最新版本…\n'
  local atom="https://github.com/$repo/commits/$branch.atom"
  local api="https://api.github.com/repos/$repo/commits/$branch"
  local sha=""
  local url body found

  for url in "$atom" "https://ghfast.top/$atom" "$api"; do
    body="$(curl -fsSL --connect-timeout 8 --max-time 12 "$url" 2>/dev/null || true)"
    [ -n "$body" ] || continue
    if [ "$url" = "$api" ]; then
      found="$(printf '%s' "$body" | sed -nE 's/.*"sha"[[:space:]]*:[[:space:]]*"([0-9a-fA-F]{40})".*/\1/p' | head -n 1)"
    else
      found="$(printf '%s' "$body" | sed -nE 's/.*Grit::Commit\/([0-9a-fA-F]{40}).*/\1/p' | head -n 1)"
    fi
    if printf '%s' "$found" | grep -Eq '^[0-9a-fA-F]{40}$'; then
      sha="$found"
      break
    fi
  done

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/material-studio-install.XXXXXX")"
  local zip="$TMP_DIR/main.zip"
  local archive="https://github.com/$repo/archive/refs/heads/$branch.zip"
  local root=""
  local size magic commit dest cand ok

  for url in \
    "https://codeload.github.com/$repo/zip/refs/heads/$branch" \
    "$archive" \
    "https://ghfast.top/$archive" \
    "https://gh-proxy.com/$archive"; do
    rm -f "$zip"
    printf '正在下载工作台：%s\n' "$url"
    if ! curl -fL --retry 2 --retry-delay 2 --connect-timeout 15 --max-time 180 --progress-bar -o "$zip" "$url"; then
      printf '此下载源不可用，正在尝试备用源…\n'
      continue
    fi
    size="$(wc -c < "$zip" | tr -d '[:space:]')"
    if [ "$size" -lt 10240 ]; then
      printf '下载文件不完整，正在尝试备用源…\n'
      continue
    fi
    magic="$(od -An -tx1 -N 2 "$zip" 2>/dev/null | tr -d ' \n')"
    if [ "$magic" != "504b" ]; then
      printf '下载内容不是 ZIP 压缩包，正在尝试备用源…\n'
      continue
    fi
    commit="$(LC_ALL=C tail -c 40 "$zip" 2>/dev/null | tr -d '\0' || true)"
    if printf '%s' "$commit" | grep -Eq '^[0-9a-fA-F]{40}$'; then
      if [ -n "$sha" ]; then
        local lower_commit lower_sha
        lower_commit="$(printf '%s' "$commit" | tr 'A-F' 'a-f')"
        lower_sha="$(printf '%s' "$sha" | tr 'A-F' 'a-f')"
        if [ "$lower_commit" != "$lower_sha" ]; then
          printf '此镜像版本滞后，正在尝试备用源…\n'
          continue
        fi
      else
        sha="$commit"
      fi
    fi

    dest="$(mktemp -d "$TMP_DIR/extract.XXXXXX")"
    ok=0
    if command -v ditto >/dev/null 2>&1 && ditto -x -k "$zip" "$dest" 2>/dev/null; then
      ok=1
    elif unzip -q -o "$zip" -d "$dest" 2>/dev/null; then
      ok=1
    fi
    if [ "$ok" -ne 1 ]; then
      printf '解压压缩包失败，正在尝试备用源…\n'
      continue
    fi

    root=""
    while IFS= read -r -d '' cand; do
      if [ -f "$cand/package.json" ]; then
        root="$cand"
        break
      fi
    done < <(find "$dest" -mindepth 1 -maxdepth 1 -type d -print0)

    if [ -n "$root" ]; then
      break
    fi
  done

  if [ -z "$root" ]; then
    printf '\n安装失败：无法下载最新工作台，请检查网络连接。\n' >&2
    pause_if_interactive
    return 1
  fi

  printf '正在同步源码并配置运行环境…\n'
  local sync="$root/scripts/macos-sync.sh"
  if [ ! -f "$sync" ]; then
    printf '\n安装失败：下载的版本尚不支持 macOS 在线安装，请确认最新代码已推送到 GitHub 后重试。\n' >&2
    pause_if_interactive
    return 1
  fi

  chmod +x "$sync" 2>/dev/null || true
  xattr -d com.apple.quarantine "$sync" 2>/dev/null || true

  if ! /bin/bash "$sync" --source-root "$root" --project-root "$target_dir" --remote-sha "$sha"; then
    printf '\n安装失败：源码同步过程出错，请查看上方提示。\n' >&2
    pause_if_interactive
    return 1
  fi

  xattr -dr com.apple.quarantine "$target_dir/scripts" 2>/dev/null || true
  find "$target_dir" -maxdepth 1 -type f -name '*.command' -exec xattr -d com.apple.quarantine {} + 2>/dev/null || true

  cleanup
  TMP_DIR=""

  if [ "$redirected" -eq 1 ]; then
    printf '\n[提示] 以后可直接打开目录「%s」双击「启动工作台_macOS.command」。\n' "$target_dir"
  fi

  cd "$target_dir"
  if /bin/bash "$target_dir/$boot" --project-root "$target_dir" --skip-update "$@"; then
    exit_code=0
  else
    exit_code=$?
    printf '\n安装或启动未完成，请查看上方提示后重试。\n' >&2
  fi
  pause_if_interactive
  return "$exit_code"
}

main "$@"
