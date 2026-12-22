#!/usr/bin/env bash
set -u

# Parse the whole function before the updater can replace this file.
main() {
  local script_dir exit_code
  script_dir="$(cd "$(dirname "$0")" && pwd)"
  cd "$script_dir" || exit 1

  /bin/bash "$script_dir/scripts/macos-bootstrap.sh" --project-root "$script_dir" --update-only "$@"
  exit_code=$?

  printf '\n'
  if [ "$exit_code" -ne 0 ]; then
    printf '更新未完成，请查看上方提示后重试。\n'
  else
    printf '更新检查已结束。需要启动时请双击「启动工作台_macOS.command」。\n'
  fi
  if [ -t 0 ]; then
    read -r -n 1 -p "按任意键关闭窗口..." || true
    printf '\n'
  fi
  exit "$exit_code"
}

main "$@"
