#!/usr/bin/env bash
# Adds "Building scan" to the desktop's application menu. The window runs on the system Python with
# GTK 3 (python3-gi); workers it starts use the project's uv environment.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$APPS_DIR"

cat > "$APPS_DIR/open-buildings-explorer-building-scan.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Building scan
Comment=Barangay-by-barangay building detection progress (Open Buildings Explorer)
Exec=env PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin /usr/bin/python3 "$HERE/scan_window.py"
Icon=find-location
Terminal=false
Categories=Science;Geography;
DESKTOP

update-desktop-database "$APPS_DIR" 2>/dev/null || true
echo "Installed: look for “Building scan” in the application menu."
