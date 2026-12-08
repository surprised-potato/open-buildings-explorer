"""Training tab of the building scan window: build chip datasets, fine-tune YOLO11-seg, compare models.

System Python + GTK 3 only, like the rest of the window. It reads the dataset folders, Ultralytics'
results.csv of each run, the model cards next to the weights and the `jobs` table of the shared state DB;
the work itself runs as `uv run --extra ml python -m ml.buildings.finetune ...` subprocesses.
"""
from __future__ import annotations

import csv
import json
import os
import shutil
import signal
import subprocess
import time
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk, Pango  # noqa: E402

from ml.buildings.scan import state  # noqa: E402

REPO = state.REPO_ROOT
FINETUNE_DIR = REPO / "data" / "buildings" / "ml" / "finetune"
DATASETS_DIR = FINETUNE_DIR / "datasets"
RUNS_DIR = REPO / "build" / "ml_buildings" / "runs"
WEIGHTS_DIR = REPO / "ml" / "buildings" / "weights"
FINETUNED_DIR = WEIGHTS_DIR / "finetuned"
BASES = ["yolo11s-seg.pt", "yolo11m-seg.pt", "yolo11l-seg.pt"]
STARTER_LGUS = "bacolod talisay silay bago murcia candoni sipalay"  # Metro Bacolod + rural Candoni, Sipalay
GPU_CHOICES = [("0,1", "both GPUs"), ("0", "GPU 0"), ("1", "GPU 1")]


def uv() -> str:
    return shutil.which("uv") or str(Path.home() / ".local" / "bin" / "uv")


def fmt_dur(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return ""
    s = int(seconds)
    if s < 3600:
        return f"{s // 60}m {s % 60:02d}s"
    return f"{s // 3600}h {(s % 3600) // 60:02d}m"


def read_results(run_dir: Path) -> list[dict[str, float]]:
    path = run_dir / "results.csv"
    if not path.exists():
        return []
    rows = []
    try:
        with path.open(newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                d = {}
                for k, v in row.items():
                    try:
                        d[(k or "").strip()] = float(v)
                    except (TypeError, ValueError):
                        pass
                if d:
                    rows.append(d)
    except OSError:
        pass
    return rows


def datasets() -> list[dict]:
    out = []
    if not DATASETS_DIR.exists():
        return out
    for root in sorted(DATASETS_DIR.iterdir()):
        if not (root / "data.yaml").exists():
            continue
        d = {"name": root.name}
        for split in ("train", "val", "test"):
            d[split] = sum(1 for _ in (root / "images" / split).glob("*.jpg"))
        try:
            cfg = json.loads((root / "config.json").read_text(encoding="utf-8"))
            if cfg.get("split_by") == "barangay":
                d["lgus"] = f"{' '.join(cfg['lgus'])} (split by barangay)"
            else:
                d["lgus"] = f"train {len(cfg['train'])} LGUs / val {', '.join(cfg['val'])} / test {', '.join(cfg['test'])}"
        except (OSError, ValueError, KeyError):
            d["lgus"] = ""
        out.append(d)
    return out


def runs() -> list[dict]:
    out = []
    if not RUNS_DIR.exists():
        return out
    for run_dir in RUNS_DIR.iterdir():
        info_path = run_dir / "run.json"
        if not info_path.exists():
            continue
        try:
            info = json.loads(info_path.read_text(encoding="utf-8"))
        except ValueError:
            continue
        info["dir"] = run_dir
        info["mtime"] = run_dir.stat().st_mtime
        info["finished"] = (FINETUNED_DIR / f"{run_dir.name}.pt").exists()
        out.append(info)
    return sorted(out, key=lambda r: -r["mtime"])


def models() -> list[dict]:
    out = []
    for p in sorted(WEIGHTS_DIR.glob("*.onnx")) + sorted(FINETUNED_DIR.glob("*.pt")):
        if p.is_symlink():
            continue
        card = {}
        try:
            card = json.loads(p.with_suffix(".json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        out.append({"path": p, "name": p.stem, "card": card})
    return out


class TrainingPage:
    def __init__(self, app) -> None:
        self.app = app
        self.conn = app.conn
        self.procs: list[subprocess.Popen] = []
        self.widget = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.widget.set_border_width(10)

        # ---------------------------------------------------------------- dataset
        frame = Gtk.Frame(label=" 1 · Training chips (Google satellite, zoom 19) ")
        self.widget.pack_start(frame, False, False, 0)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        box.set_border_width(8)
        frame.add(box)
        g = Gtk.Grid(column_spacing=8, row_spacing=6)
        box.pack_start(g, False, False, 0)
        self.ds_name = Gtk.Entry(text="negros")
        self.ds_per = Gtk.SpinButton.new_with_range(20, 2000, 10)
        self.ds_per.set_value(120)
        self.ds_lgus = Gtk.Entry(text=STARTER_LGUS)
        self.ds_lgus.set_hexpand(True)
        self.ds_lgus.set_tooltip_text(
            "LGU slugs, space separated. Each barangay goes wholly to train, val (~10%) or test (~15%). "
            "Using an existing dataset name adds any new LGUs to it; chips already downloaded are kept."
        )
        for col, (label, w) in enumerate((("Name", self.ds_name), ("Chips per LGU", self.ds_per))):
            g.attach(Gtk.Label(label=label, xalign=0), col * 2, 0, 1, 1)
            g.attach(w, col * 2 + 1, 0, 1, 1)
        g.attach(Gtk.Label(label="LGUs", xalign=0), 0, 1, 1, 1)
        g.attach(self.ds_lgus, 1, 1, 3, 1)
        self.btn_chips = Gtk.Button(label="Build / extend chips")
        self.btn_chips.connect("clicked", self.on_build_chips)
        self.btn_chips_stop = Gtk.Button(label="Stop")
        self.btn_chips_stop.connect("clicked", lambda _b: self.stop_job("chips"))
        g.attach(self.btn_chips, 4, 1, 1, 1)
        g.attach(self.btn_chips_stop, 5, 1, 1, 1)
        self.chips_bar = Gtk.ProgressBar(show_text=True)
        box.pack_start(self.chips_bar, False, False, 0)
        self.chips_msg = Gtk.Label(xalign=0)
        self.chips_msg.set_ellipsize(Pango.EllipsizeMode.END)
        box.pack_start(self.chips_msg, False, False, 0)
        self.ds_store = Gtk.ListStore(str, int, int, int, str)
        view = Gtk.TreeView(model=self.ds_store)
        for i, title in enumerate(("Dataset", "Train chips", "Val chips", "Test chips", "LGUs (train / val / test)")):
            r = Gtk.CellRendererText(xalign=1.0 if i in (1, 2, 3) else 0.0)
            view.append_column(Gtk.TreeViewColumn(title, r, text=i))
        view.set_size_request(-1, 70)
        box.pack_start(view, False, False, 0)

        # ---------------------------------------------------------------- training
        frame = Gtk.Frame(label=" 2 · Fine-tune YOLO11-seg ")
        self.widget.pack_start(frame, True, True, 0)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        box.set_border_width(8)
        frame.add(box)
        row = Gtk.Box(spacing=8)
        box.pack_start(row, False, False, 0)
        self.tr_dataset = Gtk.ComboBoxText()
        self.tr_base = Gtk.ComboBoxText()  # Ultralytics bases + earlier fine-tuned models (to fine-tune further)
        self.tr_base.set_tooltip_text("Start from a COCO-pretrained base, or continue from one of your fine-tuned models")
        self._base_ids: list[str] = []
        self.tr_epochs = Gtk.SpinButton.new_with_range(1, 500, 5)
        self.tr_epochs.set_value(60)
        self.tr_gpus = Gtk.ComboBoxText()
        for k, label in GPU_CHOICES:
            self.tr_gpus.append(k, label)
        self.tr_gpus.set_active_id("0,1")
        for label, w in (("Dataset", self.tr_dataset), ("Start from", self.tr_base), ("Epochs", self.tr_epochs),
                         ("On", self.tr_gpus)):
            row.pack_start(Gtk.Label(label=label), False, False, 0)
            row.pack_start(w, False, False, 0)
        self.btn_train = Gtk.Button(label="Train")
        self.btn_train.connect("clicked", self.on_train)
        self.btn_train_stop = Gtk.Button(label="Stop")
        self.btn_train_stop.connect("clicked", lambda _b: self.stop_job("train"))
        self.btn_resume = Gtk.Button(label="Resume last run")
        self.btn_resume.connect("clicked", self.on_resume)
        for b in (self.btn_train, self.btn_train_stop, self.btn_resume):
            row.pack_start(b, False, False, 0)
        self.train_bar = Gtk.ProgressBar(show_text=True)
        box.pack_start(self.train_bar, False, False, 0)
        self.train_msg = Gtk.Label(xalign=0)
        self.train_msg.set_ellipsize(Pango.EllipsizeMode.END)
        box.pack_start(self.train_msg, False, False, 0)
        self.ep_store = Gtk.ListStore(int, str, str, str, str, str, str)
        view = Gtk.TreeView(model=self.ep_store)
        for i, title in enumerate(("Epoch", "Mask mAP50", "Mask mAP50-95", "Precision", "Recall",
                                   "Seg loss (train)", "Seg loss (val)")):
            r = Gtk.CellRendererText(xalign=1.0)
            view.append_column(Gtk.TreeViewColumn(title, r, text=i))
        sc = Gtk.ScrolledWindow()
        sc.set_size_request(-1, 140)
        sc.add(view)
        box.pack_start(sc, True, True, 0)

        # ---------------------------------------------------------------- models
        frame = Gtk.Frame(label=" 3 · Models (scored on the dataset's held-out test chips) ")
        self.widget.pack_start(frame, True, True, 0)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        box.set_border_width(8)
        frame.add(box)
        self.m_store = Gtk.ListStore(str, str, str, str, str, str, str, str, str)
        self.m_view = Gtk.TreeView(model=self.m_store)
        for i, title in enumerate(("Model", "Type", "Tested on", "Precision", "Recall", "F1", "Merged roofs",
                                   "Chips / labels", "In use")):
            r = Gtk.CellRendererText(xalign=1.0 if 3 <= i <= 7 else 0.0)
            c = Gtk.TreeViewColumn(title, r, text=i)
            c.set_resizable(True)
            self.m_view.append_column(c)
        self.m_view.set_tooltip_text(
            "Precision / recall / F1: footprints matched to labels at IoU ≥ 0.5 on the test chips. Labels are "
            "only ~75%+ complete, so precision is a lower bound; compare models, not absolute values. "
            "Merged roofs: detections covering two or more labelled buildings."
        )
        sc = Gtk.ScrolledWindow()
        sc.set_size_request(-1, 110)
        sc.add(self.m_view)
        box.pack_start(sc, True, True, 0)
        row = Gtk.Box(spacing=8)
        box.pack_start(row, False, False, 0)
        b = Gtk.Button(label="Evaluate selected on dataset")
        b.connect("clicked", self.on_evaluate)
        row.pack_start(b, False, False, 0)
        b = Gtk.Button(label="Use selected for scanning")
        b.connect("clicked", self.on_use)
        row.pack_start(b, False, False, 0)
        self.eval_msg = Gtk.Label(xalign=0)
        self.eval_msg.set_ellipsize(Pango.EllipsizeMode.END)
        row.pack_start(self.eval_msg, True, True, 0)

        self._ds_names: list[str] = []
        self._models_sig = None
        self.refresh()
        GLib.timeout_add_seconds(2, self.refresh)

    # ------------------------------------------------------------------ helpers

    def latest_job(self, kind: str) -> dict | None:
        js = state.jobs(self.conn, kind=kind, limit=1)
        return js[0] if js else None

    def launch(self, args: list[str], log_name: str) -> None:
        cmd = [uv(), "run", "--extra", "ml", "python", "-m", "ml.buildings.finetune", *args]
        FINETUNE_DIR.mkdir(parents=True, exist_ok=True)
        log = FINETUNE_DIR / f"{log_name}.log"
        with log.open("a", encoding="utf-8") as fh:
            fh.write(f"\n=== {time.strftime('%Y-%m-%d %H:%M:%S')} {' '.join(cmd)}\n")
            fh.flush()
            self.procs.append(subprocess.Popen(cmd, cwd=REPO, stdout=fh, stderr=subprocess.STDOUT,
                                               stdin=subprocess.DEVNULL, start_new_session=True,
                                               env={**os.environ, "PYTHONUNBUFFERED": "1"}))

    def gpus_free(self, gpus: str) -> bool:
        busy = state.busy_gpus(self.conn)
        clash = [f"GPU {g}: {busy[int(g)]}" for g in gpus.split(",") if g.isdigit() and int(g) in busy]
        if clash:
            self.app.error("Busy — " + "; ".join(clash))
            return False
        return True

    def stop_job(self, kind: str) -> None:
        j = self.latest_job(kind)
        if not j or not j["alive"]:
            return
        state.job_request_stop(self.conn, j["id"])
        if kind != "chips":  # training / eval: stop the whole process group (DDP workers too)
            try:
                os.killpg(os.getpgid(j["pid"]), signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                pass
        self.refresh()

    def selected_model(self) -> dict | None:
        model, it = self.m_view.get_selection().get_selected()
        if it is None:
            return None
        path = model.get_value(it, 0)
        for m in models():
            if m["name"] == path:
                return m
        return None

    # ------------------------------------------------------------------ actions

    def on_build_chips(self, _b) -> None:
        j = self.latest_job("chips")
        if j and j["alive"]:
            return
        name = self.ds_name.get_text().strip() or "negros"
        lgus = self.ds_lgus.get_text().split()
        args = ["chips", "--name", name, "--per-lgu", str(int(self.ds_per.get_value()))]
        if lgus:
            args += ["--lgus", *lgus]
        self.launch(args, f"chips-{name}")
        self.chips_msg.set_text("starting…")

    def on_train(self, _b) -> None:
        ds = self.tr_dataset.get_active_id()
        if not ds:
            self.app.error("Build a chip dataset first.")
            return
        gpus = self.tr_gpus.get_active_id() or "0,1"
        if not self.gpus_free(gpus):
            return
        start = self.tr_base.get_active_id() or "yolo11m-seg.pt"
        start_args = ["--from", start] if start.endswith(".pt") and "/" in start else ["--base", start]
        self.launch(["train", "--dataset", ds, *start_args,
                     "--epochs", str(int(self.tr_epochs.get_value())), "--device", gpus], f"train-{ds}")
        self.train_msg.set_text("starting…")

    def on_resume(self, _b) -> None:
        unfinished = [r for r in runs() if not r["finished"]]
        if not unfinished:
            self.app.error("No stopped run to resume.")
            return
        r = unfinished[0]
        gpus = r.get("device", "0,1")
        if not self.gpus_free(gpus):
            return
        self.launch(["resume", r["run"]], f"train-{r['dataset']}")
        self.train_msg.set_text(f"resuming {r['run']}…")

    def on_evaluate(self, _b) -> None:
        m = self.selected_model()
        ds = self.tr_dataset.get_active_id()
        if not m or not ds:
            self.eval_msg.set_text("select a model, and a dataset in section 2")
            return
        gpu = "0"
        busy = state.busy_gpus(self.conn)
        if 0 in busy and 1 not in busy:
            gpu = "1"
        elif 0 in busy:
            self.app.error("Both GPUs are busy.")
            return
        self.launch(["evaluate", "--model", str(m["path"]), "--dataset", ds, "--gpu", gpu], f"eval-{m['name']}")
        self.eval_msg.set_text(f"evaluating {m['name']} on {ds}…")

    def on_use(self, _b) -> None:
        m = self.selected_model()
        if not m:
            return
        self.app.set_model(Path(m["path"]))
        self.eval_msg.set_text(f"scanning will use {m['name']} (Scan tab → Start)")
        self._models_sig = None

    # ------------------------------------------------------------------ refresh

    def refresh(self) -> bool:
        try:
            self._refresh()
        except Exception as e:  # noqa: BLE001
            self.eval_msg.set_text(f"refresh error: {e}")
        return True

    def _refresh(self) -> None:
        # datasets
        dss = datasets()
        self.ds_store.clear()
        for d in dss:
            self.ds_store.append([d["name"], d["train"], d["val"], d["test"], d["lgus"]])
        names = [d["name"] for d in dss]
        if names != self._ds_names:
            cur = self.tr_dataset.get_active_id()
            self.tr_dataset.remove_all()
            for n in names:
                self.tr_dataset.append(n, n)
            self.tr_dataset.set_active_id(cur if cur in names else (names[-1] if names else None))
            self._ds_names = names

        # chips job
        j = self.latest_job("chips")
        alive = bool(j and j["alive"])
        self.btn_chips.set_sensitive(not alive)
        self.btn_chips_stop.set_sensitive(alive)
        if j:
            total, done = j["total"] or 0, j["done"] or 0
            self.chips_bar.set_fraction(done / total if total else 0.0)
            eta = ""
            if alive and done and total and j["started_at"]:
                eta = f", ~{fmt_dur((time.time() - j['started_at']) / done * (total - done))} left"
            self.chips_bar.set_text(f"{j['name']}: {done}/{total} chips ({j['kept'] or 0} kept, "
                                    f"{j['skipped'] or 0} skipped){eta}" if total else j["name"])
            self.chips_msg.set_text(f"{j['state']} — {j['message'] or ''}")

        # training job + epochs of the newest run
        j = self.latest_job("train")
        alive = bool(j and j["alive"])
        self.btn_train.set_sensitive(not alive)
        self.btn_train_stop.set_sensitive(alive)
        self.btn_resume.set_sensitive(not alive and any(not r["finished"] for r in runs()))
        rs = runs()
        run = next((r for r in rs if j and r["run"] == j["name"]), rs[0] if rs else None)
        rows = read_results(run["dir"]) if run else []
        self.ep_store.clear()
        f = lambda v: "" if v is None else f"{v:.3f}"  # noqa: E731
        for r in rows[::-1]:
            self.ep_store.append([int(r.get("epoch", 0)), f(r.get("metrics/mAP50(M)")), f(r.get("metrics/mAP50-95(M)")),
                                  f(r.get("metrics/precision(M)")), f(r.get("metrics/recall(M)")),
                                  f(r.get("train/seg_loss")), f(r.get("val/seg_loss"))])
        if run:
            total = int(run.get("epochs", 0)) or 1
            done = len(rows)
            self.train_bar.set_fraction(min(1.0, done / total))
            eta = ""
            if alive and done and j and j["started_at"]:
                eta = f", ~{fmt_dur((time.time() - j['started_at']) / done * (total - done))} left"
            self.train_bar.set_text(f"{run['run']}: epoch {done}/{total}{eta}")
        if j:
            self.train_msg.set_text(f"{j['state']} — {j['message'] or ''}")

        # start-from choices: bases, then fine-tuned models newest first
        ms = models()
        tuned = [m for m in ms if m["path"].suffix == ".pt"]
        ids = BASES + [str(m["path"]) for m in sorted(tuned, key=lambda m: -m["path"].stat().st_mtime)]
        if ids != self._base_ids:
            cur = self.tr_base.get_active_id()
            self.tr_base.remove_all()
            for b in BASES:
                self.tr_base.append(b, f"{b} (COCO base)")
            for i in ids[len(BASES):]:
                card = next((m["card"] for m in tuned if str(m["path"]) == i), {})
                f1 = (card.get("last_test") or {}).get("f1")
                self.tr_base.append(i, f"continue {Path(i).stem}" + (f" (F1 {f1:.3f})" if f1 is not None else ""))
            self.tr_base.set_active_id(cur if cur in ids else "yolo11m-seg.pt")
            self._base_ids = ids

        # models (rebuild only when cards change, to keep the selection)
        sig = tuple((m["name"], json.dumps(m["card"].get("last_test"), sort_keys=True)) for m in ms) + (
            str(self.app.model_path),)
        if sig != self._models_sig:
            self._models_sig = sig
            self.m_store.clear()
            in_use = self.app.model_path.resolve()
            for m in ms:
                t = m["card"].get("last_test") or {}
                self.m_store.append([
                    m["name"],
                    "fine-tuned YOLO-seg" if m["path"].suffix == ".pt" else "ONNX (Deepness)",
                    f"{t.get('dataset', '')}/{t.get('split', '')}" if t else "not evaluated",
                    f"{t['precision']:.3f}" if t else "",
                    f"{t['recall']:.3f}" if t else "",
                    f"{t['f1']:.3f}" if t else "",
                    f"{t['merged_rate']:.1%}" if t else "",
                    f"{t['chips']} / {t['labels']:,}" if t else "",
                    "✓" if m["path"].resolve() == in_use else "",
                ])
        j = self.latest_job("eval")
        if j and (j["alive"] or time.time() - (j["finished_at"] or 0) < 600):
            prog = f" {j['done']}/{j['total']}" if j["total"] else ""
            self.eval_msg.set_text(f"{j['state']}{prog} — {j['message'] or ''}")
