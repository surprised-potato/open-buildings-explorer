#!/usr/bin/env python3
"""Fetch the full-resolution NAMRIA barangay polygons for Negros Occidental (unsimplified).

Source: github.com/faeldon/philippines-psgc-shapefiles release v1.0.1, PH_Adm4_BgySubMuns.shp.zip (200 MB, national,
NAMRIA/PSA phl_admbnda_adm4_psa_namria_20231106, PSGC 3Q 2026 codes). GDAL reads the zip remotely, so only the island's
polygons are transferred. Output: data/namria/negros_occidental_full.geojson (WGS84, gitignored) and a .json sidecar.
Credit NAMRIA and PSA (CC BY-IGO); the repository code is MIT.
Run: uv run python scripts/fetch_namria_fullres.py
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

TAG = "v1.0.1"
URL = f"https://github.com/faeldon/philippines-psgc-shapefiles/releases/download/{TAG}/PH_Adm4_BgySubMuns.shp.zip"
OUT = Path(__file__).resolve().parents[1] / "data" / "namria" / "negros_occidental_full.geojson"
BBOX = (122.25, 9.0, 123.6, 11.1)  # lon/lat of Negros Occidental plus a margin; filtered to our LGUs by location later


def main() -> int:
    if shutil.which("ogr2ogr") is None:
        print("ogr2ogr (GDAL) is not installed; install gdal-bin", file=sys.stderr)
        return 1
    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUT.with_suffix(".tmp.geojson")
    tmp.unlink(missing_ok=True)
    cmd = ["ogr2ogr", "-f", "GeoJSON", "-t_srs", "EPSG:4326", "-lco", "COORDINATE_PRECISION=7",
           "-spat", *map(str, BBOX), "-spat_srs", "EPSG:4326", str(tmp), f"/vsizip//vsicurl/{URL}"]
    subprocess.run(cmd, check=True)
    d = json.loads(tmp.read_text(encoding="utf-8"))
    n = len(d["features"])
    tmp.replace(OUT)
    OUT.with_suffix(".json").write_text(json.dumps({"source": URL, "tag": TAG, "features": n, "bbox": BBOX}, indent=1), encoding="utf-8")
    print(f"{n} barangay polygons -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
