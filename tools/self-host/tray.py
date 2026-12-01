#!/usr/bin/python3
"""System tray indicator for the local Open Buildings Explorer server.

Green tick = the server answers on /__health; red cross = it does not. The menu opens the app, starts, restarts
or stops the systemd user service, and quits the indicator. Uses the system's libayatana-appindicator through
ctypes, so it needs only python3-gi and GTK 3 (no extra packages).
"""
from __future__ import annotations

import ctypes
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk  # noqa: E402

SERVICE = "open-buildings-explorer.service"
PORT = int(os.environ.get("PORT", "8787"))
URL = f"http://127.0.0.1:{PORT}/"
ICONS = str(Path(__file__).resolve().parent / "icons")
POLL_SECONDS = 3


def load_indicator_lib() -> ctypes.CDLL:
    for name in ("libayatana-appindicator3.so.1", "libappindicator3.so.1"):
        try:
            lib = ctypes.CDLL(name)
            break
        except OSError:
            continue
    else:
        sys.exit("No appindicator library found (install libayatana-appindicator3-1)")
    lib.app_indicator_new_with_path.restype = ctypes.c_void_p
    lib.app_indicator_new_with_path.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p]
    lib.app_indicator_set_status.argtypes = [ctypes.c_void_p, ctypes.c_int]
    lib.app_indicator_set_menu.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    lib.app_indicator_set_icon_full.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
    lib.app_indicator_set_title.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    return lib


def gobject_pointer(obj: object) -> int:
    """The C pointer behind a PyGObject wrapper (the pointer follows the 16-byte PyObject header)."""
    return ctypes.c_void_p.from_address(id(obj) + 16).value


def health() -> dict | None:
    try:
        with urllib.request.urlopen(f"{URL}__health", timeout=0.8) as r:
            return json.loads(r.read())
    except Exception:
        return None


def systemctl(*args: str) -> None:
    subprocess.Popen(["systemctl", "--user", *args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


class Tray:
    def __init__(self) -> None:
        self.lib = load_indicator_lib()
        self.ind = self.lib.app_indicator_new_with_path(b"open-buildings-explorer", b"obe-stopped", 0, ICONS.encode())
        self.lib.app_indicator_set_status(self.ind, 1)  # active
        self.lib.app_indicator_set_title(self.ind, b"Open Buildings Explorer")

        self.menu = Gtk.Menu()
        self.status_item = Gtk.MenuItem(label="Checking...")
        self.status_item.set_sensitive(False)
        self.menu.append(self.status_item)
        self.menu.append(Gtk.SeparatorMenuItem())
        self._item("Open in browser", lambda *_: subprocess.Popen(["xdg-open", URL]))
        self.menu.append(Gtk.SeparatorMenuItem())
        self._item("Start server", lambda *_: systemctl("start", SERVICE))
        self._item("Restart server", lambda *_: systemctl("restart", SERVICE))
        self._item("Stop server", lambda *_: systemctl("stop", SERVICE))
        self.menu.append(Gtk.SeparatorMenuItem())
        self._item("Hide this icon", lambda *_: Gtk.main_quit())
        self.menu.show_all()
        self.lib.app_indicator_set_menu(self.ind, gobject_pointer(self.menu))

        self.running: bool | None = None
        self.poll()
        GLib.timeout_add_seconds(POLL_SECONDS, self.poll)

    def _item(self, label: str, handler) -> None:
        item = Gtk.MenuItem(label=label)
        item.connect("activate", handler)
        self.menu.append(item)

    def poll(self) -> bool:
        info = health()
        running = info is not None
        if running != self.running:
            self.running = running
            icon = b"obe-running" if running else b"obe-stopped"
            self.lib.app_indicator_set_icon_full(self.ind, icon, b"Server running" if running else b"Server stopped")
        if info is not None:
            self.status_item.set_label(f"Running at {URL}")
        else:
            self.status_item.set_label("Stopped")
        return True


if __name__ == "__main__":
    Tray()
    Gtk.main()
