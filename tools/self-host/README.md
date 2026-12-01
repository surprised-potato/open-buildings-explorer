# Self-hosting on this PC

Serves the built app (`dist/`) and the data (`public/data/`) from this machine only (127.0.0.1:8787).

- `install.sh` sets it up: a systemd user service (starts when you log in) and a tray icon (autostarts with the desktop).
  `install.sh --uninstall` removes both.
- Tray icon: green tick = running, red cross = stopped. Menu: open in browser, start / restart / stop, hide icon.
- After changing code: `npm run build`, then restart from the tray menu (or `systemctl --user restart open-buildings-explorer`).
- Data is read from `public/data` first, so pipeline output shows up without a rebuild.
- Logs: `journalctl --user -u open-buildings-explorer`.
- To let other devices on your network in, set `HOST=0.0.0.0` in the unit's environment. Default is this PC only.
