#!/usr/bin/env bash
# Shared by the installed macOS bootstrap and the standalone online installer.
set -euo pipefail

SOURCE_ROOT=""
PROJECT_ROOT=""
REMOTE_SHA=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --source-root)
      SOURCE_ROOT="${2:-}"
      shift 2
      ;;
    --project-root)
      PROJECT_ROOT="${2:-}"
      shift 2
      ;;
    --remote-sha)
      REMOTE_SHA="${2:-}"
      shift 2
      ;;
    *)
      printf '未知参数：%s\n' "$1" >&2
      exit 1
      ;;
  esac
done

if [ -z "$SOURCE_ROOT" ] || [ -z "$PROJECT_ROOT" ]; then
  printf '用法：%s --source-root <源目录> --project-root <目标目录> [--remote-sha <40位SHA>]\n' "$0" >&2
  exit 1
fi

is_managed_name() {
  case "$1" in
    src|scripts|public|server|api|functions|worker) return 0 ;;
    *) return 1 ;;
  esac
}

is_protected_name() {
  case "$1" in
    tools|node_modules|.git|dist|.env|.env.*) return 0 ;;
    *) return 1 ;;
  esac
}

assert_regular_path() {
  local target="$1"
  if [ -L "$target" ]; then
    printf '为避免修改符号链接指向的文件，已停止同步：%s\n' "$target" >&2
    exit 1
  fi
}

sha256_file() {
  shasum -a 256 "$1" | awk '{print $1}'
}

copy_file_safe() {
  local src="$1"
  local dest="$2"
  if [ -e "$dest" ]; then
    assert_regular_path "$dest"
    if [ -d "$dest" ]; then
      printf '目标路径是目录而非文件，已停止同步：%s\n' "$dest" >&2
      exit 1
    fi
    if [ ! -w "$dest" ]; then
      chmod u+w "$dest" 2>/dev/null || rm -f "$dest"
    fi
  fi
  cp -p "$src" "$dest"
  chmod u+rw "$dest" 2>/dev/null || true
}

dir_is_empty() {
  local dir="$1"
  local first
  first="$(find "$dir" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null || true)"
  [ -z "$first" ]
}

# Walk only managed trees. Never recursively remove a directory that might
# contain local settings, a nested checkout, or a symlink.
sync_directory() {
  local source_dir="$1"
  local target_dir="$2"
  local is_root="${3:-0}"

  if [ -e "$target_dir" ] || [ -L "$target_dir" ]; then
    assert_regular_path "$target_dir"
    if [ ! -d "$target_dir" ]; then
      printf '目标路径不是目录，已停止同步：%s\n' "$target_dir" >&2
      exit 1
    fi
  fi

  if [ -d "$source_dir" ]; then
    assert_regular_path "$source_dir"
    mkdir -p "$target_dir"

    local entry name dest
    while IFS= read -r -d '' entry; do
      name="$(basename "$entry")"
      [ "$name" = ".DS_Store" ] && continue
      dest="$target_dir/$name"

      if is_protected_name "$name"; then
        if [ "$name" != ".env.example" ] || [ -e "$dest" ] || [ -L "$dest" ]; then
          continue
        fi
      fi

      assert_regular_path "$entry"

      if [ -d "$entry" ]; then
        if [ "$is_root" -eq 0 ] || is_managed_name "$name"; then
          sync_directory "$entry" "$dest" 0
        fi
        continue
      fi

      if [ -e "$dest" ] || [ -L "$dest" ]; then
        assert_regular_path "$dest"
        if [ "$is_root" -eq 1 ] && [ -f "$dest" ]; then
          if [ "$(sha256_file "$dest")" = "$(sha256_file "$entry")" ]; then
            continue
          fi
        fi
      fi

      copy_file_safe "$entry" "$dest"
    done < <(find "$source_dir" -mindepth 1 -maxdepth 1 -print0)
  fi

  if [ -d "$target_dir" ]; then
    local existing name original
    while IFS= read -r -d '' existing; do
      name="$(basename "$existing")"
      if [ "$is_root" -eq 1 ] && ! is_managed_name "$name"; then
        continue
      fi
      if is_protected_name "$name"; then
        continue
      fi
      original="$source_dir/$name"
      if [ -e "$original" ] || [ -L "$original" ]; then
        continue
      fi
      assert_regular_path "$existing"
      if [ -d "$existing" ]; then
        sync_directory "$original" "$existing" 0
        if dir_is_empty "$existing"; then
          rmdir "$existing"
        fi
      elif [ "$is_root" -eq 0 ]; then
        rm -f "$existing"
      fi
    done < <(find "$target_dir" -mindepth 1 -maxdepth 1 -print0)
  fi
}

for required in "package.json" "src" "scripts/macos-bootstrap.sh" "scripts/macos-sync.sh"; do
  if [ ! -e "$SOURCE_ROOT/$required" ]; then
    printf '下载的工作台源码不完整，缺少 %s。\n' "$required" >&2
    exit 1
  fi
done

if [ -e "$PROJECT_ROOT/.git" ]; then
  printf '检测到 Git 工作区，请使用「一键更新工作台_macOS.command」或 git pull 更新。\n' >&2
  exit 1
fi

mkdir -p "$PROJECT_ROOT"
assert_regular_path "$PROJECT_ROOT"

TOOLS_DIR="$PROJECT_ROOT/tools"
MARKER="$TOOLS_DIR/.studio-commit"
mkdir -p "$TOOLS_DIR"
assert_regular_path "$TOOLS_DIR"
rm -f "$MARKER"

sync_directory "$SOURCE_ROOT" "$PROJECT_ROOT" 1

# Restore executable bit for macOS scripts after ZIP extraction or sync.
find "$PROJECT_ROOT" -maxdepth 1 -type f -name '*.command' -exec chmod +x {} + 2>/dev/null || true
find "$PROJECT_ROOT/scripts" -type f -name '*.sh' -exec chmod +x {} + 2>/dev/null || true

if printf '%s' "$REMOTE_SHA" | grep -Eq '^[0-9a-fA-F]{40}$'; then
  printf '%s' "$REMOTE_SHA" > "$MARKER"
fi
