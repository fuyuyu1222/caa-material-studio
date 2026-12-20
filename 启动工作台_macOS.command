#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

# Finder launches .command with a minimal PATH; include common Node / Homebrew / nvm locations.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NVM="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1)"
  if [ -n "$LATEST_NVM" ] && [ -d "$HOME/.nvm/versions/node/$LATEST_NVM/bin" ]; then
    export PATH="$HOME/.nvm/versions/node/$LATEST_NVM/bin:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "============================================================"
  echo "  未检测到 Node.js，无法启动本地工作台。"
  echo "  请先安装 Node.js LTS（建议 18 / 20 / 22 版本）："
  echo "  https://nodejs.org/"
  echo "  安装完成后重新双击本文件即可。"
  echo "============================================================"
  echo ""
  read -r -n 1 -p "按任意键关闭窗口..."
  echo ""
  exit 1
fi

node "scripts/launch-studio.mjs"
EXIT_CODE=$?
echo ""
if [ "$EXIT_CODE" -ne 0 ]; then
  echo "运行过程中出现错误，请查看上方提示信息。"
fi
read -r -n 1 -p "按任意键关闭窗口..."
echo ""
exit "$EXIT_CODE"
