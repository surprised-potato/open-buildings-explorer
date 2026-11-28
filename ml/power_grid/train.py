#!/usr/bin/env python3
"""Train YOLO11m-seg (substations, z17) and YOLO11m (steel lattice towers, z18) on single or multi-GPU."""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
ML_DIR = REPO_ROOT / "data" / "power" / "ml"
BUILD_ML = REPO_ROOT / "build" / "ml_power"


def resolve_device(requested: str | None) -> str | list[int]:
    import torch

    if requested:
        if "," in requested:
            return [int(x.strip()) for x in requested.split(",") if x.strip()]
        return requested
    if not torch.cuda.is_available():
        return "cpu"
    n = torch.cuda.device_count()
    return list(range(n)) if n >= 2 else "0"


def train_model(
    task: str,
    *,
    data_yaml: Path,
    epochs: int,
    batch: int,
    imgsz: int,
    device: str | list[int],
) -> Path:
    from ultralytics import YOLO

    if not data_yaml.exists():
        raise FileNotFoundError(f"Dataset YAML not found: {data_yaml}. Run build_chips.py first.")

    base_weights = "yolo11m-seg.pt" if task == "substations" else "yolo11m.pt"
    model = YOLO(base_weights)
    project_dir = BUILD_ML / "runs"
    run_name = f"{task}_yolo11m"

    model.train(
        data=str(data_yaml),
        epochs=epochs,
        imgsz=imgsz,
        batch=batch,
        device=device,
        project=str(project_dir),
        name=run_name,
        exist_ok=True,
        amp=True,
        cos_lr=True,
        degrees=180.0,
        flipud=0.5,
        fliplr=0.5,
        hsv_h=0.015,
        hsv_s=0.4,
        hsv_v=0.35,
        scale=0.35,
        mosaic=0.6 if task == "substations" else 0.8,
        patience=20,
    )

    best_src = project_dir / run_name / "weights" / "best.pt"
    BUILD_ML.mkdir(parents=True, exist_ok=True)
    best_dst = BUILD_ML / f"{task}_best.pt"
    if best_src.exists():
        shutil.copy2(best_src, best_dst)
        print(f"Saved best {task} checkpoint -> {best_dst}")
    return best_dst


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--task", choices=("substations", "towers", "all"), default="all")
    ap.add_argument("--epochs-substations", type=int, default=80)
    ap.add_argument("--epochs-towers", type=int, default=90)
    ap.add_argument("--batch", type=int, default=32, help="Total batch size across GPUs")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--device", type=str, default=None, help="e.g. '0,1' or '0' (auto-detects all CUDA GPUs)")
    ap.add_argument("--pilot", action="store_true", help="Short 25-epoch pilot training run")
    args = ap.parse_args()

    dev = resolve_device(args.device)
    print(f"Training on device={dev}")

    if args.task in ("substations", "all"):
        train_model(
            "substations",
            data_yaml=ML_DIR / "datasets" / "substations" / "data.yaml",
            epochs=25 if args.pilot else args.epochs_substations,
            batch=args.batch,
            imgsz=args.imgsz,
            device=dev,
        )
    if args.task in ("towers", "all"):
        train_model(
            "towers",
            data_yaml=ML_DIR / "datasets" / "towers" / "data.yaml",
            epochs=25 if args.pilot else args.epochs_towers,
            batch=args.batch,
            imgsz=args.imgsz,
            device=dev,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
