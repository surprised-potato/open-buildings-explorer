"""Download Google Open Buildings 2.5D Temporal (Sentinel-2 based) for the region, once, at its real resolution.

Source: public bucket gs://open-buildings-temporal-data/v1 (CC BY 4.0 or ODbL; Sirko et al. 2023,
arXiv:2310.11622). One image per year, 2016-2023, each a set of 12.5 km UTM tiles at 0.5 m pixels with
internal overviews. The model's effective resolution is about 4 m, so only the 4 m overview is read
(HTTP range requests, no full files):
  building_presence  every year   -> data/obt/<year>/<tile>_p.tif   uint8, 0-250 = confidence 0-1, 255 nodata
  building_height    2023 only    -> data/obt/<year>/<tile>_h.tif   uint8, 0.5 m steps (0-100 m), 255 nodata
plus data/obt/<year>/presence.vrt (and height.vrt) mosaics. Index files: data/obt/manifests/.
Tiles are those touching the region's LGU outlines (OSM snapshot). Reruns skip what is already there.
Run: uv run python -I scripts/fetch_open_buildings_temporal.py [--years 2016-2023] [--height-years 2023]
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

BUCKET = "https://storage.googleapis.com/open-buildings-temporal-data/"
OUT = REPO_ROOT / "data" / "obt"
EPSG = 32651  # UTM 51N covers Negros
MANIFEST_PREFIXES = ("33", "35")  # S2 face-cell tokens whose zone-51N manifests list the Visayas tiles
OVERVIEW_4M = 11  # 25000 px / 3125 px = 8 x 0.5 m


def utm51(lon: float, lat: float) -> tuple[float, float]:
    """WGS84 -> UTM zone 51N (Snyder's series; well under 1 m here, enough to pick tiles)."""
    a, f, k0, lon0 = 6378137.0, 1 / 298.257223563, 0.9996, math.radians(123)
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    phi, lam = math.radians(lat), math.radians(lon)
    n = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
    t, c, aa = math.tan(phi) ** 2, ep2 * math.cos(phi) ** 2, (lam - lon0) * math.cos(phi)
    m = a * ((1 - e2 / 4 - 3 * e2**2 / 64 - 5 * e2**3 / 256) * phi
             - (3 * e2 / 8 + 3 * e2**2 / 32 + 45 * e2**3 / 1024) * math.sin(2 * phi)
             + (15 * e2**2 / 256 + 45 * e2**3 / 1024) * math.sin(4 * phi) - (35 * e2**3 / 3072) * math.sin(6 * phi))
    x = k0 * n * (aa + (1 - t + c) * aa**3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep2) * aa**5 / 120) + 500000
    y = k0 * (m + n * math.tan(phi) * (aa * aa / 2 + (5 - t + 9 * c + 4 * c * c) * aa**4 / 24
                                       + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * aa**6 / 720))
    return x, y


def region_land_utm(region: str):
    from shapely import transform
    from shapely.geometry import shape
    from shapely.ops import unary_union

    reg = load_region(region)
    rels = {p["osm_relation"] for p in reg["places"] if p.get("osm_relation")}
    feats = json.loads((REPO_ROOT / "data" / "osm" / region / "boundaries.geojson").read_text(encoding="utf-8"))["features"]
    land = unary_union([shape(f["geometry"]).buffer(0) for f in feats if f["properties"].get("osm_relation") in rels])
    return transform(land, lambda xy: [utm51(x, y) for x, y in xy])


def manifest(prefix: str, year: int) -> dict:
    name = f"{prefix}_EPSG_{EPSG}_{year}_06_30.json"
    path = OUT / "manifests" / name
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(BUCKET + "v1/manifests/" + name, path)
    return json.loads(path.read_text(encoding="utf-8"))


def tiles_for(year: int, land) -> list[dict]:
    from shapely.geometry import box

    out = []
    for prefix in MANIFEST_PREFIXES:
        m = manifest(prefix, year)
        base = m["uriPrefix"].replace("gs://open-buildings-temporal-data/", "")
        for ts in m["tilesets"]:
            for s in ts["sources"]:
                t, d = s["affineTransform"], s["dimensions"]
                b = box(t["translateX"], t["translateY"] + d["height"] * t["scaleY"],
                        t["translateX"] + d["width"] * t["scaleX"], t["translateY"])
                if b.intersects(land):
                    out.append({"uri": base + s["uris"][0], "bounds": list(b.bounds)})
    return out


def fetch(uri: str, band: int, dest: Path, scale_max: float, out_max: int) -> int:
    if dest.exists():
        return 0
    tmp = dest.with_suffix(".part.tif")
    cmd = ["gdal_translate", "-q", "-oo", f"OVERVIEW_LEVEL={OVERVIEW_4M}", "-b", str(band),
           "-scale", "0", str(scale_max), "0", str(out_max), "-ot", "Byte", "-a_nodata", "255",
           "-co", "COMPRESS=DEFLATE", "-co", "TILED=YES", "/vsicurl/" + BUCKET + uri, str(tmp)]
    env = {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "CPL_VSIL_CURL_CHUNK_SIZE": "1048576",
           "GDAL_HTTP_MULTIRANGE": "YES", "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "GDAL_HTTP_VERSION": "2",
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
    ap.add_argument("--years", default="2016-2023")
    ap.add_argument("--height-years", default="2023")
    ap.add_argument("--workers", type=int, default=24)
    args = ap.parse_args()

    land = region_land_utm(args.region)
    jobs = []
    for year in parse_years(args.years):
        tiles = tiles_for(year, land)
        ydir = OUT / str(year)
        ydir.mkdir(parents=True, exist_ok=True)
        (ydir / "tiles.json").write_text(json.dumps(tiles, indent=1) + "\n", encoding="utf-8")
        for t in tiles:
            stem = Path(t["uri"]).stem
            # presence 0-1 -> 0-250; height 0-100 m -> 0-200 (0.5 m steps)
            jobs.append((t["uri"], 3, ydir / f"{stem}_p.tif", 1, 250))
            if year in parse_years(args.height_years):
                jobs.append((t["uri"], 2, ydir / f"{stem}_h.tif", 100, 200))
        print(f"{year}: {len(tiles)} tiles")
    done = 0
    with ThreadPoolExecutor(args.workers) as ex:
        for i, n in enumerate(ex.map(lambda j: fetch(*j), jobs), 1):
            done += n
            if i % 50 == 0 or i == len(jobs):
                print(f"  {i}/{len(jobs)} files, {done / 1e6:.0f} MB written this run", flush=True)
    for year in parse_years(args.years):
        ydir = OUT / str(year)
        for kind, suffix in (("presence", "_p.tif"), ("height", "_h.tif")):
            files = sorted(str(p) for p in ydir.glob(f"*{suffix}"))
            if files:
                subprocess.run(["gdalbuildvrt", "-q", str(ydir / f"{kind}.vrt"), *files], check=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
