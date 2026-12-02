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
PID_FILE="$STATE_DIR/mac-pet.pid"
LOG_FILE="$STATE_DIR/mac-server.log"
UI_LOG_FILE="$STATE_DIR/mac-ui.log"
SERVER_INFO_FILE="$STATE_DIR/mac-server.json"

mkdir -p "$STATE_DIR"

if [ -f "$PID_FILE" ]; then
  OLD_PID=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "AI Desk Pet 위젯이 이미 실행 중입니다 (PID: $OLD_PID)."
    echo "상단 메뉴바(🤖 AI) 또는 바탕화면 펫을 확인해 주세요."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

NODE_BIN="$(bash "$WIDGET_DIR/resolve-node.sh")"

if [ -f "$SERVER_INFO_FILE" ]; then
  OLD_SRV_PID=$("$NODE_BIN" -e 'try { const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (d && d.pid) console.log(d.pid); } catch {}' "$SERVER_INFO_FILE" 2>/dev/null || true)
  if [ -n "$OLD_SRV_PID" ] && kill -0 "$OLD_SRV_PID" 2>/dev/null; then
    if ps -p "$OLD_SRV_PID" -o args= 2>/dev/null | grep -q 'widget-mac/server\.mjs'; then
      kill -TERM "$OLD_SRV_PID" 2>/dev/null || true
      sleep 0.3
    fi
  fi
  rm -f "$SERVER_INFO_FILE"
fi

rm -f "$LOG_FILE" "$UI_LOG_FILE"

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
  echo "서버 응답 시간 초과." >&2
  kill -TERM "$SERVER_PID" 2>/dev/null || true
  exit 1
fi

UI_PID="$(spawn_detached "$UI_LOG_FILE" /usr/bin/osascript -l JavaScript "$WIDGET_DIR/desk-pet-window.jxa" "$URL" "$SERVER_PID" "$NODE_BIN" "$WIDGET_DIR/server.mjs")"

UI_STARTED=0
for _ in $(seq 1 60); do
  if [ -f "$UI_LOG_FILE" ] && grep -q '^UI_READY' "$UI_LOG_FILE" 2>/dev/null; then
    UI_STARTED=1
    break
  fi
  if ! kill -0 "$UI_PID" 2>/dev/null; then
    echo "AI Desk Pet UI 시작 실패. 로그:" >&2
    cat "$UI_LOG_FILE" >&2 || true
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    rm -f "$PID_FILE"
    exit 1
  fi
  sleep 0.1
done

if [ "$UI_STARTED" -ne 1 ]; then
  echo "AI Desk Pet UI 응답 시간 초과. 로그:" >&2
  cat "$UI_LOG_FILE" >&2 || true
  kill -TERM "$UI_PID" "$SERVER_PID" 2>/dev/null || true
  rm -f "$PID_FILE"
  exit 1
fi

echo "$UI_PID" > "$PID_FILE"

echo "AI Desk Pet 위젯을 실행했습니다 ($URL)."
echo "상단 메뉴바(🤖 AI)와 화면 우측 하단 펫을 확인해 주세요. (UI 로그: $UI_LOG_FILE)"
echo "이 터미널 창은 닫으셔도 위젯은 계속 실행됩니다."
