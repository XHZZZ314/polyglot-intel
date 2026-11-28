#!/usr/bin/env bash
set -euo pipefail

# Yudu (Polyglot Intel) Mac mini 24x7 Worker Installer (Priority = 10 primary node)
REPO_ROOT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
WORKER_DIR="$REPO_ROOT/services/worker"
VENV_PYTHON="$WORKER_DIR/.venv/bin/python"
WORKER_PORT="${WORKER_PORT:-8787}"
NODE_PRIORITY="${NODE_PRIORITY:-10}"
PLIST_PATH="$HOME/Library/LaunchAgents/com.yudu.worker.plist"
LOG_DIR="$HOME/Library/Logs/yudu"

mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents"

if [[ ! -x "$VENV_PYTHON" ]]; then
  echo "[ERROR] Python 3.13 venv not found at $VENV_PYTHON" >&2
  echo "Create it via: cd '$WORKER_DIR' && python3.13 -m venv .venv && .venv/bin/pip install -e ." >&2
  exit 1
fi

# 1. Configure tailnet-only HTTPS via Tailscale Serve (NEVER Funnel)
TAILSCALE_URL=""
if command -v tailscale >/dev/null 2>&1; then
  DNS_NAME="$(tailscale status --json | "$VENV_PYTHON" -c "import sys,json; print(json.load(sys.stdin).get('Self',{}).get('DNSName','').rstrip('.'))")"
  if [[ -n "$DNS_NAME" ]]; then
    TAILSCALE_URL="https://$DNS_NAME"
    tailscale serve --bg "http://127.0.0.1:$WORKER_PORT" || true
  fi
fi

# 2. Update non-secret node settings in .env
ENV_FILE="$REPO_ROOT/.env"
if [[ -f "$ENV_FILE" ]]; then
  "$VENV_PYTHON" - "$ENV_FILE" "$NODE_PRIORITY" "$TAILSCALE_URL" <<'PY'
import pathlib, re, sys
p = pathlib.Path(sys.argv[1])
prio, ts_url = sys.argv[2], sys.argv[3]
text = p.read_text(encoding="utf-8")
updates = {
    "ENABLE_BACKGROUND_SCHEDULER": "true",
    "NODE_PRIORITY": prio,
    "SCHEDULE_TIMEZONE": "Asia/Shanghai",
}
if ts_url:
    updates["TAILSCALE_URL"] = ts_url
for k, v in updates.items():
    if re.search(rf"^\s*{re.escape(k)}\s*=", text, re.M):
        text = re.sub(rf"^\s*{re.escape(k)}\s*=.*$", f"{k}={v}", text, flags=re.M)
    else:
        text = text.rstrip() + f"\n{k}={v}\n"
p.write_text(text, encoding="utf-8")
PY
fi

# 3. Write macOS LaunchAgent plist (KeepAlive + RunAtLoad)
cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.yudu.worker</string>
  <key>WorkingDirectory</key>
  <string>$WORKER_DIR</string>
  <key>ProgramArguments</key>
  <array>
    <string>$VENV_PYTHON</string>
    <string>-m</string>
    <string>uvicorn</string>
    <string>server:app</string>
    <string>--host</string>
    <string>127.0.0.1</string>
    <string>--port</string>
    <string>$WORKER_PORT</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>15</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/worker.stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/worker.stderr.log</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load -w "$PLIST_PATH"

echo "[OK] Installed LaunchAgent $PLIST_PATH (NODE_PRIORITY=$NODE_PRIORITY)"
sleep 2
curl -fsS "http://127.0.0.1:$WORKER_PORT/health" && echo ""
if [[ -n "$TAILSCALE_URL" ]]; then
  echo "[OK] Tailscale HTTPS URL: $TAILSCALE_URL/health"
fi
