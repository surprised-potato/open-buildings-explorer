#!/usr/bin/env bash
# Installs the local server as a systemd user service (starts when you log in) and the tray indicator
# (starts with your desktop session). Safe to run again. Remove with: tools/self-host/install.sh --uninstall
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
UNIT_DIR="$HOME/.config/systemd/user"
AUTOSTART_DIR="$HOME/.config/autostart"
SERVICE=open-buildings-explorer.service
PORT="${PORT:-8787}"

if [[ "${1:-}" == "--uninstall" ]]; then
  systemctl --user disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT_DIR/$SERVICE" "$AUTOSTART_DIR/open-buildings-explorer-tray.desktop"
  systemctl --user daemon-reload
  pkill -f "$HERE/tray.py" 2>/dev/null || true
  echo "Removed."
  exit 0
fi

NODE="$(command -v node)" || { echo "node not found on PATH" >&2; exit 1; }
[[ -f "$ROOT/dist/index.html" ]] || { echo "Building the app first (npm run build)..."; (cd "$ROOT" && npm run build); }

mkdir -p "$UNIT_DIR" "$AUTOSTART_DIR"
cat > "$UNIT_DIR/$SERVICE" <<UNIT
[Unit]
Description=Open Buildings Explorer (local server)

[Service]
ExecStart="$NODE" "$HERE/server.mjs"
Environment=PORT=$PORT
Environment=HOST=127.0.0.1
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT

cat > "$AUTOSTART_DIR/open-buildings-explorer-tray.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Open Buildings Explorer status
Comment=Tray icon showing whether the local server is running
Exec=env PORT=$PORT /usr/bin/python3 "$HERE/tray.py"
X-GNOME-Autostart-enabled=true
DESKTOP

systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE"
pkill -f "$HERE/tray.py" 2>/dev/null || true
nohup env PORT="$PORT" /usr/bin/python3 "$HERE/tray.py" >/dev/null 2>&1 &
sleep 1
echo "Server: http://127.0.0.1:$PORT/   (status: $(systemctl --user is-active "$SERVICE"))"
echo "Tray icon started; both come back automatically at login."
