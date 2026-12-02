#!/usr/bin/env python3
"""Cropland cells (~250 m) from ESA WorldCover class 40, assigned to barangays.

Input : the place's WorldCover clip (landcover_tif in the region registry), boundaries.geojson
Output: public/data/<place>/cropland_cells.json  (cells plus per-barangay totals)
        {"cell_m": 250, "cells": [[lon, lat, hectares, barangay_index], ...], "barangays": [names],
         "fishing_cells": [[lon, lat, weight, barangay_index], ...],
         "barangay_ha": {name: hectares}, "source": ..., "min_ha": ...}

Cells are 25 x 25 WorldCover pixels. A cell keeps its cropland area in hectares (pixel count x true pixel area at
its latitude). Cells under MIN_HA are dropped and counted so totals stay auditable. Agricultural jobs are placed on
these cells (see docs/employment-methodology.md). Run with `uv run python -I scripts/build_cropland.py`.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import add_place_argument, current_place  # noqa: E402

PLACE = current_place()
REPO_ROOT = Path(__file__).resolve().parents[1]
CROPLAND = 40
WATER_CLASSES = (80, 95)  # permanent water bodies (sea, rivers, fishponds) and mangroves
NODATA = 0
MIN_WATER_PX = 10       # a fishing anchor needs water in the cell ...
MIN_LAND_SHARE = 0.25   # ... and enough land to stand on
BLOCK = 25  # pixels per cell side; 25 x 10 m = 250 m
MIN_HA = 0.5
M_PER_DEG = 111_320.0


def cropland_cells(arr: np.ndarray, west: float, north: float, cs: float, block: int = BLOCK,
                   min_ha: float = MIN_HA) -> tuple[list[tuple[float, float, float]], float, int]:
    """(cells[(lon, lat, ha)], dropped_ha, dropped_count) for a class raster."""
    nrows, ncols = arr.shape
    r_blocks, c_blocks = math.ceil(nrows / block), math.ceil(ncols / block)
    padded = np.zeros((r_blocks * block, c_blocks * block), dtype=bool)
    padded[:nrows, :ncols] = arr == CROPLAND
    counts = padded.reshape(r_blocks, block, c_blocks, block).sum(axis=(1, 3))
    cells: list[tuple[float, float, float]] = []
    dropped_ha, dropped_n = 0.0, 0
    for r, c in zip(*np.nonzero(counts)):
        lat = north - (r * block + block / 2) * cs
        lon = west + (c * block + block / 2) * cs
        px_ha = (cs * M_PER_DEG) * (cs * M_PER_DEG * math.cos(math.radians(lat))) / 10_000.0
        ha = float(counts[r, c]) * px_ha
        if ha < min_ha:
            dropped_ha += ha
            dropped_n += 1
        else:
            cells.append((lon, lat, ha))
    return cells, dropped_ha, dropped_n


def water_edge_cells(arr: np.ndarray, west: float, north: float, cs: float,
                     block: int = BLOCK) -> list[tuple[float, float, float]]:
    """Fishing anchors: cells holding both water/mangrove and land, placed at the land pixels' centroid.

    Weight is the smaller of the water and land pixel counts (a shore cell outranks open sea or dry land).
    """
    nrows, ncols = arr.shape
    r_blocks, c_blocks = math.ceil(nrows / block), math.ceil(ncols / block)
    shape = (r_blocks * block, c_blocks * block)
    water = np.zeros(shape, dtype=bool)
    land = np.zeros(shape, dtype=bool)
    water[:nrows, :ncols] = np.isin(arr, WATER_CLASSES)
    land[:nrows, :ncols] = (arr != NODATA) & ~np.isin(arr, WATER_CLASSES)

    def per_block(a: np.ndarray) -> np.ndarray:
        return a.reshape(r_blocks, block, c_blocks, block).sum(axis=(1, 3))

    n_water, n_land = per_block(water), per_block(land)
    rows_idx = np.broadcast_to(np.arange(shape[0])[:, None], shape)
    cols_idx = np.broadcast_to(np.arange(shape[1])[None, :], shape)
    sum_r = per_block(np.where(land, rows_idx, 0))
    sum_c = per_block(np.where(land, cols_idx, 0))
    out: list[tuple[float, float, float]] = []
    ok = (n_water >= MIN_WATER_PX) & (n_land >= MIN_LAND_SHARE * block * block)
    for r, c in zip(*np.nonzero(ok)):
        rr = sum_r[r, c] / n_land[r, c] + 0.5
        cc = sum_c[r, c] / n_land[r, c] + 0.5
        out.append((west + cc * cs, north - rr * cs, float(min(n_water[r, c], n_land[r, c]))))
    return out


def assign_barangays(cells: list[tuple[float, float, float]], polys: list[tuple[str, Any]]) -> list[int]:
    """Barangay index per cell (-1 = outside every barangay), by cell centre."""
    import shapely

    if not cells:
        return []
    xs = np.array([c[0] for c in cells])
    ys = np.array([c[1] for c in cells])
    idx = np.full(len(cells), -1, dtype=int)
    for i, (_, poly) in enumerate(polys):
        x0, y0, x1, y1 = poly.bounds
        near = np.nonzero((xs >= x0) & (xs <= x1) & (ys >= y0) & (ys <= y1) & (idx < 0))[0]
        if near.size:
            inside = shapely.contains_xy(poly, xs[near], ys[near])
            idx[near[inside]] = i
    return idx.tolist()


def main() -> None:
    import compute_landcover_stats as lc
    from shapely.geometry import shape

    ap = argparse.ArgumentParser(description=__doc__)
    add_place_argument(ap)
    ap.add_argument("--tif", type=Path, default=lc.TIF)
    ap.add_argument("--out-dir", type=Path, default=PLACE.out_dir)
    ap.add_argument("--min-ha", type=float, default=MIN_HA)
    args = ap.parse_args()

    fc = json.loads((args.out_dir / "boundaries.geojson").read_text(encoding="utf-8"))
    polys = [(f["properties"]["name"], shape(f["geometry"])) for f in fc["features"]
             if f["properties"].get("level") == "barangay"]
    arr, west, north, cs = lc.read_raster(args.tif)
    # Work only on the place's own extent (the clip covers the whole province).
    bx0 = min(p.bounds[0] for _, p in polys)
    by0 = min(p.bounds[1] for _, p in polys)
    bx1 = max(p.bounds[2] for _, p in polys)
    by1 = max(p.bounds[3] for _, p in polys)
    c0, c1 = max(0, int((bx0 - west) // cs)), min(arr.shape[1], int((bx1 - west) // cs) + 1)
    r0, r1 = max(0, int((north - by1) // cs)), min(arr.shape[0], int((north - by0) // cs) + 1)
    arr, west, north = arr[r0:r1, c0:c1], west + c0 * cs, north - r0 * cs
    cells, dropped_ha, dropped_n = cropland_cells(arr, west, north, cs, min_ha=args.min_ha)
    brgy_idx = assign_barangays(cells, polys)
    kept = [(c, b) for c, b in zip(cells, brgy_idx) if b >= 0]
    outside_ha = sum(c[2] for c, b in zip(cells, brgy_idx) if b < 0)
    names = [n for n, _ in polys]
    fish = water_edge_cells(arr, west, north, cs)
    fish_idx = assign_barangays(fish, polys)
    fish_kept = [(c, b) for c, b in zip(fish, fish_idx) if b >= 0]
    ha_by: dict[str, float] = {}
    for (lon, lat, ha), b in kept:
        ha_by[names[b]] = ha_by.get(names[b], 0.0) + ha
    payload = {
        "source": "ESA WorldCover 10 m 2021 v200 (CC BY 4.0), class 40 cropland, aggregated to 250 m cells",
        "cell_m": BLOCK * 10,
        "min_ha": args.min_ha,
        "barangays": names,
        "cells": [[round(lon, 5), round(lat, 5), round(ha, 2), b] for (lon, lat, ha), b in kept],
        "barangay_ha": {k: round(v, 1) for k, v in sorted(ha_by.items())},
        "fishing_cells": [[round(lon, 5), round(lat, 5), round(w, 1), b] for (lon, lat, w), b in fish_kept],
        "fishing_note": "Fishing and aquaculture anchors: cells with WorldCover water (80) or mangrove (95) and land, "
                        "at the land centroid; weight = min(water, land) pixels.",
        "dropped_small_cells": {"count": dropped_n, "hectares": round(dropped_ha, 1)},
        "outside_barangays_ha": round(outside_ha, 1),
    }
    out = args.out_dir / "cropland_cells.json"
    out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    total = sum(ha_by.values())
    print(f"{len(kept)} cells, {total:,.0f} ha in {len(ha_by)} barangays; dropped {dropped_n} small cells "
          f"({dropped_ha:,.0f} ha), outside barangays {outside_ha:,.0f} ha; {len(fish_kept)} fishing anchors -> {out}")


if __name__ == "__main__":
    main()
