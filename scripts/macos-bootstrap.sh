#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT=""
SETUP_ONLY=0
FORCE_REINSTALL=0
SKIP_UPDATE=0
UPDATE_ONLY=0
FORCE_DEPS=0
REPO_SLUG="fuyuyu1222/caa-material-studio"
BRANCH="main"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --project-root)
      PROJECT_ROOT="${2:-}"
      shift 2
      ;;
    --setup-only)
      SETUP_ONLY=1
      shift
      ;;
    --force-reinstall)
      FORCE_REINSTALL=1
      shift
      ;;
    --skip-update)
      SKIP_UPDATE=1
      shift
      ;;
    --update-only)
      UPDATE_ONLY=1
      shift
      ;;
    --force-deps)
      FORCE_DEPS=1
      shift
      ;;
    --repo)
      REPO_SLUG="${2:-}"
      shift 2
      ;;
    --branch)
      BRANCH="${2:-}"
      shift 2
      ;;
    *)
      printf '未知参数：%s\n' "$1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename "$0")"
if [ -z "$PROJECT_ROOT" ]; then
  PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
else
  PROJECT_ROOT="$(cd "$PROJECT_ROOT" && pwd)"
fi

TOOLS_DIR="$PROJECT_ROOT/tools"
NODE_DIR="$TOOLS_DIR/node"
PLATFORM_TOOLS_DIR="$TOOLS_DIR/platform-tools"
TMP_DIR="$TOOLS_DIR/.tmp"
DEPS_MARKER="$TOOLS_DIR/.deps-hash"

# Finder launches .command with a minimal PATH; include common Homebrew / Node managers.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$PATH"

if [ -t 1 ]; then
  C_RESET=$'\033[0m'
  C_BLUE=$'\033[1;34m'
  C_CYAN=$'\033[1;36m'
  C_DARKCYAN=$'\033[0;36m'
  C_GREEN=$'\033[0;32m'
  C_YELLOW=$'\033[0;33m'
  C_GRAY=$'\033[0;90m'
  C_RED=$'\033[0;31m'
  C_WHITE=$'\033[1;37m'
else
  C_RESET=""
  C_BLUE=""
  C_CYAN=""
  C_DARKCYAN=""
  C_GREEN=""
  C_YELLOW=""
  C_GRAY=""
  C_RED=""
  C_WHITE=""
fi

write_section() {
  printf '\n%s------------------------------------------------------------%s\n' "$C_DARKCYAN" "$C_RESET"
  printf '  %s%s%s\n' "$C_CYAN" "$1" "$C_RESET"
  printf '%s------------------------------------------------------------%s\n' "$C_DARKCYAN" "$C_RESET"
}

write_ok() {
  printf '%s[完成] %s%s\n' "$C_GREEN" "$1" "$C_RESET"
}

write_info() {
  printf '%s[信息] %s%s\n' "$C_GRAY" "$1" "$C_RESET"
}

write_warn() {
  printf '%s[提示] %s%s\n' "$C_YELLOW" "$1" "$C_RESET"
}

write_err() {
  printf '\n%s============================================================%s\n' "$C_RED" "$C_RESET" >&2
  printf '%s  自动配置过程中出现错误：%s\n' "$C_RED" "$C_RESET" >&2
  printf '%s  %s%s\n' "$C_RED" "$1" "$C_RESET" >&2
  printf '%s============================================================%s\n' "$C_RED" "$C_RESET" >&2
}

clean_temp() {
  if [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR" 2>/dev/null || true
  fi
}

trap clean_temp EXIT

detect_macos_arch() {
  local machine translated
  machine="$(uname -m)"
  if [ "$machine" = "arm64" ]; then
    printf 'arm64'
    return
  fi
  translated="$(sysctl -in sysctl.proc_translated 2>/dev/null || printf '0')"
  if [ "$translated" = "1" ]; then
    printf 'arm64'
    return
  fi
  printf 'x64'
}

sha256_file() {
  shasum -a 256 "$1" | awk '{print $1}'
}

file_size_bytes() {
  wc -c < "$1" | tr -d '[:space:]'
}

prepend_session_path() {
  local dir="$1"
  [ -n "$dir" ] || return 0
  case ":$PATH:" in
    ":$dir:"*) return 0 ;;
    *) export PATH="$dir:$PATH" ;;
  esac
}

unblock_tree() {
  local dir="$1"
  [ -e "$dir" ] || return 0
  xattr -dr com.apple.quarantine "$dir" 2>/dev/null || true
}

get_text_from_url() {
  local url="$1"
  local max_time="${2:-25}"
  curl -fsSL --connect-timeout 10 --max-time "$max_time" --retry 2 "$url"
}

verify_zip_commit() {
  local zip_path="$1"
  local expected_commit="$2"
  local magic tail_bytes
  magic="$(od -An -tx1 -N 2 "$zip_path" 2>/dev/null | tr -d ' \n')"
  if [ "$magic" != "504b" ]; then
    return 2
  fi
  if [ -n "$expected_commit" ]; then
    tail_bytes="$(LC_ALL=C tail -c 40 "$zip_path" 2>/dev/null | tr -d '\0' || true)"
    if printf '%s' "$tail_bytes" | grep -Eq '^[0-9a-fA-F]{40}$'; then
      local lower_tail lower_expected
      lower_tail="$(printf '%s' "$tail_bytes" | tr 'A-F' 'a-f')"
      lower_expected="$(printf '%s' "$expected_commit" | tr 'A-F' 'a-f')"
      if [ "$lower_tail" != "$lower_expected" ]; then
        return 3
      fi
    fi
  fi
  return 0
}

download_file_with_fallback() {
  local out_file="$1"
  local label="$2"
  local expected_sha256="$3"
  local min_bytes="$4"
  local archive_commit="$5"
  shift 5

  mkdir -p "$(dirname "$out_file")"
  local last_err=""
  local url size actual rc

  for url in "$@"; do
    [ -n "$url" ] || continue
    rm -f "$out_file"
    write_info "正在下载 ${label}：${url}"
    if curl -fL --retry 3 --retry-delay 2 --connect-timeout 15 --progress-bar -o "$out_file" "$url"; then
      size="$(file_size_bytes "$out_file")"
      if [ "$size" -lt "$min_bytes" ]; then
        last_err="下载文件过小（${size} 字节）"
        write_warn "当前下载源失败（${last_err}），正在切换备用源…"
        continue
      fi

      if [ -n "$archive_commit" ]; then
        rc=0
        verify_zip_commit "$out_file" "$archive_commit" || rc=$?
        if [ "$rc" -eq 2 ]; then
          last_err="下载内容不是 ZIP 文件"
          write_warn "${last_err}，正在切换备用源…"
          continue
        elif [ "$rc" -eq 3 ]; then
          last_err="压缩包版本与 GitHub 提交号不一致"
          write_warn "${last_err}，正在切换备用源…"
          continue
        fi
      fi

      if [ -n "$expected_sha256" ]; then
        actual="$(sha256_file "$out_file" | tr 'A-F' 'a-f')"
        expected_sha256="$(printf '%s' "$expected_sha256" | tr 'A-F' 'a-f')"
        if [ "$actual" != "$expected_sha256" ]; then
          last_err="SHA-256 校验失败"
          write_warn "文件校验和不一致，尝试备用源…"
          continue
        fi
      fi
      return 0
    else
      last_err="curl 下载失败（退出码 $?）"
      write_warn "当前下载源失败（${last_err}），正在切换备用源…"
    fi
  done

  write_err "无法下载 ${label}。请检查网络连接后重试。（最后错误：${last_err}）"
  return 1
}

extract_zip_fast() {
  local zip_path="$1"
  local dest_dir="$2"
  rm -rf "$dest_dir"
  mkdir -p "$dest_dir"
  if command -v ditto >/dev/null 2>&1; then
    if ditto -x -k "$zip_path" "$dest_dir" 2>/dev/null; then
      return 0
    fi
  fi
  unzip -q -o "$zip_path" -d "$dest_dir"
}

get_package_lock_hash() {
  local joined=""
  local name file hash
  for name in "package.json" "package-lock.json"; do
    file="$PROJECT_ROOT/$name"
    if [ -f "$file" ]; then
      hash="$(sha256_file "$file" | tr 'a-f' 'A-F')"
      if [ -n "$joined" ]; then
        joined="${joined}|${name}=${hash}"
      else
        joined="${name}=${hash}"
      fi
    fi
  done
  printf '%s' "$joined" | shasum -a 256 | awk '{print toupper($1)}'
}

get_remote_latest_commit_sha() {
  local atom="https://github.com/$REPO_SLUG/commits/$BRANCH.atom"
  local api="https://api.github.com/repos/$REPO_SLUG/commits/$BRANCH"
  local url body sha

  for url in "$atom" "https://ghfast.top/$atom" "$api"; do
    body="$(curl -fsSL --connect-timeout 6 --max-time 12 "$url" 2>/dev/null || true)"
    [ -n "$body" ] || continue
    if [ "$url" = "$api" ]; then
      sha="$(printf '%s' "$body" | sed -nE 's/.*"sha"[[:space:]]*:[[:space:]]*"([0-9a-fA-F]{40})".*/\1/p' | head -n 1)"
    else
      sha="$(printf '%s' "$body" | sed -nE 's/.*Grit::Commit\/([0-9a-fA-F]{40}).*/\1/p' | head -n 1)"
    fi
    if printf '%s' "$sha" | grep -Eq '^[0-9a-fA-F]{40}$'; then
      printf '%s' "$sha"
      return 0
    fi
  done
  return 1
}

SYNC_UPDATED=0
SYNC_DEPS_CHANGED=0
SYNC_BOOTSTRAP_CHANGED=0

sync_latest_source() {
  if [ "$UPDATE_ONLY" -eq 1 ]; then
    write_section "检查 GitHub 工作台更新"
  else
    write_section "步骤 0 / 3 · 检查 GitHub 工作台更新"
  fi

  SYNC_UPDATED=0
  SYNC_DEPS_CHANGED=0
  SYNC_BOOTSTRAP_CHANGED=0

  if [ "$SKIP_UPDATE" -eq 1 ]; then
    write_info "已跳过代码同步。"
    return 0
  fi

  local before_deps before_script
  before_deps="$(get_package_lock_hash)"
  before_script="$(sha256_file "$SCRIPT_PATH")"

  if [ -e "$PROJECT_ROOT/.git" ]; then
    if ! command -v git >/dev/null 2>&1; then
      write_warn "检测到 Git 工作区但未安装 Git，已跳过同步以保留本地修改。"
      return 0
    fi

    local status current old_sha remote_sha new_sha
    status="$(git -C "$PROJECT_ROOT" status --porcelain 2>/dev/null || true)"
    if [ -n "$status" ]; then
      write_warn "检测到本地有未提交修改，已跳过自动同步，保留本地代码。"
      return 0
    fi

    current="$(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    if [ "$current" != "$BRANCH" ]; then
      write_warn "当前分支为 ${current:-未知}，已跳过 $BRANCH 分支的同步。"
      return 0
    fi

    old_sha="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || true)"
    if ! git -C "$PROJECT_ROOT" fetch origin "$BRANCH" >/dev/null 2>&1; then
      write_warn "无法连接 Git 远端，将继续使用本地代码。"
      return 0
    fi
    remote_sha="$(git -C "$PROJECT_ROOT" rev-parse "origin/$BRANCH" 2>/dev/null || true)"
    if [ -n "$old_sha" ] && [ "$old_sha" = "$remote_sha" ]; then
      write_ok "代码已是最新版本 (${old_sha:0:7})。"
      return 0
    fi
    if ! git -C "$PROJECT_ROOT" merge-base --is-ancestor HEAD "origin/$BRANCH" >/dev/null 2>&1; then
      write_warn "本地分支与远端已分叉，已跳过自动同步以保留本地提交。"
      return 0
    fi
    if ! git -C "$PROJECT_ROOT" pull --ff-only origin "$BRANCH" >/dev/null 2>&1; then
      write_warn "Git 快进更新失败，将继续使用本地代码。"
      return 0
    fi
    new_sha="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || printf '%s' "$remote_sha")"
    write_ok "已同步最新代码：${old_sha:0:7} → ${new_sha:0:7}"
  else
    local remote_sha
    remote_sha="$(get_remote_latest_commit_sha || true)"
    if [ -z "$remote_sha" ]; then
      if [ "$UPDATE_ONLY" -eq 1 ]; then
        write_err "当前无法连接 GitHub，无法检查更新，请检查网络连接后重试。"
        return 1
      fi
      write_warn "当前无法连接 GitHub（或处于离线环境），将使用本地现有代码继续。"
      return 0
    fi

    local marker="$TOOLS_DIR/.studio-commit"
    if [ "$FORCE_REINSTALL" -eq 0 ] && [ -f "$marker" ]; then
      local local_sha
      local_sha="$(tr -d '[:space:]' < "$marker")"
      if [ "$local_sha" = "$remote_sha" ]; then
        write_ok "本地代码已是最新版本 (${remote_sha:0:7})。"
        return 0
      fi
    fi

    local archive="https://github.com/$REPO_SLUG/archive/refs/heads/$BRANCH.zip"
    local zip_path="$TMP_DIR/repo.zip"
    local extract_dir="$TMP_DIR/repo-extract"
    if ! download_file_with_fallback "$zip_path" "工作台源码" "" 10240 "$remote_sha" \
      "https://codeload.github.com/$REPO_SLUG/zip/refs/heads/$BRANCH" \
      "$archive" \
      "https://ghfast.top/$archive" \
      "https://gh-proxy.com/$archive"; then
      if [ "$UPDATE_ONLY" -eq 1 ]; then
        return 1
      fi
      write_warn "无法下载最新源码，将继续使用本地代码。"
      return 0
    fi

    if ! extract_zip_fast "$zip_path" "$extract_dir"; then
      if [ "$UPDATE_ONLY" -eq 1 ]; then
        write_err "解压最新源码失败。"
        return 1
      fi
      write_warn "无法解压最新源码，将继续使用本地代码。"
      return 0
    fi

    local extracted_root=""
    local candidate
    while IFS= read -r -d '' candidate; do
      if [ -f "$candidate/package.json" ]; then
        extracted_root="$candidate"
        break
      fi
    done < <(find "$extract_dir" -mindepth 1 -maxdepth 1 -type d -print0)

    if [ -z "$extracted_root" ]; then
      if [ "$UPDATE_ONLY" -eq 1 ]; then
        write_err "下载的源码包中未找到 package.json。"
        return 1
      fi
      write_warn "下载的源码包结构异常，将继续使用本地代码。"
      return 0
    fi

    local sync_script="$extracted_root/scripts/macos-sync.sh"
    if [ ! -f "$sync_script" ]; then
      sync_script="$SCRIPT_DIR/macos-sync.sh"
    fi
    /bin/bash "$sync_script" --source-root "$extracted_root" --project-root "$PROJECT_ROOT" --remote-sha "$remote_sha"
    unblock_tree "$PROJECT_ROOT/scripts"
    find "$PROJECT_ROOT" -maxdepth 1 -type f -name '*.command' -exec xattr -d com.apple.quarantine {} + 2>/dev/null || true
    write_ok "已同步 GitHub 最新代码（${remote_sha:0:7}）。"
  fi

  SYNC_UPDATED=1
  if [ "$before_deps" != "$(get_package_lock_hash)" ]; then
    SYNC_DEPS_CHANGED=1
  fi
  if [ "$before_script" != "$(sha256_file "$SCRIPT_PATH")" ]; then
    SYNC_BOOTSTRAP_CHANGED=1
  fi
}

NODE_EXE=""
NODE_BIN_DIR=""
NODE_VERSION=""
NODE_ARCH=""
NPM_EXE=""

test_node_binary() {
  local exe="$1"
  [ -n "$exe" ] && [ -x "$exe" ] || return 1

  local ver major bin_dir npm_bin arch
  ver="$("$exe" -v 2>/dev/null | head -n 1 | tr -d '[:space:]' || true)"
  case "$ver" in
    v[0-9]*) ;;
    *) return 1 ;;
  esac
  major="${ver#v}"
  major="${major%%.*}"
  case "$major" in
    ''|*[!0-9]*) return 1 ;;
  esac
  if [ "$major" -lt 18 ]; then
    return 1
  fi

  bin_dir="$(dirname "$exe")"
  npm_bin="$bin_dir/npm"
  if [ ! -x "$npm_bin" ]; then
    npm_bin="$(command -v npm 2>/dev/null || true)"
  fi
  [ -n "$npm_bin" ] && [ -x "$npm_bin" ] || return 1

  arch="$("$exe" -p "process.arch" 2>/dev/null | tr -d '[:space:]' || true)"
  [ -n "$arch" ] || arch="$(detect_macos_arch)"

  NODE_EXE="$exe"
  NODE_BIN_DIR="$bin_dir"
  NODE_VERSION="$ver"
  NODE_ARCH="$arch"
  NPM_EXE="$npm_bin"
  return 0
}

NODE_DL_FILE=""
NODE_DL_SHA256=""
NODE_DL_URLS=()

resolve_node_download() {
  local arch="$1"
  local base sums line sha file
  NODE_DL_FILE=""
  NODE_DL_SHA256=""
  NODE_DL_URLS=()

  for base in "https://cdn.npmmirror.com/binaries/node/latest-v22.x" "https://nodejs.org/dist/latest-v22.x"; do
    sums="$(get_text_from_url "$base/SHASUMS256.txt" 15 2>/dev/null || true)"
    [ -n "$sums" ] || continue
    line="$(printf '%s\n' "$sums" | grep -E "^[0-9a-fA-F]{64}[[:space:]]+node-v22\.[0-9]+\.[0-9]+-darwin-${arch}\.tar\.gz$" | head -n 1 || true)"
    if [ -n "$line" ]; then
      sha="$(printf '%s' "$line" | awk '{print $1}')"
      file="$(printf '%s' "$line" | awk '{print $2}')"
      NODE_DL_FILE="$file"
      NODE_DL_SHA256="$sha"
      NODE_DL_URLS=("$base/$file")
      return 0
    fi
  done

  NODE_DL_FILE="node-v22.20.0-darwin-${arch}.tar.gz"
  NODE_DL_SHA256=""
  NODE_DL_URLS=(
    "https://cdn.npmmirror.com/binaries/node/v22.20.0/$NODE_DL_FILE"
    "https://nodejs.org/dist/v22.20.0/$NODE_DL_FILE"
  )
}

ensure_node() {
  local host_arch="$1"
  if [ "$UPDATE_ONLY" -eq 1 ]; then
    write_section "检查并配置 Node.js 运行环境"
  else
    write_section "步骤 1 / 3 · 检查并配置 Node.js 运行环境"
  fi

  local bundled_exe="$NODE_DIR/bin/node"
  if [ "$FORCE_REINSTALL" -eq 0 ]; then
    if test_node_binary "$bundled_exe"; then
      prepend_session_path "$NODE_BIN_DIR"
      write_ok "已检测到内置便携版 Node.js ${NODE_VERSION}（${NODE_EXE}）"
      return 0
    fi

    local candidates=()
    local cmd_node
    cmd_node="$(command -v node 2>/dev/null || true)"
    [ -n "$cmd_node" ] && candidates+=("$cmd_node")
    candidates+=(
      "/opt/homebrew/bin/node"
      "/usr/local/bin/node"
      "$HOME/.volta/bin/node"
      "$HOME/.fnm/current/bin/node"
    )
    if [ -d "$HOME/.nvm/versions/node" ]; then
      local nvm_ver
      while IFS= read -r nvm_ver; do
        [ -n "$nvm_ver" ] && candidates+=("$HOME/.nvm/versions/node/$nvm_ver/bin/node")
      done < <(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -r)
    fi

    local cand
    for cand in "${candidates[@]}"; do
      if test_node_binary "$cand"; then
        prepend_session_path "$NODE_BIN_DIR"
        write_ok "已检测到系统 Node.js ${NODE_VERSION}（${NODE_EXE}）"
        return 0
      fi
    done
  fi

  write_info "未检测到可用 Node.js（需要 v18+），正在自动下载便携版 Node.js 22 LTS（无需管理员权限）…"
  resolve_node_download "$host_arch"
  local tar_path="$TMP_DIR/$NODE_DL_FILE"
  local extract_dir="$TMP_DIR/node-extract"

  download_file_with_fallback "$tar_path" "Node.js 22 LTS (darwin-${host_arch})" "$NODE_DL_SHA256" 1048576 "" "${NODE_DL_URLS[@]}"
  write_info "正在解压 Node.js…"
  rm -rf "$extract_dir"
  mkdir -p "$extract_dir"
  tar -xzf "$tar_path" -C "$extract_dir"

  local inner=""
  local cand_dir
  while IFS= read -r -d '' cand_dir; do
    if [ -x "$cand_dir/bin/node" ]; then
      inner="$cand_dir"
      break
    fi
  done < <(find "$extract_dir" -mindepth 1 -maxdepth 1 -type d -print0)

  if [ -z "$inner" ]; then
    write_err "解压 Node.js 失败：未在压缩包中找到 bin/node。"
    return 1
  fi

  rm -rf "$NODE_DIR"
  mv "$inner" "$NODE_DIR"
  unblock_tree "$NODE_DIR"

  if ! test_node_binary "$bundled_exe"; then
    write_err "Node.js 解压后校验失败，请检查 macOS 安全性与隐私设置是否拦截了 tools/node/bin/node。"
    return 1
  fi
  prepend_session_path "$NODE_BIN_DIR"
  write_ok "Node.js ${NODE_VERSION} 自动配置完成：${NODE_EXE}"
}

ADB_EXE=""

test_adb_binary() {
  local exe="$1"
  [ -n "$exe" ] && [ -x "$exe" ] || return 1
  local ver
  ver="$("$exe" version 2>/dev/null | head -n 1 | tr -d '\r' || true)"
  [ -n "$ver" ] || return 1
  printf '%s' "$ver"
}

ensure_platform_tools() {
  write_section "步骤 2 / 3 · 检查并配置 Google platform-tools (ADB)"

  local bundled_adb="$PLATFORM_TOOLS_DIR/adb"
  local ver

  if [ "$FORCE_REINSTALL" -eq 0 ]; then
    ver="$(test_adb_binary "$bundled_adb" || true)"
    if [ -n "$ver" ]; then
      prepend_session_path "$PLATFORM_TOOLS_DIR"
      ADB_EXE="$bundled_adb"
      write_ok "已检测到内置 ADB：${ver}（${bundled_adb}）"
      return 0
    fi

    local adb_candidates=()
    local cmd_adb
    cmd_adb="$(command -v adb 2>/dev/null || true)"
    [ -n "$cmd_adb" ] && adb_candidates+=("$cmd_adb")
    adb_candidates+=(
      "/opt/homebrew/bin/adb"
      "/usr/local/bin/adb"
      "$HOME/Library/Android/sdk/platform-tools/adb"
      "$HOME/Android/Sdk/platform-tools/adb"
    )
    local cand
    for cand in "${adb_candidates[@]}"; do
      ver="$(test_adb_binary "$cand" || true)"
      if [ -n "$ver" ]; then
        prepend_session_path "$(dirname "$cand")"
        ADB_EXE="$cand"
        write_ok "已检测到系统 ADB：${ver}（${cand}）"
        return 0
      fi
    done
  fi

  write_info "正在自动下载 Google Android platform-tools（用于 PICO 4 Ultra USB 一键直连）…"
  local zip_path="$TMP_DIR/platform-tools-latest-darwin.zip"
  local extract_dir="$TMP_DIR/pt-extract"
  download_file_with_fallback "$zip_path" "Google platform-tools (ADB)" "" 102400 "" \
    "https://googledownloads.cn/android/repository/platform-tools-latest-darwin.zip" \
    "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip"

  write_info "正在解压 platform-tools…"
  extract_zip_fast "$zip_path" "$extract_dir"

  local inner="$extract_dir/platform-tools"
  if [ ! -f "$inner/adb" ]; then
    local cand_dir
    inner=""
    while IFS= read -r -d '' cand_dir; do
      if [ -f "$cand_dir/adb" ]; then
        inner="$cand_dir"
        break
      fi
    done < <(find "$extract_dir" -mindepth 1 -maxdepth 1 -type d -print0)
  fi

  if [ -z "$inner" ] || [ ! -f "$inner/adb" ]; then
    write_err "解压 platform-tools 失败：未找到 adb。"
    return 1
  fi

  if [ -d "$PLATFORM_TOOLS_DIR" ]; then
    if [ -x "$bundled_adb" ]; then
      "$bundled_adb" kill-server >/dev/null 2>&1 || true
      sleep 1
    fi
    rm -rf "$PLATFORM_TOOLS_DIR"
  fi
  mv "$inner" "$PLATFORM_TOOLS_DIR"
  chmod +x "$bundled_adb" 2>/dev/null || true
  unblock_tree "$PLATFORM_TOOLS_DIR"

  ver="$(test_adb_binary "$bundled_adb" || true)"
  if [ -z "$ver" ]; then
    write_err "platform-tools 解压后校验失败，请检查系统安全性设置是否拦截了 tools/platform-tools/adb。"
    return 1
  fi
  prepend_session_path "$PLATFORM_TOOLS_DIR"
  ADB_EXE="$bundled_adb"
  write_ok "ADB 自动配置完成：${ver}（${bundled_adb}）"
}

dependencies_ready() {
  local node_arch="$1"
  [ -f "$PROJECT_ROOT/node_modules/vite/bin/vite.js" ] || return 1
  [ -d "$PROJECT_ROOT/node_modules/@esbuild/darwin-$node_arch" ] || return 1
  [ -d "$PROJECT_ROOT/node_modules/@rollup/rollup-darwin-$node_arch" ] || return 1
  return 0
}

needs_install() {
  local node_arch="$1"
  local deps_changed="$2"
  if [ "$FORCE_REINSTALL" -eq 1 ] || [ "$FORCE_DEPS" -eq 1 ] || [ "$deps_changed" -eq 1 ]; then
    return 0
  fi
  if ! dependencies_ready "$node_arch"; then
    return 0
  fi
  if [ ! -f "$DEPS_MARKER" ]; then
    return 0
  fi
  local saved current
  saved="$(tr -d '[:space:]' < "$DEPS_MARKER")"
  current="$(get_package_lock_hash)"
  if [ "$saved" != "$current" ]; then
    return 0
  fi
  return 1
}

invoke_npm_install() {
  local registry="$1"
  local args=("install" "--no-audit" "--no-fund")
  if [ -n "$registry" ]; then
    args+=("--registry=$registry")
  fi
  (
    cd "$PROJECT_ROOT"
    "$NPM_EXE" "${args[@]}"
  )
}

ensure_dependencies() {
  local node_arch="$1"
  local deps_changed="$2"

  if [ "$UPDATE_ONLY" -eq 1 ]; then
    write_section "检查并安装工作台依赖 (node_modules)"
  else
    write_section "步骤 3 / 3 · 检查并安装工作台依赖 (node_modules)"
  fi

  if ! needs_install "$node_arch" "$deps_changed"; then
    write_ok "工作台依赖与 macOS 原生组件均已就绪。"
    return 0
  fi

  local nm_dir="$PROJECT_ROOT/node_modules"
  local esbuild_dir="$nm_dir/@esbuild"
  if [ -d "$esbuild_dir" ] && [ ! -d "$esbuild_dir/darwin-$node_arch" ]; then
    local other
    other="$(find "$esbuild_dir" -mindepth 1 -maxdepth 1 -type d -print -quit 2>/dev/null || true)"
    if [ -n "$other" ]; then
      write_warn "检测到 node_modules 来自其他平台或架构，正在自动重装 macOS (darwin-${node_arch}) 原生依赖…"
      rm -rf "$nm_dir"
    fi
  else
    write_info "正在安装或更新项目依赖（约 30 秒～2 分钟），请耐心等待…"
  fi

  local installed=0
  local reg
  for reg in "https://registry.npmmirror.com" "https://registry.npmjs.org"; do
    write_info "使用镜像源安装依赖：$reg"
    if invoke_npm_install "$reg" && dependencies_ready "$node_arch"; then
      installed=1
      break
    fi
    write_warn "当前镜像源安装未完成，尝试切换备用源…"
  done

  if [ "$installed" -ne 1 ]; then
    write_err "npm 依赖安装失败，请检查网络连接后重新双击本脚本。"
    return 1
  fi

  get_package_lock_hash > "$DEPS_MARKER"
  write_ok "项目依赖安装完成。"
}

main() {
  printf '%s============================================================%s\n' "$C_BLUE" "$C_RESET"
  printf '%s  材料探索 / MATERIAL STUDIO · macOS 一键自动配置与启动%s\n' "$C_WHITE" "$C_RESET"
  printf '%s============================================================%s\n' "$C_BLUE" "$C_RESET"
  printf '项目目录：%s\n' "$PROJECT_ROOT"

  mkdir -p "$TOOLS_DIR"

  sync_latest_source
  if [ "$SYNC_BOOTSTRAP_CHANGED" -eq 1 ]; then
    write_info "启动脚本已更新，正在切换到新版本…"
    local reexec_args=(--project-root "$PROJECT_ROOT" --skip-update --repo "$REPO_SLUG" --branch "$BRANCH")
    [ "$SETUP_ONLY" -eq 1 ] && reexec_args+=(--setup-only)
    [ "$UPDATE_ONLY" -eq 1 ] && reexec_args+=(--update-only)
    [ "$FORCE_REINSTALL" -eq 1 ] && reexec_args+=(--force-reinstall)
    if [ "$FORCE_DEPS" -eq 1 ] || [ "$SYNC_DEPS_CHANGED" -eq 1 ]; then
      reexec_args+=(--force-deps)
    fi
    exec /bin/bash "$SCRIPT_PATH" "${reexec_args[@]}"
  fi

  local host_arch
  host_arch="$(detect_macos_arch)"
  write_info "系统架构：macOS $host_arch"

  if [ "$UPDATE_ONLY" -eq 1 ]; then
    if [ "$SYNC_DEPS_CHANGED" -eq 1 ] || [ "$FORCE_DEPS" -eq 1 ] || [ "$FORCE_REINSTALL" -eq 1 ] || [ ! -f "$DEPS_MARKER" ] || [ ! -f "$PROJECT_ROOT/node_modules/vite/bin/vite.js" ]; then
      ensure_node "$host_arch"
      ensure_dependencies "$NODE_ARCH" "$SYNC_DEPS_CHANGED"
    else
      local saved current
      saved="$(tr -d '[:space:]' < "$DEPS_MARKER")"
      current="$(get_package_lock_hash)"
      if [ "$saved" != "$current" ]; then
        ensure_node "$host_arch"
        ensure_dependencies "$NODE_ARCH" "$SYNC_DEPS_CHANGED"
      fi
    fi
    clean_temp
    write_ok "更新检查结束，未启动工作台。"
    return 0
  fi

  ensure_node "$host_arch"
  ensure_platform_tools
  ensure_dependencies "$NODE_ARCH" "$SYNC_DEPS_CHANGED"
  clean_temp

  # Warm up ADB server (non-fatal)
  if [ -n "$ADB_EXE" ] && [ -x "$ADB_EXE" ]; then
    "$ADB_EXE" start-server >/dev/null 2>&1 || true
  fi

  printf '\n%s============================================================%s\n' "$C_GREEN" "$C_RESET"
  printf '%s  所有环境配置已完成！（Node.js + platform-tools + 项目依赖）%s\n' "$C_GREEN" "$C_RESET"
  printf '%s  * 后续启动会检查 GitHub 更新，离线时使用已有代码 *%s\n' "$C_GRAY" "$C_RESET"
  printf '%s============================================================%s\n' "$C_GREEN" "$C_RESET"

  if [ "$SETUP_ONLY" -eq 1 ]; then
    printf '\n%s现在插上 PICO 4 Ultra 数据线，双击「启动工作台_macOS.command」即可开始使用。%s\n' "$C_CYAN" "$C_RESET"
    return 0
  fi

  printf '\n'
  "$NODE_EXE" "$PROJECT_ROOT/scripts/launch-studio.mjs"
}

main "$@"
