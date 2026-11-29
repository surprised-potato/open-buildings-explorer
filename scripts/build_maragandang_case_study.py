#!/usr/bin/env python3
"""Parse, georeference, and validate the 2,190-point Maragandang 2 ground topographic survey
against FABDEM, GEDTM-30, and Copernicus GLO-30.

Output:
  public/data/_region/watershed/maragandang_survey.json

Run:
  uv run python scripts/build_maragandang_case_study.py
"""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import rasterio

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT  # noqa: E402

STUDY_MD = (
    REPO_ROOT.parent
    / "Maragandang Micro Hydro Power Plant"
    / "output_marker"
    / "Maragandang Micro Hydro Power Plant"
    / "Maragandang Micro Hydro Power Plant.md"
)

# Proposed Weir 2 anchor (Section 3.4 & Section 3.5 pt 545) + DEM-aligned refinement (dE=+60m, dN=-20m)
N0, E0 = 20128.50, 19272.90
LAT0 = 10.0 + 27.0 / 60.0 + 33.65 / 3600.0
LON0 = 123.0 + 5.0 / 60.0 + 19.84 / 3600.0
PH_LAT = 10.0 + 27.0 / 60.0 + 19.24 / 3600.0
PH_LON = 123.0 + 3.0 / 60.0 + 56.79 / 3600.0
SHIFT_E_M = 60.0
SHIFT_N_M = -20.0
M_PER_DEG_LAT = 110615.0
M_PER_DEG_LON = 111320.0 * math.cos(math.radians(LAT0))

LANDMARK_KEYS = (
    "proposed weir",
    "option powerhouse",
    "proposed desander",
    "proposed surge tank",
    "top bridge",
    "corner bridge",
)


def to_lonlat(n: float, e: float) -> tuple[float, float]:
    lon = LON0 + (e - E0 + SHIFT_E_M) / M_PER_DEG_LON
    lat = LAT0 + (n - N0 + SHIFT_N_M) / M_PER_DEG_LAT
    return round(lon, 6), round(lat, 6)


def main() -> int:
    if not STUDY_MD.exists():
        raise SystemExit(f"Study markdown not found: {STUDY_MD}")

    lines = STUDY_MD.read_text(encoding="utf-8").splitlines()
    row_re = re.compile(
        r"^\|\s*(\d+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([^|]*)\|"
        r"(?:\s*(\d+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([^|]*)\|)?"
    )
    pts: list[tuple[int, float, float, float, str]] = []
    for ln in lines[1570:2900]:
        m = row_re.match(ln)
        if not m:
            continue
        pts.append((int(m.group(1)), float(m.group(2)), float(m.group(3)), float(m.group(4)), m.group(5).strip()))
        if m.group(6):
            pts.append((int(m.group(6)), float(m.group(7)), float(m.group(8)), float(m.group(9)), m.group(10).strip()))

    pts.sort(key=lambda x: x[0])
    coords = [to_lonlat(n, e) for _, n, e, _, _ in pts]
    z_surv = np.array([z for _, _, _, z, _ in pts], dtype=np.float64)

    dem_stats: dict[str, dict] = {}
    dem_samples: dict[str, np.ndarray] = {}
    for key, fname in [
        ("fabdem", "fabdem_negros-occidental.tif"),
        ("gedtm30", "gedtm30_negros-occidental.tif"),
        ("copernicus", "copernicus_glo30_negros-occidental.tif"),
    ]:
        tif = REPO_ROOT / "data" / "dem" / fname
        with rasterio.open(tif) as src:
            z_dem = np.array([float(v[0]) for v in src.sample(coords)], dtype=np.float64)
        dem_samples[key] = z_dem
        diff = z_dem - z_surv
        bias = float(np.mean(diff))
        centered = diff - bias
        dem_stats[key] = {
            "n": len(pts),
            "bias_m": round(bias, 2),
            "mae_m": round(float(np.mean(np.abs(centered))), 2),
            "rmse_m": round(float(np.sqrt(np.mean(centered**2))), 2),
            "corr": round(float(np.corrcoef(z_surv, z_dem)[0, 1]), 5),
        }

    # Build a clean surveyed corridor centerline by binning points in 45 m Easting slices (east -> west)
    e_vals = np.array([e for _, _, e, _, _ in pts])
    n_vals = np.array([n for _, n, _, _, _ in pts])
    e_max, e_min = float(e_vals.max()), float(e_vals.min())
    corridor: list[list[float]] = []
    corridor_profile: list[dict] = []
    bin_w = 50.0
    e_cur = e_max
    cum_m = 0.0
    prev_ll: tuple[float, float] | None = None
    while e_cur >= e_min:
        mask = (e_vals <= e_cur) & (e_vals > e_cur - bin_w)
        if np.any(mask):
            med_n = float(np.median(n_vals[mask]))
            med_e = float(np.median(e_vals[mask]))
            med_z = float(np.median(z_surv[mask]))
            med_fab = float(np.median(dem_samples["fabdem"][mask]))
            med_ged = float(np.median(dem_samples["gedtm30"][mask]))
            ll = to_lonlat(med_n, med_e)
            if prev_ll is not None:
                cum_m += math.hypot((ll[0] - prev_ll[0]) * M_PER_DEG_LON, (ll[1] - prev_ll[1]) * M_PER_DEG_LAT)
            prev_ll = ll
            corridor.append([ll[0], ll[1]])
            corridor_profile.append({
                "dist_m": round(cum_m, 1),
                "z_survey": round(med_z, 1),
                "z_fabdem": round(med_fab, 1),
                "z_gedtm30": round(med_ged, 1),
            })
        e_cur -= bin_w

    # Extract key labeled engineering landmarks (deduplicated by label)
    landmarks: list[dict] = []
    seen_lbl: set[str] = set()
    for (pid, n, e, z, desc), ll in zip(pts, coords):
        low = desc.lower()
        if any(k in low for k in LANDMARK_KEYS):
            key = low.split("(")[0].strip()
            if key in seen_lbl:
                continue
            seen_lbl.add(key)
            landmarks.append({
                "id": pid,
                "label": desc,
                "coord": [ll[0], ll[1]],
                "elev_m": round(z, 1),
            })

    # Sample ~440 survey points (every 5th point) for visual scatter overlay on the map
    sample_pts = [
        [coords[i][0], coords[i][1], round(pts[i][3], 1)]
        for i in range(0, len(pts), 5)
    ]

    out = {
        "meta": {
            "name": "Maragandang 2 Mini-Hydro Power Project",
            "location": "Brgy. Mailum, Bago City, Negros Occidental",
            "point_count": len(pts),
            "survey_date": "December 2016 (total-station traverse)",
            "weir_coord": [round(LON0, 6), round(LAT0, 6)],
            "powerhouse_coord": [round(PH_LON, 6), round(PH_LAT, 6)],
            "study_gross_head_m": 225.89,
            "study_net_head_m": 213.69,
            "study_design_flow_cms": 0.67,
            "study_firm_flow_cms": 0.28,
            "study_capacity_kw": 1120,
            "study_gwh_yr": 5.68,
            "study_grid_km": 0.6,
            "alignment_note": "Local north-up metric survey grid anchored at Proposed Weir 2 (pt 545) with +60 m E / -20 m N terrain alignment; vertical datum offset (~11.5 m) cancels in relative head.",
        },
        "dem_validation": dem_stats,
        "corridor": corridor,
        "corridor_profile": corridor_profile,
        "landmarks": landmarks,
        "sample_points": sample_pts,
    }

    out_path = REPO_ROOT / "public" / "data" / "_region" / "watershed" / "maragandang_survey.json"
    out_path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(f"Wrote {out_path} ({size_kb:.1f} KB): {len(pts)} pts, {len(corridor)} corridor nodes, {len(landmarks)} landmarks")
    for k, v in dem_stats.items():
        print(f"  {k:12s}: bias={v['bias_m']:+.2f}m, MAE={v['mae_m']:.2f}m, RMSE={v['rmse_m']:.2f}m, r={v['corr']:.5f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
