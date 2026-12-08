"""Fine-tune YOLO11-seg on a chip dataset and publish the result for the scanner.

Each run lives in build/ml_buildings/runs/<run>/ (Ultralytics output: weights/, results.csv, plots). The
best checkpoint is copied to ml/buildings/weights/finetuned/<run>.pt next to a model card <run>.json that
tells the scanner the imagery, zoom and ground resolution the model was trained at.

Progress is read from results.csv, which Ultralytics writes after every epoch, because callbacks do not
reach the worker processes of a two-GPU (DDP) run.
"""
from __future__ import annotations

import csv
import json
import os
import shutil
import signal
import threading
import time
from pathlib import Path
from typing import Any

from ml.buildings.finetune.chips import DATASETS_DIR
from ml.buildings.scan import state
from ml.power_grid.geo_utils import meters_per_pixel

REPO_ROOT = state.REPO_ROOT
RUNS_DIR = REPO_ROOT / "build" / "ml_buildings" / "runs"
WEIGHTS_DIR = REPO_ROOT / "ml" / "buildings" / "weights"
FINETUNED_DIR = WEIGHTS_DIR / "finetuned"
NEGROS_LAT = 10.4


def read_results(run_dir: Path) -> list[dict[str, float]]:
    """Ultralytics' per-epoch results.csv as dicts (keys stripped of padding)."""
    path = run_dir / "results.csv"
    if not path.exists():
        return []
    rows = []
    with path.open(newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            clean: dict[str, float] = {}
            for k, v in row.items():
                if k is None:
                    continue
                try:
                    clean[k.strip()] = float(v)
                except (TypeError, ValueError):
                    pass
            if clean:
                rows.append(clean)
    return rows


def metric(row: dict[str, float], name: str) -> float | None:
    """Look up a metric by its Ultralytics name, e.g. 'metrics/mAP50(M)'."""
    return row.get(name)


def device_arg(device: str) -> str | list[int]:
    ids = [int(x) for x in str(device).split(",") if x.strip().isdigit()]
    if not ids:
        return "cpu"
    return ids if len(ids) > 1 else str(ids[0])


def ensure_base_weights(base: str) -> Path:
    """Starting checkpoint: a path to an earlier fine-tuned model (to fine-tune further), or an Ultralytics
    base name such as yolo11m-seg.pt, kept in ml/buildings/weights/ and fetched once from Ultralytics."""
    given = Path(base)
    if given.suffix == ".pt" and given.exists() and given.parent.resolve() != WEIGHTS_DIR.resolve():
        return given
    path = WEIGHTS_DIR / base
    if not path.exists():
        from ultralytics.utils.downloads import attempt_download_asset

        WEIGHTS_DIR.mkdir(parents=True, exist_ok=True)
        got = Path(attempt_download_asset(str(path)))
        if got.resolve() != path.resolve() and got.exists():
            shutil.move(str(got), path)
    if not path.exists():
        raise FileNotFoundError(f"could not get base weights {base}")
    return path


def model_card(run: str, *, dataset: str, base: str, epochs: int, results: list[dict[str, float]],
               imagery: str, zoom: int, chip_px: int) -> dict[str, Any]:
    best = max(results, key=lambda r: r.get("metrics/mAP50-95(M)", -1.0)) if results else {}
    parent = Path(base).stem if Path(base).suffix == ".pt" and (FINETUNED_DIR / Path(base).name).exists() else None
    return {
        "run": run,
        "kind": "yolo-seg",
        "dataset": dataset,
        "base": base,
        "parent": parent,  # the fine-tuned model this run continued from, if any
        "epochs_planned": epochs,
        "epochs_done": len(results),
        "imagery": imagery,
        "zoom": zoom,
        "tile_px": chip_px,
        "m_per_px": round(meters_per_pixel(NEGROS_LAT, zoom), 4),
        "overlap_frac": 0.15,
        "conf": 0.25,
        "val": {
            "mask_map50": best.get("metrics/mAP50(M)"),
            "mask_map50_95": best.get("metrics/mAP50-95(M)"),
            "mask_precision": best.get("metrics/precision(M)"),
            "mask_recall": best.get("metrics/recall(M)"),
            "best_epoch": int(best["epoch"]) if "epoch" in best else None,
        },
        "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }


def train(
    dataset: str,
    *,
    run: str | None = None,
    base: str = "yolo11m-seg.pt",
    epochs: int = 60,
    batch: int = 16,
    device: str = "0,1",
    resume: bool = False,
    amp: bool = False,
    evaluate_after: bool = True,
    db_path: Path = state.DEFAULT_DB,
    log=print,
) -> Path | None:
    from ultralytics import YOLO

    ds_root = DATASETS_DIR / dataset
    data_yaml = ds_root / "data.yaml"
    if not data_yaml.exists():
        raise FileNotFoundError(f"no dataset at {ds_root}; build chips first")
    cfg = json.loads((ds_root / "config.json").read_text(encoding="utf-8"))
    if Path(base).exists():  # an earlier fine-tuned model: absolute, since training runs from the run folder
        base = str(Path(base).resolve())
    continuing = Path(base).is_absolute() and Path(base).parent.resolve() == FINETUNED_DIR.resolve()
    tag = "cont" if continuing else Path(base).stem
    run = run or f"{dataset}-{tag}-{time.strftime('%Y%m%d-%H%M')}"
    run_dir = RUNS_DIR / run
    run_dir.mkdir(parents=True, exist_ok=True)
    info_path = run_dir / "run.json"
    if resume and info_path.exists():
        info = json.loads(info_path.read_text(encoding="utf-8"))
        epochs, base, batch = info["epochs"], info["base"], info["batch"]
    else:
        info = {"run": run, "dataset": dataset, "base": base, "epochs": epochs, "batch": batch, "device": device,
                "amp": amp, "started": time.strftime("%Y-%m-%dT%H:%M:%S")}
        info_path.write_text(json.dumps(info, indent=2), encoding="utf-8")

    conn = state.connect(db_path)
    job = state.job_start(conn, "train", run, pid=os.getpid(), gpus=device, total=epochs,
                          message="resuming…" if resume else "starting…")

    # Follow results.csv so the window sees epochs even when DDP runs them in child processes.
    watching = {"on": True}

    def watch() -> None:
        wconn = state.connect(db_path)
        while watching["on"]:
            rows = read_results(run_dir)
            msg = "training"
            if rows:
                last = rows[-1]
                msg = (f"epoch {int(last.get('epoch', len(rows)))}: mask mAP50 "
                       f"{last.get('metrics/mAP50(M)', 0):.3f}, P {last.get('metrics/precision(M)', 0):.2f}, "
                       f"R {last.get('metrics/recall(M)', 0):.2f}")
            state.job_update(wconn, job, done=len(rows), message=msg)
            time.sleep(5)

    threading.Thread(target=watch, daemon=True).start()

    def on_term(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, on_term)

    cwd = os.getcwd()
    try:
        # Ultralytics' AMP check downloads yolo11n.pt into the working directory. Not the run folder itself:
        # multi-GPU children start in the working directory, and Ultralytics recreates the run folder first.
        os.chdir(RUNS_DIR)
        if resume:
            last = run_dir / "weights" / "last.pt"
            if not last.exists():
                raise FileNotFoundError(f"nothing to resume: {last} missing")
            YOLO(str(last)).train(resume=True)
        else:
            model = YOLO(str(ensure_base_weights(base)))
            model.train(
                data=str(data_yaml),
                epochs=epochs,
                imgsz=int(cfg.get("chip_px", 640)),
                batch=batch,
                device=device_arg(device),
                project=str(RUNS_DIR),
                name=run,
                exist_ok=True,
                workers=4,  # pipeline memory limits
                cache=False,
                # Mixed precision gave NaN validation losses on this data (RTX 4060 Ti, Ultralytics 8.4):
                # validation scores read 0 and "best" kept a broken early epoch. Full precision is correct.
                amp=amp,
                cos_lr=True,
                patience=15,
                degrees=180.0,
                flipud=0.5,
                fliplr=0.5,
                hsv_h=0.015,
                hsv_s=0.4,
                hsv_v=0.35,
                scale=0.3,
                mosaic=0.8,
                close_mosaic=max(1, min(10, epochs // 5)),
                plots=True,
                verbose=False,
            )
    except KeyboardInterrupt:
        watching["on"] = False
        state.job_finish(conn, job, "stopped", "stopped; Resume continues from the last finished epoch")
        log("stopped")
        return None
    except Exception as e:  # noqa: BLE001
        watching["on"] = False
        state.job_finish(conn, job, "failed", f"{type(e).__name__}: {e}")
        raise
    finally:
        os.chdir(cwd)
    watching["on"] = False

    best = run_dir / "weights" / "best.pt"
    if not best.exists():
        state.job_finish(conn, job, "failed", "training ended without weights/best.pt")
        return None
    FINETUNED_DIR.mkdir(parents=True, exist_ok=True)
    out = FINETUNED_DIR / f"{run}.pt"
    shutil.copy2(best, out)
    card = model_card(run, dataset=dataset, base=base, epochs=epochs, results=read_results(run_dir),
                      imagery=cfg.get("imagery", "google"), zoom=int(cfg.get("zoom", 19)),
                      chip_px=int(cfg.get("chip_px", 640)))
    out.with_suffix(".json").write_text(json.dumps(card, indent=2), encoding="utf-8")
    log(f"saved {out}")
    state.job_update(conn, job, done=card["epochs_done"], message=f"saved {out.name}")

    if evaluate_after:
        from ml.buildings.finetune.evaluate import evaluate_and_record

        gpu = int(str(device).split(",")[0]) if str(device)[:1].isdigit() else None
        state.job_update(conn, job, message="evaluating on test chips…")
        res = evaluate_and_record(out, dataset, gpu=gpu, log=log)
        state.job_finish(conn, job, "done",
                         f"test F1 {res['f1']:.3f} (P {res['precision']:.2f}, R {res['recall']:.2f})")
    else:
        state.job_finish(conn, job, "done", f"saved {out.name}")
    return out


def list_models() -> list[dict[str, Any]]:
    """Every scanner-usable model with its card / evaluation (RAMP ONNX and fine-tuned runs)."""
    out = []
    for p in sorted(WEIGHTS_DIR.glob("*.onnx")) + sorted(FINETUNED_DIR.glob("*.pt")):
        if p.is_symlink():
            continue
        card_path = p.with_suffix(".json")
        card = json.loads(card_path.read_text(encoding="utf-8")) if card_path.exists() else {}
        out.append({"path": str(p), "name": p.stem, **card})
    return out
