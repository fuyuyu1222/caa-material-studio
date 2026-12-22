#!/usr/bin/env bash
set -u

# Parse the whole function before the updater can replace this file.
main() {
  local script_dir exit_code
  script_dir="$(cd "$(dirname "$0")" && pwd)"
  cd "$script_dir" || exit 1

  /bin/bash "$script_dir/scripts/macos-bootstrap.sh" --project-root "$script_dir" --setup-only "$@"
  exit_code=$?

  printf '\n'
  if [ "$exit_code" -ne 0 ]; then
    printf '环境配置未完成，请查看上方提示信息。\n'
  fi
  if [ -t 0 ]; then
    read -r -n 1 -p "按任意键关闭窗口..." || true
    printf '\n'
  fi
  exit "$exit_code"
}

main "$@"
