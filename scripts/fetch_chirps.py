#!/usr/bin/env python3
"""Fetch 20-year historical rainfall climatology (2005-2024) for Negros Occidental.

Default source: Copernicus ERA5-Land daily precipitation (~9 km, CC BY 4.0) via Open-Meteo
Historical Archive API (fast batched 20-year daily time series for exact monthly mean,
El Nino P10 dry year, P50 normal, and La Nina P90 wet year).

Outputs:
  data/rainfall/chirps_negros-occidental_climatology.npz
  public/data/_region/watershed/rainfall_meta.json

Run:
  uv run python scripts/fetch_chirps.py
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"


def fetch_era5_grid(
    bbox: tuple[float, float, float, float],
    start_year: int,
    end_year: int,
    nx: int = 5,
    ny: int = 6,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, list[float]]:
    west, south, east, north = bbox
    lons = np.linspace(west, east, nx)
    lats = np.linspace(north, south, ny)  # row 0 = north, row ny-1 = south

    pts: list[tuple[int, int, float, float]] = []
    for r, lat in enumerate(lats):
        for c, lon in enumerate(lons):
            pts.append((r, c, float(lon), float(lat)))

    years = list(range(start_year, end_year + 1))
    nyrs = len(years)
    yr_idx = {y: i for i, y in enumerate(years)}

    monthly_mean = np.zeros((12, ny, nx), dtype=np.float32)
    monthly_p10 = np.zeros((12, ny, nx), dtype=np.float32)
    monthly_p50 = np.zeros((12, ny, nx), dtype=np.float32)
    monthly_p90 = np.zeros((12, ny, nx), dtype=np.float32)

    batch_size = 8
    for i in range(0, len(pts), batch_size):
        batch = pts[i : i + batch_size]
        params = {
            "latitude": ",".join(f"{p[3]:.4f}" for p in batch),
            "longitude": ",".join(f"{p[2]:.4f}" for p in batch),
            "start_date": f"{start_year}-01-01",
            "end_date": f"{end_year}-12-31",
            "daily": "precipitation_sum",
            "timezone": "Asia/Manila",
        }
        print(f"  Fetching ERA5-Land batch {i // batch_size + 1}/{(len(pts) + batch_size - 1) // batch_size} ({len(batch)} grid points)...", flush=True)
        resp = None
        for attempt in range(6):
            try:
                resp = requests.get(ARCHIVE_URL, params=params, timeout=45)
                if resp.status_code == 429:
                    wait = 20 * (attempt + 1)
                    print(f"    429 rate-limited, waiting {wait}s...", flush=True)
                    time.sleep(wait)
                    continue
                resp.raise_for_status()
                break
            except requests.RequestException as exc:
                wait = 10 * (attempt + 1)
                print(f"    transient error ({exc.__class__.__name__}), retrying in {wait}s...", flush=True)
                time.sleep(wait)
        if resp is None or not resp.ok:
            raise RuntimeError("Failed to fetch ERA5-Land batch after retries")
        payload = resp.json()
        if isinstance(payload, dict):
            payload = [payload]

        for (r, c, _, _), item in zip(batch, payload):
            times = item["daily"]["time"]
            precs = item["daily"]["precipitation_sum"]
            ym = np.zeros((nyrs, 12), dtype=np.float64)
            for dt_s, val in zip(times, precs):
                if val is None:
                    continue
                y = int(dt_s[:4])
                m = int(dt_s[5:7]) - 1
                yi = yr_idx.get(y)
                if yi is not None:
                    ym[yi, m] += float(val)
            monthly_mean[:, r, c] = np.mean(ym, axis=0)
            monthly_p10[:, r, c] = np.percentile(ym, 10, axis=0)
            monthly_p50[:, r, c] = np.percentile(ym, 50, axis=0)
            monthly_p90[:, r, c] = np.percentile(ym, 90, axis=0)

        if i + batch_size < len(pts):
            time.sleep(0.35)

    return monthly_mean, monthly_p10, monthly_p50, monthly_p90, [west, south, east, north]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--start-year", type=int, default=2005)
    ap.add_argument("--end-year", type=int, default=2024)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    out_npz = REPO_ROOT / "data" / "rainfall" / f"chirps_{args.region}_climatology.npz"
    out_meta = REPO_ROOT / "public" / "data" / "_region" / "watershed" / "rainfall_meta.json"
    if out_npz.exists() and out_meta.exists() and not args.force:
        print(f"Using cached {out_npz}")
        return 0

    reg = load_region(args.region)
    bbox = tuple(float(x) for x in reg["bbox"])
    print(f"Fetching 20-year daily ERA5-Land rainfall ({args.start_year}-{args.end_year}) for {args.region}...", flush=True)
    monthly_mean, monthly_p10, monthly_p50, monthly_p90, grid_bbox = fetch_era5_grid(
        bbox, args.start_year, args.end_year
    )
    annual_mean = np.sum(monthly_mean, axis=0).astype(np.float32)

    out_npz.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out_npz,
        monthly_mean=monthly_mean,
        monthly_p10=monthly_p10,
        monthly_p50=monthly_p50,
        monthly_p90=monthly_p90,
        annual_mean=annual_mean,
        bbox=np.array(grid_bbox, dtype=np.float64),
        years=np.arange(args.start_year, args.end_year + 1, dtype=np.int32),
    )

    out_meta.parent.mkdir(parents=True, exist_ok=True)
    meta = {
        "source": "Copernicus ERA5-Land daily precipitation (via Open-Meteo Archive, 2005-2024)",
        "license": "CC BY 4.0 (Copernicus / Open-Meteo)",
        "years": [args.start_year, args.end_year],
        "bbox": grid_bbox,
        "shape": list(monthly_mean.shape[1:]),
        "province_annual_mean_mm": round(float(np.mean(annual_mean)), 1),
        "province_monthly_mean_mm": [round(float(np.mean(monthly_mean[m])), 1) for m in range(12)],
        "province_monthly_dry_p10_mm": [round(float(np.mean(monthly_p10[m])), 1) for m in range(12)],
        "province_monthly_wet_p90_mm": [round(float(np.mean(monthly_p90[m])), 1) for m in range(12)],
    }
    out_meta.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(f"Saved {out_npz} (mean annual rain: {meta['province_annual_mean_mm']} mm/yr)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
