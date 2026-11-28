#!/usr/bin/env python3
"""Build Ultralytics YOLO datasets for substations (z17 instance seg) and HV towers (z18 bbox).

Reads geographic train/val splits produced by extract_ph_labels.py and fetches 640x640 RGB windows
via the pluggable ImageryProvider (local GeoTIFF, local XYZ dir, or cached XYZ URL).
"""
from __future__ import annotations

import argparse
import collections
import concurrent.futures
import json
import math
import sys
from pathlib import Path
from typing import Any

from PIL import Image
from shapely.geometry import box, shape

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.power_grid.geo_utils import WindowSpec  # noqa: E402
from ml.power_grid.imagery import DEFAULT_TILE_CACHE, ImageryProvider, build_imagery_provider  # noqa: E402

ML_DIR = REPO_ROOT / "data" / "power" / "ml"


def _write_data_yaml(dataset_dir: Path, class_name: str) -> Path:
    yaml_path = dataset_dir / "data.yaml"
    yaml_text = (
        f"path: {dataset_dir.resolve()}\n"
        "train: images/train\n"
        "val: images/val\n"
        "names:\n"
        f"  0: {class_name}\n"
    )
    yaml_path.write_text(yaml_text, encoding="utf-8")
    return yaml_path


def _polygon_to_yolo_seg(poly: Any, spec: WindowSpec) -> list[str]:
    """Convert a WGS84 Polygon/MultiPolygon clipped to `spec` into YOLO segmentation line(s)."""
    w_box = box(*spec.bounds_lonlat())
    clipped = poly.intersection(w_box)
    if clipped.is_empty:
        return []
    parts = list(clipped.geoms) if hasattr(clipped, "geoms") else [clipped]
    lines: list[str] = []
    for part in parts:
        if part.geom_type != "Polygon" or part.is_empty:
            continue
        ring = list(part.exterior.coords)[:-1]
        if len(ring) < 3:
            continue
        coords_norm: list[str] = []
        xs: list[float] = []
        ys: list[float] = []
        for lon, lat in ring:
            px, py = spec.lonlat_to_px(float(lon), float(lat))
            nx = max(0.0, min(1.0, px / spec.size_px))
            ny = max(0.0, min(1.0, py / spec.size_px))
            xs.append(nx)
            ys.append(ny)
            coords_norm.append(f"{nx:.5f} {ny:.5f}")
        if (max(xs) - min(xs)) * spec.size_px < 8.0 or (max(ys) - min(ys)) * spec.size_px < 8.0:
            continue
        lines.append("0 " + " ".join(coords_norm))
    return lines


def build_substation_chips(
    provider: ImageryProvider,
    labels_dir: Path = ML_DIR,
    out_dir: Path = ML_DIR / "datasets" / "substations",
    zoom: int = 17,
    size_px: int = 640,
    workers: int = 6,
    pilot: bool = False,
) -> Path:
    for split in ("train", "val"):
        (out_dir / "images" / split).mkdir(parents=True, exist_ok=True)
        (out_dir / "labels" / split).mkdir(parents=True, exist_ok=True)

        subs_fc = json.loads((labels_dir / f"substations_{split}.geojson").read_text(encoding="utf-8"))
        negs_fc = json.loads((labels_dir / f"hard_negatives_{split}.geojson").read_text(encoding="utf-8"))
        sub_geoms = [shape(f["geometry"]) for f in subs_fc["features"]]
        sub_centers = [f["properties"]["center"] for f in subs_fc["features"]]
        neg_pts = [
            f["geometry"]["coordinates"]
            for f in negs_fc["features"]
            if f["properties"].get("neg_target") == "substation"
        ]

        if pilot:
            max_p = 450 if split == "train" else 150
            max_n = 700 if split == "train" else 200
            sub_centers = sub_centers[:max_p]
            neg_pts = neg_pts[:max_n]

        tasks: list[tuple[str, WindowSpec, bool]] = []
        for idx, (lon, lat) in enumerate(sub_centers):
            tasks.append((f"pos_{idx:05d}", WindowSpec(float(lon), float(lat), zoom=zoom, size_px=size_px), True))
        for idx, (lon, lat) in enumerate(neg_pts):
            tasks.append((f"neg_{idx:05d}", WindowSpec(float(lon), float(lat), zoom=zoom, size_px=size_px), False))

        def _process(item: tuple[str, WindowSpec, bool]) -> bool:
            stem, spec, is_pos = item
            img_path = out_dir / "images" / split / f"{stem}.jpg"
            lbl_path = out_dir / "labels" / split / f"{stem}.txt"
            if img_path.exists() and lbl_path.exists():
                return True
            rgb = provider.fetch_window_rgb(spec)
            if rgb is None:
                return False
            lines: list[str] = []
            if is_pos:
                w_box = box(*spec.bounds_lonlat())
                for g in sub_geoms:
                    if g.intersects(w_box):
                        lines.extend(_polygon_to_yolo_seg(g, spec))
                if not lines:
                    return False
            Image.fromarray(rgb).save(img_path, format="JPEG", quality=92)
            lbl_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
            return True

        saved = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            for ok in ex.map(_process, tasks):
                if ok:
                    saved += 1
        print(f"[substations/{split}] wrote {saved:,} / {len(tasks):,} usable chips -> {out_dir}")

    return _write_data_yaml(out_dir, "substation")


def build_tower_chips(
    provider: ImageryProvider,
    labels_dir: Path = ML_DIR,
    out_dir: Path = ML_DIR / "datasets" / "towers",
    zoom: int = 18,
    size_px: int = 640,
    box_size_m: float = 24.0,
    workers: int = 6,
    pilot: bool = False,
) -> Path:
    # Build global tower lookup across ALL splits so any neighbor tower inside a chip gets labeled
    all_tower_pts: list[tuple[float, float]] = []
    tower_grid: dict[tuple[int, int], list[tuple[float, float]]] = collections.defaultdict(list)
    gcell = 0.004
    for sp in ("train", "val", "test"):
        p = labels_dir / f"towers_{sp}.geojson"
        if not p.exists():
            continue
        fc = json.loads(p.read_text(encoding="utf-8"))
        for f in fc["features"]:
            lon, lat = float(f["geometry"]["coordinates"][0]), float(f["geometry"]["coordinates"][1])
            all_tower_pts.append((lon, lat))
            tower_grid[(int(math.floor(lon / gcell)), int(math.floor(lat / gcell)))].append((lon, lat))

    for split in ("train", "val"):
        (out_dir / "images" / split).mkdir(parents=True, exist_ok=True)
        (out_dir / "labels" / split).mkdir(parents=True, exist_ok=True)

        towers_fc = json.loads((labels_dir / f"towers_{split}.geojson").read_text(encoding="utf-8"))
        negs_fc = json.loads((labels_dir / f"hard_negatives_{split}.geojson").read_text(encoding="utf-8"))
        pos_pts = [(float(f["geometry"]["coordinates"][0]), float(f["geometry"]["coordinates"][1])) for f in towers_fc["features"]]
        neg_pts = [
            (float(f["geometry"]["coordinates"][0]), float(f["geometry"]["coordinates"][1]))
            for f in negs_fc["features"]
            if f["properties"].get("neg_target") == "tower"
        ]

        if pilot:
            pos_pts = pos_pts[: (1200 if split == "train" else 350)]
            neg_pts = neg_pts[: (1800 if split == "train" else 500)]

        # Deduplicate overlapping corridor windows so 1 chip covers 1..3 adjacent towers cleanly
        pos_specs: list[WindowSpec] = []
        for lon, lat in pos_pts:
            already_covered = False
            for existing in pos_specs[-12:]:
                px, py = existing.lonlat_to_px(lon, lat)
                if 56.0 <= px <= size_px - 56.0 and 56.0 <= py <= size_px - 56.0:
                    already_covered = True
                    break
            if not already_covered:
                pos_specs.append(WindowSpec(lon, lat, zoom=zoom, size_px=size_px))

        tasks: list[tuple[str, WindowSpec, bool]] = [
            (f"pos_{i:05d}", sp, True) for i, sp in enumerate(pos_specs)
        ] + [
            (f"neg_{i:05d}", WindowSpec(lon, lat, zoom=zoom, size_px=size_px), False)
            for i, (lon, lat) in enumerate(neg_pts)
        ]

        def _process(item: tuple[str, WindowSpec, bool]) -> bool:
            stem, spec, is_pos = item
            img_path = out_dir / "images" / split / f"{stem}.jpg"
            lbl_path = out_dir / "labels" / split / f"{stem}.txt"
            if img_path.exists() and lbl_path.exists():
                return True
            rgb = provider.fetch_window_rgb(spec)
            if rgb is None:
                return False

            lines: list[str] = []
            if is_pos:
                cx = int(math.floor(spec.center_lon / gcell))
                cy = int(math.floor(spec.center_lat / gcell))
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        for tlon, tlat in tower_grid.get((cx + dx, cy + dy), ()):
                            yb = spec.yolo_bbox_around(tlon, tlat, box_size_m)
                            if yb is not None:
                                lines.append(f"0 {yb[0]:.5f} {yb[1]:.5f} {yb[2]:.5f} {yb[3]:.5f}")
                if not lines:
                    return False

            Image.fromarray(rgb).save(img_path, format="JPEG", quality=92)
            lbl_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
            return True

        saved = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            for ok in ex.map(_process, tasks):
                if ok:
                    saved += 1
        print(f"[towers/{split}] wrote {saved:,} / {len(tasks):,} usable chips -> {out_dir}")

    return _write_data_yaml(out_dir, "power_tower")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--task", choices=("substations", "towers", "all"), default="all")
    ap.add_argument("--xyz-url", type=str, default=None, help="Authorized XYZ tile URL template ({z}/{x}/{y})")
    ap.add_argument("--xyz-dir", type=Path, default=None, help="Local XYZ tile folder")
    ap.add_argument("--geotiff", type=Path, nargs="*", default=None, help="Local GeoTIFF orthophoto path(s)")
    ap.add_argument("--cache-dir", type=Path, default=DEFAULT_TILE_CACHE)
    ap.add_argument("--max-rps", type=float, default=12.0)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--pilot", action="store_true", help="Build a small fast pilot subset (~20 min end-to-end)")
    args = ap.parse_args()

    provider = build_imagery_provider(
        xyz_url=args.xyz_url,
        xyz_dir=args.xyz_dir,
        geotiffs=args.geotiff,
        cache_dir=args.cache_dir,
        max_rps=args.max_rps,
    )
    if args.task in ("substations", "all"):
        build_substation_chips(provider, workers=args.workers, pilot=args.pilot)
    if args.task in ("towers", "all"):
        build_tower_chips(provider, workers=args.workers, pilot=args.pilot)
    return 0


if __name__ == "__main__":
    sys.exit(main())
