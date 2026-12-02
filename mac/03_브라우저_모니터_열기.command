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
STATE_DIR="$HOME/.ai-desk-pet"
LOG_FILE="$STATE_DIR/mac-server.log"

mkdir -p "$STATE_DIR"
NODE_BIN="$(bash "$WIDGET_DIR/resolve-node.sh")"
rm -f "$LOG_FILE"

spawn_detached() {
  local log_file="$1"
  shift
  "$NODE_BIN" -e '
    const fs = require("node:fs");
    const { spawn } = require("node:child_process");
    const [logPath, cmd, ...args] = process.argv.slice(1);
    const fd = fs.openSync(logPath, "w");
    const child = spawn(cmd, args, { detached: true, stdio: ["ignore", fd, fd] });
    fs.closeSync(fd);
    child.unref();
    process.stdout.write(String(child.pid) + "\n");
  ' "$log_file" "$@"
}

SERVER_PID="$(spawn_detached "$LOG_FILE" "$NODE_BIN" "$WIDGET_DIR/server.mjs")"

URL=""
for _ in $(seq 1 50); do
  if [ -f "$LOG_FILE" ]; then
    LINE=$(grep -m1 '^READY ' "$LOG_FILE" 2>/dev/null || true)
    if [ -n "$LINE" ]; then
      URL="${LINE#READY }"
      break
    fi
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "서버 시작 실패. 로그:" >&2
    cat "$LOG_FILE" >&2 || true
    exit 1
  fi
  sleep 0.1
done

if [ -z "$URL" ]; then
  echo "서버 시작 실패." >&2
  kill -TERM "$SERVER_PID" 2>/dev/null || true
  exit 1
fi

if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL"
else
  open "$URL"
fi

echo "브라우저 모니터가 열렸습니다: $URL (서버 PID: $SERVER_PID)"
