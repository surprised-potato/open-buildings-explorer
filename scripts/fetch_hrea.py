"""Download HREA (High Resolution Electricity Access) v1.1 settlement rasters for the region, once.

Source: public bucket s3://globalnightlight/HREAv1.1_COGs/<ISO3>/ (University of Michigan with the World
Bank's Light Every Night project, CC BY 4.0; methods at hrea.isr.umich.edu). Each year is
one national 1 arc-second (about 30 m) Cloud Optimized GeoTIFF on HRSL settlement pixels, derived from every
VIIRS-DNB night of that year:
  set_lightscore  probability that the settlement is electrified (0-1)      every year 2013-2020
  set_prplit      proportion of nights the settlement was lit (0-1)         2020
Only the window covering the region's bbox is read (HTTP range requests), aligned to the source pixel grid, and
kept as Float32 (nodata -999999) so "no settlement pixel" never turns into "dark":
  data/hrea/<year>/lightscore.tif, data/hrea/2020/prplit.tif, data/hrea/manifest.json
Reruns skip files already there.
Run: uv run python -I scripts/fetch_hrea.py [--region negros-occidental] [--years 2013-2020]
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

BUCKET = "https://globalnightlight.s3.amazonaws.com/HREAv1.1_COGs/"
OUT = REPO_ROOT / "data" / "hrea"
ISO3 = "PHL"
# Geotransform of the national PHL rasters (all HREA PHL layers share it; checked with gdalinfo).
ORIGIN_X, ORIGIN_Y, PIXEL = 114.046994613, 21.121814902, 1 / 3600
NODATA = -999999.0
CITATION = ("HREA v1.1, University of Michigan / World Bank Light Every Night (hrea.isr.umich.edu), "
            "derived from NASA/NOAA VIIRS-DNB; CC BY 4.0")


def url(layer: str, year: int) -> str:
    return f"{BUCKET}{ISO3}/{ISO3}/{layer}/{ISO3}_{layer}_{year}.tif"


def src_window(bbox: tuple[float, float, float, float]) -> tuple[int, int, int, int]:
    """(xoff, yoff, width, height) in source pixels covering bbox (west, south, east, north), whole pixels."""
    west, south, east, north = bbox
    x0 = math.floor((west - ORIGIN_X) / PIXEL)
    x1 = math.ceil((east - ORIGIN_X) / PIXEL)
    y0 = math.floor((ORIGIN_Y - north) / PIXEL)
    y1 = math.ceil((ORIGIN_Y - south) / PIXEL)
    return x0, y0, x1 - x0, y1 - y0


def fetch(layer: str, year: int, win: tuple[int, int, int, int], dest: Path) -> int:
    if dest.exists():
        return 0
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".part.tif")
    cmd = ["gdal_translate", "-q", "-srcwin", *map(str, win), "-co", "COMPRESS=DEFLATE", "-co", "PREDICTOR=3",
           "-co", "TILED=YES", "/vsicurl/" + url(layer, year), str(tmp)]
    env = {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "CPL_VSIL_CURL_CHUNK_SIZE": "1048576",
           "GDAL_HTTP_MULTIRANGE": "YES", "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES",
           "GDAL_HTTP_MAX_RETRY": "5", "GDAL_HTTP_RETRY_DELAY": "3", "PATH": "/usr/bin:/bin"}
    subprocess.run(cmd, check=True, env=env)
    tmp.replace(dest)
    return dest.stat().st_size


def parse_years(s: str) -> list[int]:
    if "-" in s:
        a, b = s.split("-")
        return list(range(int(a), int(b) + 1))
    return [int(x) for x in s.split(",") if x]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--years", default="2013-2020")
    ap.add_argument("--prplit-years", default="2020")
    args = ap.parse_args()

    bbox = tuple(load_region(args.region)["bbox"])
    win = src_window(bbox)  # type: ignore[arg-type]
    jobs = [("set_lightscore", y, OUT / str(y) / "lightscore.tif") for y in parse_years(args.years)]
    jobs += [("set_prplit", y, OUT / str(y) / "prplit.tif") for y in parse_years(args.prplit_years)]
    total = 0
    for layer, year, dest in jobs:
        n = fetch(layer, year, win, dest)
        total += n
        print(f"{layer} {year}: {'kept' if not n else f'{n / 1e6:.1f} MB'}", flush=True)
    files = {f"{layer}_{year}": {"url": url(layer, year), "path": str(dest.relative_to(REPO_ROOT))}
             for layer, year, dest in jobs}
    (OUT / "manifest.json").write_text(json.dumps({
        "source": CITATION, "licence": "CC BY 4.0", "region": args.region, "bbox": list(bbox),
        "src_window": list(win), "nodata": NODATA, "files": files}, indent=1) + "\n", encoding="utf-8")
    print(f"{total / 1e6:.1f} MB written this run")
    return 0


if __name__ == "__main__":
    sys.exit(main())
