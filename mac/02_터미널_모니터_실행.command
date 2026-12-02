#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -d "$SCRIPT_DIR/widget-mac" ]; then
  ROOT_DIR="$SCRIPT_DIR"
elif [ -d "$SCRIPT_DIR/../widget-mac" ]; then
  ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
else
  echo "widget-mac 폴더를 찾을 수 없습니다 ($SCRIPT_DIR)." >&2
  exit 1
fi
WIDGET_DIR="$ROOT_DIR/widget-mac"
NODE_BIN="$(bash "$WIDGET_DIR/resolve-node.sh")"
RENDER_JS="$ROOT_DIR/collector/render-cli.mjs"

while true; do
  clear
  "$NODE_BIN" "$RENDER_JS" || true
  echo ""
  echo "[안내] 5초마다 자동 갱신됩니다. 종료하려면 Ctrl+C를 누르세요."
  sleep 5
done
