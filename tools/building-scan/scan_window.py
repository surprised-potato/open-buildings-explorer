#!/usr/bin/python3
"""Desktop window for the barangay building scanner.

Shows how many barangays have been scanned, and per LGU / barangay how many buildings the model found
against the Overture buildings we already have. Queues barangays and starts or stops scan workers.

Runs on the system Python with GTK 3 (python3-gi), like tools/self-host/tray.py. It needs none of the ML
packages: it reads the shared SQLite state (ml/buildings/scan/state.py, standard library only) once a
second, and runs workers as `uv run --extra ml python -m ml.buildings.scan run ...` subprocesses, which
keep going if the window is closed.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
sys.path.insert(1, str(Path(__file__).resolve().parent))

import gi  # noqa: E402

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk, Pango  # noqa: E402

from ml.buildings.scan import state  # noqa: E402

GPUS = (0, 1)
POLL_SECONDS = 1
IMAGERY = [
    ("esri", "Esri World Imagery (z18)"),
    ("google", "Google satellite (z20, ~2 tiles/s, jittered)"),
]
DEFAULT_MODEL = REPO / "ml" / "buildings" / "weights" / "buildings.onnx"
SETTINGS = state.SCAN_DIR / "settings.json"


def load_settings() -> dict:
    try:
        return json.loads(SETTINGS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_settings(**updates) -> None:
    data = {**load_settings(), **updates}
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS.write_text(json.dumps(data, indent=2), encoding="utf-8")

STATUS_LABEL = {
    "pending": "not scanned",
    "queued": "queued",
    "running": "scanning",
    "done": "done",
    "failed": "failed",
}
STATUS_COLOR = {
    "pending": "#888888",
    "queued": "#2a6fdb",
    "running": "#d48a00",
    "done": "#2e9e44",
    "failed": "#d03b3b",
}
FILTERS = [
    ("all", "All barangays"),
    ("todo", "Not done"),
    ("done", "Done"),
    ("queued", "Queued / scanning"),
    ("failed", "Failed"),
    ("new", "With new candidates"),
]

# store columns
(C_KEY, C_IS_PLACE, C_NAME, C_STATUS, C_TILES, C_BASELINE, C_PUBLISHED, C_DETECTED, C_MATCHED, C_NEW,
 C_PCT, C_IMAGERY, C_TIME, C_RAW, C_COLOR, C_WEIGHT) = range(16)


def fmt_int(n) -> str:
    return "" if n is None or n < 0 else f"{int(n):,}"


def fmt_dur(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return ""
    s = int(seconds)
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m {s % 60:02d}s"
    return f"{s // 3600}h {(s % 3600) // 60:02d}m"


def find_uv() -> str:
    return shutil.which("uv") or str(Path.home() / ".local" / "bin" / "uv")


class ScanWindow(Gtk.Window):
    def __init__(self) -> None:
        super().__init__(title="Building scan — barangay progress")
        self.set_default_size(1180, 760)
        self.conn = state.connect()
        if self.conn.execute("SELECT COUNT(*) FROM barangays").fetchone()[0] == 0:
            state.seed(self.conn)
        self.iters: dict[str, Gtk.TreeIter] = {}
        self.filter_mode = "all"
        saved_model = load_settings().get("model")
        self.model_path: Path = Path(saved_model) if saved_model and Path(saved_model).exists() else DEFAULT_MODEL
        self.procs: dict[int, subprocess.Popen] = {}

        root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        root.set_border_width(10)
        notebook = Gtk.Notebook()
        self.add(notebook)
        notebook.append_page(root, Gtk.Label(label="Scan"))
        from training_tab import TrainingPage  # noqa: E402  (same folder)

        self.training = TrainingPage(self)
        notebook.append_page(self.training.widget, Gtk.Label(label="Training"))

        # ---- headline
        self.headline = Gtk.Label(xalign=0)
        root.pack_start(self.headline, False, False, 0)
        self.progress = Gtk.ProgressBar(show_text=True)
        root.pack_start(self.progress, False, False, 0)
        self.totals = Gtk.Label(xalign=0)
        self.totals.set_line_wrap(True)
        root.pack_start(self.totals, False, False, 0)

        # ---- workers
        wframe = Gtk.Frame(label=" Workers ")
        wgrid = Gtk.Grid(column_spacing=10, row_spacing=6)
        wgrid.set_border_width(8)
        wframe.add(wgrid)
        root.pack_start(wframe, False, False, 0)

        wgrid.attach(Gtk.Label(label="Imagery", xalign=0), 0, 0, 1, 1)
        self.imagery_combo = Gtk.ComboBoxText()
        for key, label in IMAGERY:
            self.imagery_combo.append(key, label)
        self.imagery_combo.set_active_id("esri")
        wgrid.attach(self.imagery_combo, 1, 0, 2, 1)
        model_btn = Gtk.Button(label="Model…")
        model_btn.connect("clicked", self.on_choose_model)
        wgrid.attach(model_btn, 3, 0, 1, 1)
        self.model_label = Gtk.Label(xalign=0)
        self.model_label.set_ellipsize(Pango.EllipsizeMode.MIDDLE)
        wgrid.attach(self.model_label, 4, 0, 2, 1)

        self.worker_widgets: dict[int, dict[str, Gtk.Widget]] = {}
        for i, gpu in enumerate(GPUS, start=1):
            name = Gtk.Label(label=f"GPU {gpu}", xalign=0)
            status = Gtk.Label(xalign=0)
            status.set_ellipsize(Pango.EllipsizeMode.END)
            status.set_hexpand(True)
            bar = Gtk.ProgressBar(show_text=True)
            bar.set_size_request(260, -1)
            start = Gtk.Button(label="Start")
            start.connect("clicked", self.on_start, gpu)
            stop = Gtk.Button(label="Stop")
            stop.connect("clicked", self.on_stop, gpu)
            log_btn = Gtk.Button(label="Log")
            log_btn.connect("clicked", self.on_log, gpu)
            wgrid.attach(name, 0, i, 1, 1)
            wgrid.attach(start, 1, i, 1, 1)
            wgrid.attach(stop, 2, i, 1, 1)
            wgrid.attach(bar, 3, i, 1, 1)
            wgrid.attach(status, 4, i, 1, 1)
            wgrid.attach(log_btn, 5, i, 1, 1)
            self.worker_widgets[gpu] = {"status": status, "bar": bar, "start": start, "stop": stop}

        # ---- actions
        actions = Gtk.Box(spacing=6)
        root.pack_start(actions, False, False, 0)
        for label, cb in (
            ("Queue selected", self.on_queue_selected),
            ("Queue all not scanned", self.on_queue_all),
            ("Re-scan selected", self.on_rescan_selected),
            ("Unqueue selected", self.on_unqueue_selected),
            ("Open in QGIS", self.on_open_qgis),
            ("Export LGU", self.on_export),
        ):
            b = Gtk.Button(label=label)
            b.connect("clicked", cb)
            actions.pack_start(b, False, False, 0)
        self.filter_combo = Gtk.ComboBoxText()
        for key, label in FILTERS:
            self.filter_combo.append(key, label)
        self.filter_combo.set_active_id("all")
        self.filter_combo.connect("changed", self.on_filter_changed)
        actions.pack_end(self.filter_combo, False, False, 0)
        actions.pack_end(Gtk.Label(label="Show"), False, False, 0)

        # ---- tree
        self.store = Gtk.TreeStore(str, bool, str, str, str, int, int, int, int, int, float, str, str, str, str, int)
        self.filtered = self.store.filter_new()
        self.filtered.set_visible_func(self.row_visible)
        self.sorted = Gtk.TreeModelSort(model=self.filtered)
        self.view = Gtk.TreeView(model=self.sorted)
        self.view.get_selection().set_mode(Gtk.SelectionMode.MULTIPLE)
        self.view.connect("row-activated", lambda *_: self.on_open_qgis(None))
        self.view.set_enable_search(True)
        self.view.set_search_column(C_NAME)

        def text_col(title, col, sort_col=None, expand=False, numeric=False):
            r = Gtk.CellRendererText()
            if numeric:
                r.set_property("xalign", 1.0)
            c = Gtk.TreeViewColumn(title, r, text=col, weight=C_WEIGHT)
            c.set_sort_column_id(sort_col if sort_col is not None else col)
            c.set_resizable(True)
            c.set_expand(expand)
            return c, r

        c, _ = text_col("LGU / barangay", C_NAME, expand=True)
        self.view.append_column(c)
        r = Gtk.CellRendererText()
        c = Gtk.TreeViewColumn("Status", r, text=C_STATUS, foreground=C_COLOR, weight=C_WEIGHT)
        c.set_sort_column_id(C_RAW)
        self.view.append_column(c)
        c, _ = text_col("Tiles", C_TILES, numeric=True)
        self.view.append_column(c)
        for title, col in (
            ("Baseline", C_BASELINE),
            ("Published", C_PUBLISHED),
            ("Detected", C_DETECTED),
            ("Matched", C_MATCHED),
            ("New", C_NEW),
        ):
            r = Gtk.CellRendererText(xalign=1.0)
            c = Gtk.TreeViewColumn(title, r, weight=C_WEIGHT)
            c.set_cell_data_func(r, self.render_int, col)
            c.set_sort_column_id(col)
            c.set_resizable(True)
            self.view.append_column(c)
        r = Gtk.CellRendererText(xalign=1.0)
        c = Gtk.TreeViewColumn("+%", r, weight=C_WEIGHT)
        c.set_cell_data_func(r, self.render_pct, C_PCT)
        c.set_sort_column_id(C_PCT)
        self.view.append_column(c)
        for title, col in (("Imagery", C_IMAGERY), ("Time", C_TIME)):
            c, _ = text_col(title, col)
            self.view.append_column(c)

        self.view.set_tooltip_text(
            "Baseline: Overture buildings with their centroid in the barangay (counted by the scan). "
            "Published: building_count in the app's boundaries.geojson. New: detections not on any known "
            "building. +%: new / baseline. Double-click a scanned barangay to open it in QGIS."
        )
        scroll = Gtk.ScrolledWindow()
        scroll.add(self.view)
        root.pack_start(scroll, True, True, 0)

        self.footer = Gtk.Label(xalign=0)
        root.pack_start(self.footer, False, False, 0)

        self.update_model_label()
        self.refresh()
        GLib.timeout_add_seconds(POLL_SECONDS, self.refresh)
        self.connect("destroy", Gtk.main_quit)

    # ------------------------------------------------------------------------------ rendering helpers

    @staticmethod
    def render_int(_col, cell, model, it, col):
        cell.set_property("text", fmt_int(model.get_value(it, col)))

    @staticmethod
    def render_pct(_col, cell, model, it, col):
        v = model.get_value(it, col)
        cell.set_property("text", "" if v < -0.5 else f"+{v:.1f}%")

    def row_visible(self, model, it, _data) -> bool:
        if model.get_value(it, C_IS_PLACE) or self.filter_mode == "all":
            return True
        raw = model.get_value(it, C_RAW)
        if self.filter_mode == "todo":
            return raw != "done"
        if self.filter_mode == "queued":
            return raw in ("queued", "running")
        if self.filter_mode == "new":
            return model.get_value(it, C_NEW) > 0
        return raw == self.filter_mode

    def update_model_label(self) -> None:
        p = self.model_path
        try:
            shown = str(p.relative_to(REPO))
        except ValueError:
            shown = str(p)
        self.model_label.set_markup(
            f"{GLib.markup_escape_text(shown)}" if p.exists()
            else f"<span foreground='#d03b3b'>{GLib.markup_escape_text(shown)} (missing: see ml/buildings/scan/README.md)</span>"
        )

    # ------------------------------------------------------------------------------ refresh

    def set_row(self, key: str, parent, values: dict) -> None:
        it = self.iters.get(key)
        if it is None:
            it = self.store.append(parent)
            self.iters[key] = it
            self.store.set_value(it, C_KEY, key)
        cols = list(values.keys())
        self.store.set(it, cols, [values[c] for c in cols])

    def refresh(self) -> bool:
        try:
            self._refresh()
        except Exception as e:  # keep polling even if one read fails (DB busy, file mid-write)
            self.footer.set_text(f"refresh error: {e}")
        return True

    def _refresh(self) -> None:
        s = state.summary(self.conn)
        total, done = s["total"], s["done"]
        self.headline.set_markup(
            f"<span size='x-large' weight='bold'>Scanned {done:,} / {total:,} barangays</span>"
        )
        self.progress.set_fraction(done / total if total else 0.0)
        self.progress.set_text(f"{100.0 * done / total:.1f}%" if total else "0%")

        workers = {w["gpu"]: w for w in state.workers(self.conn)}
        alive = sum(1 for w in workers.values() if w["alive"])
        eta = ""
        if s["sec_per_km2"] and s["km2_left"]:
            eta = f" · queue ETA ~{fmt_dur(s['km2_left'] * s['sec_per_km2'] / max(1, alive))}" + (
                "" if alive else " (no worker running)"
            )
        pct = 100.0 * s["new_candidates"] / s["baseline"] if s["baseline"] else 0.0
        self.totals.set_markup(
            f"In scanned barangays: baseline <b>{s['baseline']:,}</b> · published {s['published']:,} · "
            f"detected <b>{s['detected']:,}</b> · matched {s['matched']:,} · "
            f"<b><span foreground='#d48a00'>new candidates {s['new_candidates']:,} (+{pct:.1f}%)</span></b>"
            f"   |   queued {s['queued']:,} · scanning {s['running']:,} · failed {s['failed']:,}{eta}"
        )

        rows = state.barangay_rows(self.conn)
        running_by_gpu = {r["worker_gpu"]: r for r in rows if r["status"] == "running"}
        for gpu, wd in self.worker_widgets.items():
            w = workers.get(gpu)
            is_alive = bool(w and w["alive"])
            proc = self.procs.get(gpu)
            starting = proc is not None and proc.poll() is None and not is_alive
            wd["start"].set_sensitive(not is_alive and not starting)
            wd["stop"].set_sensitive(is_alive and not (w and w["stop_requested"]))
            cur = running_by_gpu.get(gpu)
            if cur and is_alive:
                tt, td = cur["tiles_total"] or 0, cur["tiles_done"] or 0
                wd["bar"].set_fraction(td / tt if tt else 0.0)
                eta_b = ""
                if tt and td and cur["started_at"]:
                    per = (time.time() - cur["started_at"]) / td
                    eta_b = f", ~{fmt_dur(per * (tt - td))} left"
                wd["bar"].set_text(f"{cur['name']}: tile {td}/{tt}{eta_b}")
            else:
                wd["bar"].set_fraction(0.0)
                wd["bar"].set_text("")
            if starting:
                msg = "starting…"
            elif w is None:
                msg = "never started"
            elif is_alive:
                msg = ("stopping after this tile… " if w["stop_requested"] else "") + (w["message"] or "running")
            else:
                msg = f"stopped — {w['message']}" if w["message"] else "stopped"
            wd["status"].set_text(f"{w['imagery'] if w and is_alive else ''}  {msg}".strip())

        places = {p["place"]: p for p in state.place_rows(self.conn)}
        for slug, p in places.items():
            base = p["baseline"] or 0
            newc = p["new_candidates"] or 0
            self.set_row(
                slug,
                None,
                {
                    C_IS_PLACE: True,
                    C_NAME: slug,
                    C_STATUS: f"{p['done'] or 0}/{p['total']} scanned",
                    C_TILES: "",
                    C_BASELINE: base if p["done"] else -1,
                    C_PUBLISHED: p["published_all"] if p["published_all"] is not None else -1,
                    C_DETECTED: (p["detected"] or 0) if p["done"] else -1,
                    C_MATCHED: (p["matched"] or 0) if p["done"] else -1,
                    C_NEW: newc if p["done"] else -1,
                    C_PCT: 100.0 * newc / base if base else -1.0,
                    C_IMAGERY: "",
                    C_TIME: "",
                    C_RAW: "done" if p["done"] == p["total"] else ("running" if p["running"] else "pending"),
                    C_COLOR: "#2e9e44" if p["done"] == p["total"] else ("#d48a00" if p["running"] else "#444444"),
                    C_WEIGHT: 700,
                },
            )
        for r in rows:
            st = r["status"]
            done_row = st == "done"
            tiles = ""
            if r["tiles_total"]:
                tiles = f"{r['tiles_done'] or 0}/{r['tiles_total']}"
                if r["tiles_skipped"]:
                    tiles += f" ({r['tiles_skipped']} no img)"
            dur = None
            if r["started_at"]:
                end = r["finished_at"] if st in ("done", "failed") else (time.time() if st == "running" else None)
                dur = (end - r["started_at"]) if end else None
            base = r["baseline_count"] if done_row else None
            status_text = STATUS_LABEL.get(st, st)
            if st == "failed" and r["error"]:
                status_text = f"failed: {r['error'][:60]}"
            self.set_row(
                f"{r['place']}\t{r['brgy_id']}",
                self.iters[r["place"]],
                {
                    C_IS_PLACE: False,
                    C_NAME: r["name"],
                    C_STATUS: status_text,
                    C_TILES: tiles,
                    C_BASELINE: base if base is not None else -1,
                    C_PUBLISHED: r["published_count"] if r["published_count"] is not None else -1,
                    C_DETECTED: r["detected"] if done_row and r["detected"] is not None else -1,
                    C_MATCHED: r["matched"] if done_row and r["matched"] is not None else -1,
                    C_NEW: r["new_candidates"] if done_row and r["new_candidates"] is not None else -1,
                    C_PCT: 100.0 * r["new_candidates"] / base if done_row and base else -1.0,
                    C_IMAGERY: r["imagery"] or "",
                    C_TIME: fmt_dur(dur),
                    C_RAW: st,
                    C_COLOR: STATUS_COLOR.get(st, "#444444"),
                    C_WEIGHT: 400,
                },
            )
        self.filtered.refilter()
        self.footer.set_text(
            f"State: {state.DEFAULT_DB.relative_to(REPO)} · results: {state.SCAN_DIR.relative_to(REPO)}/<place>/<id>.geojson"
            + (f" · {s['sec_per_tile']:.1f} s/tile average" if s["sec_per_tile"] else "")
        )

    # ------------------------------------------------------------------------------ selection

    def selected(self) -> tuple[list[str], list[tuple[str, str]]]:
        """(places selected as whole LGUs, (place, brgy_id) pairs selected individually)."""
        model, paths = self.view.get_selection().get_selected_rows()
        places, brgys = [], []
        for path in paths:
            key = model[path][C_KEY]
            if "\t" in key:
                p, b = key.split("\t", 1)
                brgys.append((p, b))
            else:
                places.append(key)
        return places, brgys

    def _queue(self, rescan: bool) -> None:
        places, brgys = self.selected()
        n = 0
        for p in places:
            n += state.queue(self.conn, place=p, rescan=rescan)
        by_place: dict[str, list[str]] = {}
        for p, b in brgys:
            if p not in places:
                by_place.setdefault(p, []).append(b)
        for p, ids in by_place.items():
            n += state.queue(self.conn, place=p, brgy_ids=ids, rescan=rescan)
        self.footer.set_text(f"queued {n} barangay(s)")
        self.refresh()

    def on_queue_selected(self, _b) -> None:
        self._queue(rescan=False)

    def on_rescan_selected(self, _b) -> None:
        self._queue(rescan=True)

    def on_queue_all(self, _b) -> None:
        n = state.queue(self.conn)
        self.footer.set_text(f"queued {n} barangay(s)")
        self.refresh()

    def on_unqueue_selected(self, _b) -> None:
        places, brgys = self.selected()
        n = sum(state.unqueue(self.conn, place=p) for p in places)
        by_place: dict[str, list[str]] = {}
        for p, b in brgys:
            by_place.setdefault(p, []).append(b)
        for p, ids in by_place.items():
            n += state.unqueue(self.conn, place=p, brgy_ids=ids)
        self.footer.set_text(f"unqueued {n} barangay(s)")
        self.refresh()

    def on_filter_changed(self, combo) -> None:
        self.filter_mode = combo.get_active_id() or "all"
        self.filtered.refilter()

    # ------------------------------------------------------------------------------ workers

    def set_model(self, path: Path) -> None:
        self.model_path = path
        save_settings(model=str(path))
        self.update_model_label()

    def on_choose_model(self, _b) -> None:
        dlg = Gtk.FileChooserDialog(title="Building model (.onnx or fine-tuned .pt)", parent=self, action=Gtk.FileChooserAction.OPEN)
        dlg.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
        f = Gtk.FileFilter()
        f.set_name("Building models")
        f.add_pattern("*.onnx")
        f.add_pattern("*.pt")
        dlg.add_filter(f)
        dlg.set_current_folder(str(self.model_path.parent if self.model_path.parent.exists() else REPO))
        if dlg.run() == Gtk.ResponseType.OK:
            self.set_model(Path(dlg.get_filename()))
        dlg.destroy()

    def log_path(self, gpu: int) -> Path:
        return state.SCAN_DIR / f"worker-{gpu}.log"

    def on_start(self, _b, gpu: int) -> None:
        busy = state.busy_gpus(self.conn)
        if gpu in busy:
            self.error(f"GPU {gpu} is busy: {busy[gpu]}.")
            return
        if not self.model_path.exists():
            self.error(f"No model at {self.model_path}.\nSee ml/buildings/scan/README.md for downloading one.")
            return
        if state.summary(self.conn)["queued"] == 0:
            self.error("Nothing is queued. Select barangays or LGUs and press “Queue selected” first.")
            return
        imagery = self.imagery_combo.get_active_id() or "esri"
        cmd = [
            find_uv(), "run", "--extra", "ml", "python", "-m", "ml.buildings.scan", "run",
            "--gpu", str(gpu), "--imagery", imagery, "--model", str(self.model_path),
        ]
        log = self.log_path(gpu)
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open("a", encoding="utf-8") as fh:
            fh.write(f"\n=== {time.strftime('%Y-%m-%d %H:%M:%S')} {' '.join(cmd)}\n")
            fh.flush()
            self.procs[gpu] = subprocess.Popen(
                cmd, cwd=REPO, stdout=fh, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                start_new_session=True,  # keeps scanning if the window is closed
                env={**os.environ, "PYTHONUNBUFFERED": "1"},
            )
        self.refresh()

    def on_stop(self, _b, gpu: int) -> None:
        state.request_stop(self.conn, gpu)
        self.refresh()

    def on_log(self, _b, gpu: int) -> None:
        path = self.log_path(gpu)
        if path.exists():
            subprocess.Popen(["xdg-open", str(path)], start_new_session=True)
        else:
            self.footer.set_text(f"no log yet at {path}")

    # ------------------------------------------------------------------------------ results

    def on_open_qgis(self, _b) -> None:
        places, brgys = self.selected()
        files: list[str] = []
        for r in state.barangay_rows(self.conn):
            if r["status"] != "done" or not r["out_path"]:
                continue
            if r["place"] in places or (r["place"], r["brgy_id"]) in brgys:
                files.append(str(REPO / r["out_path"]))
        if not files:
            self.footer.set_text("select scanned barangays (or an LGU with scanned barangays) to open")
            return
        qgis = shutil.which("qgis")
        cmd = [qgis, *files] if qgis else ["xdg-open", files[0]]
        subprocess.Popen(cmd, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.footer.set_text(f"opening {len(files)} file(s) in {'QGIS' if qgis else 'the default app'}")

    def on_export(self, _b) -> None:
        places, brgys = self.selected()
        targets = sorted(set(places) | {p for p, _ in brgys})
        if not targets:
            self.footer.set_text("select an LGU to export its new candidates")
            return
        cmd = [find_uv(), "run", "--extra", "ml", "python", "-m", "ml.buildings.scan", "export"]
        out = []
        for p in targets:
            res = subprocess.run([*cmd, "--place", p], cwd=REPO, capture_output=True, text=True)
            out.append((res.stdout or res.stderr).strip().splitlines()[-1] if (res.stdout or res.stderr) else p)
        self.footer.set_text(" · ".join(out))

    def error(self, text: str) -> None:
        dlg = Gtk.MessageDialog(parent=self, flags=0, message_type=Gtk.MessageType.WARNING,
                                buttons=Gtk.ButtonsType.OK, text=text)
        dlg.run()
        dlg.destroy()


def main() -> None:
    win = ScanWindow()
    win.show_all()
    Gtk.main()


if __name__ == "__main__":
    main()
