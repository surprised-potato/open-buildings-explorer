"""Score any scanner model on a dataset's held-out test chips, the same way for every model.

Each label footprint can be matched by one prediction with IoU >= 0.5 (greedy, best IoU first).
- precision: matched predictions / predictions
- recall: matched labels / labels
- merged: predictions that cover 2+ labels (each at least half inside), i.e. neighbouring roofs fused

Labels are only ~75%+ complete per chip (see chips.py), so precision here is a lower bound: some "false"
detections are real roofs without a label. Compare models with these numbers, not with an absolute target.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image
from shapely import STRtree
from shapely.affinity import scale as shp_scale
from shapely.affinity import translate
from shapely.geometry import Polygon, box

from ml.buildings.finetune.chips import DATASETS_DIR
from ml.buildings.scan import state
from ml.buildings.scan.geometry import explode, mask_to_polygons, merge_polygons
from ml.buildings.scan.runner import dedupe_instances
from ml.power_grid.geo_utils import meters_per_pixel


def read_yolo_polygons(path: Path, size: int) -> list[Polygon]:
    out: list[Polygon] = []
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) < 7:
            continue
        xy = np.asarray(parts[1:], dtype=float).reshape(-1, 2) * size
        p = Polygon(xy)
        if not p.is_valid:
            p = p.buffer(0)
        out.extend(q for q in explode(p) if q.area > 0)
    return out


def _windows(n: int, tile: int, overlap: int) -> list[int]:
    if n <= tile:
        return [0]
    step = max(1, tile - overlap)
    pos = list(range(0, n - tile, step))
    pos.append(n - tile)
    return sorted(set(pos))


def predict_chip(detector, rgb: np.ndarray, chip_mpp: float) -> list[tuple[Polygon, float | None]]:
    """(footprint in chip pixel coordinates, confidence or None), running the detector at its own resolution."""
    chip = rgb.shape[0]
    factor = chip_mpp / detector.m_per_px  # model pixels per chip pixel
    n = max(16, int(round(chip * factor)))
    img = rgb if n == chip else cv2.resize(rgb, (n, n), interpolation=cv2.INTER_AREA if n < chip else cv2.INTER_LINEAR)
    tile = detector.tile_px
    if n < tile:  # pad with black so fixed-size models get their input size
        padded = np.zeros((tile, tile, 3), np.uint8)
        padded[:n, :n] = img
        img, n_eff = padded, tile
    else:
        n_eff = n
    ov = int(round(tile * detector.overlap_frac))
    starts = _windows(n_eff, tile, ov)
    polys: list[tuple[Polygon, float | None]] = []
    if hasattr(detector, "predict_instances"):
        inst = []
        for y in starts:
            for x in starts:
                for p, conf in detector.predict_instances(img[y:y + tile, x:x + tile]):
                    inst.append((translate(p, x, y), conf))
        polys = dedupe_instances(inst, iou=0.3)
    else:
        prob = np.zeros((n_eff, n_eff), np.float32)
        for y in starts:
            for x in starts:
                prob[y:y + tile, x:x + tile] = np.maximum(prob[y:y + tile, x:x + tile],
                                                          detector.predict(img[y:y + tile, x:x + tile]))
        polys = [(p, None) for p in merge_polygons(mask_to_polygons(prob >= detector.threshold, 0, 0, 1.0),
                                                   simplify_px=0.5)]
    frame = box(0, 0, n, n)
    out = []
    for p, score in polys:
        p = p.intersection(frame)
        for q in explode(p):
            q = shp_scale(q, 1 / factor, 1 / factor, origin=(0, 0))
            if q.area >= 4:
                out.append((q, score))
    return out


def match(preds: list[Polygon], labels: list[Polygon], iou_thr: float = 0.5) -> tuple[int, int]:
    """(true positives, merged predictions)."""
    if not preds or not labels:
        return 0, 0
    tree = STRtree(labels)
    pairs = []
    merged = 0
    for i, p in enumerate(preds):
        covered = 0
        for j in tree.query(p, predicate="intersects"):
            lab = labels[int(j)]
            inter = p.intersection(lab).area
            if inter <= 0:
                continue
            if inter >= 0.5 * lab.area:
                covered += 1
            union = p.area + lab.area - inter
            iou = inter / union if union > 0 else 0.0
            if iou >= iou_thr:
                pairs.append((iou, i, int(j)))
        merged += covered >= 2
    pairs.sort(reverse=True)
    used_p, used_l = set(), set()
    tp = 0
    for _, i, j in pairs:
        if i in used_p or j in used_l:
            continue
        used_p.add(i)
        used_l.add(j)
        tp += 1
    return tp, merged


CALIBRATION_THRESHOLDS = [0.02, 0.05, 0.08, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6]


def _predict_split(model_path: Path, dataset: str, split: str, gpu: int | None, threshold: float | None,
                   progress) -> tuple[Any, list[tuple[list, list[Polygon]]], float]:
    """Run the detector over a split once: [(predictions with scores, labels)] per chip."""
    from ml.buildings.scan.detectors import make_detector

    root = DATASETS_DIR / dataset
    cfg = json.loads((root / "config.json").read_text(encoding="utf-8"))
    chip_mpp = meters_per_pixel(10.4, int(cfg.get("zoom", 19)))
    det = make_detector(Path(model_path), gpu=gpu, threshold=threshold)
    images = sorted((root / "images" / split).glob("*.jpg"))
    if not images:
        raise FileNotFoundError(f"no {split} chips in {root}")
    out = []
    t0 = time.monotonic()
    for k, img_path in enumerate(images):
        rgb = np.asarray(Image.open(img_path).convert("RGB"))
        labels = read_yolo_polygons(root / "labels" / split / f"{img_path.stem}.txt", rgb.shape[0])
        out.append((predict_chip(det, rgb, chip_mpp), labels))
        progress(k + 1, len(images))
    return det, out, time.monotonic() - t0


def _score(chips: list[tuple[list, list[Polygon]]], min_score: float | None = None) -> dict[str, Any]:
    tp = n_pred = n_lab = merged = 0
    for preds, labels in chips:
        polys = [p for p, s in preds if min_score is None or s is None or s >= min_score]
        t, m = match(polys, labels)
        tp += t
        merged += m
        n_pred += len(polys)
        n_lab += len(labels)
    precision = tp / n_pred if n_pred else 0.0
    recall = tp / n_lab if n_lab else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"labels": n_lab, "predictions": n_pred, "true_positives": tp, "precision": round(precision, 4),
            "recall": round(recall, 4), "f1": round(f1, 4), "merged": merged,
            "merged_rate": round(merged / n_pred, 4) if n_pred else 0.0}


def calibrate_threshold(model_path: Path, dataset: str, *, split: str = "val", gpu: int | None = 0,
                        progress=lambda done, total: None) -> tuple[float, list[dict[str, Any]]]:
    """Confidence threshold with the best F1 on `split` (an instance model's own scores are not calibrated:
    a short fine-tune can leave every detection below the usual 0.25)."""
    _, chips, _ = _predict_split(Path(model_path), dataset, split, gpu, min(CALIBRATION_THRESHOLDS), progress)
    table = [{"threshold": t, **_score(chips, t)} for t in CALIBRATION_THRESHOLDS]
    best = max(table, key=lambda r: (r["f1"], -r["threshold"]))
    return best["threshold"], table


def evaluate(model_path: Path, dataset: str, *, split: str = "test", gpu: int | None = 0,
             progress=lambda done, total: None) -> dict[str, Any]:
    det, chips, secs = _predict_split(Path(model_path), dataset, split, gpu, None, progress)
    s = _score(chips)
    return {
        "model": det.name,
        "threshold": getattr(det, "threshold", None),
        "dataset": dataset,
        "split": split,
        "chips": len(chips),
        **s,
        "seconds": round(secs, 1),
        "evaluated": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }


def evaluate_and_record(model_path: Path, dataset: str, *, split: str = "test", gpu: int | None = 0,
                        db_path: Path = state.DEFAULT_DB, log=print) -> dict[str, Any]:
    """Run `evaluate` as a tracked job and store the result in the model's card (<model>.json)."""
    conn = state.connect(db_path)
    model_path = Path(model_path)
    job = state.job_start(conn, "eval", f"{model_path.stem} on {dataset}", pid=os.getpid(),
                          gpus="" if gpu is None else str(gpu), message="evaluating…")
    card_path = model_path.with_suffix(".json")
    try:
        if model_path.suffix == ".pt":  # instance model: pick its confidence threshold on the val chips first
            card = json.loads(card_path.read_text(encoding="utf-8")) if card_path.exists() else {}
            if card.get("conf_calibrated_on") != dataset:
                state.job_update(conn, job, message="choosing a confidence threshold on the val chips…")
                thr, table = calibrate_threshold(model_path, dataset, gpu=gpu,
                                                 progress=lambda d, t: state.job_update(conn, job, done=d, total=t))
                card.update(conf=thr, conf_calibrated_on=dataset, calibration=table)
                card_path.write_text(json.dumps(card, indent=2), encoding="utf-8")
                log(f"confidence threshold {thr} (best F1 on {dataset}/val)")
                state.job_update(conn, job, message=f"threshold {thr}; scoring {split} chips…")
        res = evaluate(model_path, dataset, split=split, gpu=gpu,
                       progress=lambda d, t: state.job_update(conn, job, done=d, total=t))
    except Exception as e:  # noqa: BLE001
        state.job_finish(conn, job, "failed", f"{type(e).__name__}: {e}")
        raise
    card = json.loads(card_path.read_text(encoding="utf-8")) if card_path.exists() else {"name": model_path.stem}
    card.setdefault("tests", {})[f"{dataset}/{split}"] = res
    card["last_test"] = res
    card_path.write_text(json.dumps(card, indent=2), encoding="utf-8")
    msg = (f"{res['model']} on {dataset}/{split}: P {res['precision']:.3f} R {res['recall']:.3f} "
           f"F1 {res['f1']:.3f}, merged {res['merged_rate']:.1%} ({res['chips']} chips, {res['labels']} labels)")
    state.job_finish(conn, job, "done", msg)
    log(msg)
    return res
