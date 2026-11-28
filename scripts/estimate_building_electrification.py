"""Likely electricity access per building from night lights (HREA v1.1, VIIRS-based), with the people living there.

Inputs : data/hrea/<year>/lightscore.tif (2013-2020) and data/hrea/2020/prplit.tif, from scripts/fetch_hrea.py
         (1 arc-second, about 30 m, on HRSL settlement pixels; Float32 0-1, nodata -999999);
         <place>_buildings.pmtiles; boundaries.geojson; building_population.bin and
         building_population_worldpop.bin (people, both estimates); building_first_seen.bin (built after 2020?)
Method : each footprint takes the highest HREA value among the pixels touching it after a BUFFER_M buffer
         (building centroids often fall just off a settlement pixel). Lightscore is HREA's probability that the
         settlement is electrified; prplit is the share of nights it was lit. Remoteness is the distance from the
         building to the nearest lit pixel (lightscore 2020 >= LIT), from a distance transform of the 2020 grid.
         Classes (u8):
           0 no data: no settlement pixel nearby and lit area within REMOTE_M
           1 built after 2020 (first seen 2021 or later): HREA ends in 2020, so it cannot know
           2 likely electrified       lightscore >= LIT
           3 uncertain                UNLIT <= lightscore < LIT
           4 likely unelectrified     lightscore < UNLIT
           5 likely unelectrified and remote (class 4, nearest lit pixel at least REMOTE_M away)
           6 remote, no settlement score: no HREA pixel nearby and nearest lit pixel at least REMOTE_M away
Outputs: building_electrification.bin  'BELE' header <4I (magic, version, n, 2020), sorted 16-byte ids, then
           u8 arrays: class, lightscore x250 (255 none), prplit x250 (255 none), lit-since code
           (0 not lit in 2020, 1 lit since 2013, 2..8 lit from 2014..2020), distance to lit area in 100 m (255 = 25.5 km+)
         building_electrification.json  thresholds, sources, caveats, counts and people by class (LGU, barangay),
           share of buildings lit per year 2013-2020
         unelectrified_clusters.geojson  classes 4-6 grouped on a CLUSTER_M grid: buildings, people (both
           estimates), remote buildings, mean distance to lit area, barangay
Run: uv run python scripts/estimate_building_electrification.py [--place slug]
"""
from __future__ import annotations

import argparse
import json
import math
import struct
import subprocess
import sys
import tempfile
import uuid
from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, add_place_argument, current_place  # noqa: E402

PLACE = current_place()
OUT_DIR = PLACE.out_dir
HREA = REPO_ROOT / "data" / "hrea"
YEARS = list(range(2013, 2021))
MAGIC = 0x454C4542  # 'BELE'
MAGIC_BPOP = 0x504F5042
MAGIC_BFSN = 0x4E534642
PIXEL = 1 / 3600
NODATA = -999999.0
LIT = 0.5  # lightscore at or above: likely electrified
UNLIT = 0.2  # below: likely unelectrified
REMOTE_M = 1000.0
BUFFER_M = 15.0
MARGIN_DEG = 0.25  # lit areas this far outside the place still count for remoteness
CLUSTER_M = 250.0
POST_2020_CODE = 6  # building_first_seen code 6 = first seen 2021 (built mid-2020 to mid-2021)
CLASS_LABELS = ["No data", "Built after 2020", "Likely electrified", "Uncertain", "Likely unelectrified",
                "Unelectrified, remote", "Remote, no settlement score"]
SOURCE = ("HREA v1.1 settlement lightscore and proportion of nights lit, 2013-2020 (University of Michigan / "
          "World Bank Light Every Night, from NASA/NOAA VIIRS-DNB), CC BY 4.0")
CAVEAT = ("Estimate from night-time satellite light. HREA ends in 2020; VIIRS pixels are about 500 m and HREA "
          "downscales them statistically to 30 m settlements. Homes with a few bulbs or solar home systems can look "
          "dark, so 'likely unelectrified' marks a place to check on the ground, not a fact. Thresholds "
          f"(electrified >= {LIT}, unelectrified < {UNLIT}, remote >= {REMOTE_M / 1000:g} km from a lit pixel) are assumptions.")


def raster_origin(tif: Path) -> tuple[float, float, int, int]:
    info = json.loads(subprocess.run(["gdalinfo", "-json", str(tif)], check=True, capture_output=True, text=True).stdout)
    gt = info["geoTransform"]
    return gt[0], gt[3], info["size"][0], info["size"][1]


def grid_window(origin: tuple[float, float, int, int], bbox: tuple[float, float, float, float]) -> tuple[int, int, int, int]:
    """(xoff, yoff, w, h) in pixels covering bbox (west, south, east, north), clipped to the raster."""
    ox, oy, nx, ny = origin
    west, south, east, north = bbox
    x0 = max(0, math.floor((west - ox) / PIXEL))
    x1 = min(nx, math.ceil((east - ox) / PIXEL))
    y0 = max(0, math.floor((oy - north) / PIXEL))
    y1 = min(ny, math.ceil((oy - south) / PIXEL))
    return x0, y0, max(0, x1 - x0), max(0, y1 - y0)


def read_float(tif: Path, win: tuple[int, int, int, int]) -> np.ndarray:
    """Float32 window, nodata as NaN."""
    with tempfile.TemporaryDirectory(prefix="hrea_") as tmp:
        out = Path(tmp) / "w.bin"
        subprocess.run(["gdal_translate", "-q", "-of", "ENVI", "-ot", "Float32", "-srcwin", *map(str, win), str(tif), str(out)], check=True)
        a = np.fromfile(out, dtype="<f4").reshape(win[3], win[2])
    return np.where((a <= NODATA + 1) | ~np.isfinite(a), np.nan, np.clip(a, 0, 1)).astype(np.float32)


def footprint_max(bounds: np.ndarray, stack: np.ndarray, west: float, north: float, lat0: float) -> np.ndarray:
    """(layers, N) highest value among pixels touching each footprint's bounds grown by BUFFER_M; NaN = none."""
    dlat = BUFFER_M / 110_540.0
    dlon = BUFFER_M / (111_320.0 * math.cos(math.radians(lat0)))
    _, rows, cols = stack.shape
    c0 = np.clip(np.floor((bounds[:, 0] - dlon - west) / PIXEL).astype(np.int64), 0, cols)
    c1 = np.clip(np.floor((bounds[:, 2] + dlon - west) / PIXEL).astype(np.int64) + 1, 0, cols)
    r0 = np.clip(np.floor((north - bounds[:, 3] - dlat) / PIXEL).astype(np.int64), 0, rows)
    r1 = np.clip(np.floor((north - bounds[:, 1] + dlat) / PIXEL).astype(np.int64) + 1, 0, rows)
    out = np.full((stack.shape[0], len(bounds)), np.nan, dtype=np.float32)
    for k in range(len(bounds)):
        if c0[k] >= c1[k] or r0[k] >= r1[k]:
            continue
        block = stack[:, r0[k]:r1[k], c0[k]:c1[k]].reshape(stack.shape[0], -1)
        if np.isnan(block).all():
            continue
        out[:, k] = np.nanmax(np.where(np.isnan(block), -1, block), axis=1)
        out[:, k][out[:, k] < 0] = np.nan
    return out


def lit_since(series: np.ndarray) -> np.ndarray:
    """(years, N) lightscore -> 0 not lit in the last year, 1 lit in every year, k+1 lit from year index k on."""
    lit = np.nan_to_num(series, nan=0.0) >= LIT
    tail = np.flip(np.cumprod(np.flip(lit, 0), axis=0), 0).astype(bool)
    first = np.where(tail.any(0), tail.argmax(0), -1)
    return np.where(first < 0, 0, first + 1).astype(np.uint8)


def lit_distance(ls2020: np.ndarray, lat0: float) -> np.ndarray:
    """Metres from each pixel centre to the nearest lit pixel centre (inf when there is none)."""
    from scipy.ndimage import distance_transform_edt

    lit = np.nan_to_num(ls2020, nan=0.0) >= LIT
    if not lit.any():
        return np.full(ls2020.shape, np.inf, dtype=np.float32)
    dy = PIXEL * 110_540.0
    dx = PIXEL * 111_320.0 * math.cos(math.radians(lat0))
    return distance_transform_edt(~lit, sampling=(dy, dx)).astype(np.float32)


def classify(ls: np.ndarray, dist_m: np.ndarray, post_2020: np.ndarray) -> np.ndarray:
    cls = np.zeros(len(ls), dtype=np.uint8)
    has = ~np.isnan(ls)
    remote = dist_m >= REMOTE_M
    cls[has & (ls >= LIT)] = 2
    cls[has & (ls >= UNLIT) & (ls < LIT)] = 3
    cls[has & (ls < UNLIT)] = 4
    cls[has & (ls < UNLIT) & remote] = 5
    cls[~has & remote] = 6
    cls[post_2020] = 1
    return cls


def scale_u8(v: np.ndarray) -> np.ndarray:
    return np.where(np.isnan(v), 255, np.round(np.clip(v, 0, 1) * 250)).astype(np.uint8)


def read_sorted_table(path: Path, magic: int, dtype: str) -> tuple[np.ndarray, np.ndarray] | None:
    """(ids as (n,16) u1, first value array) from a sorted-id binary written by the pipeline."""
    if not path.exists():
        return None
    buf = path.read_bytes()
    m, _, n, _ = struct.unpack_from("<4I", buf, 0)
    if m != magic:
        return None
    ids = np.frombuffer(buf, dtype="u1", count=16 * n, offset=16).reshape(n, 16)
    vals = np.frombuffer(buf, dtype=dtype, count=n, offset=16 + 16 * n)
    return ids, vals


def lookup(table: tuple[np.ndarray, np.ndarray] | None, keys: np.ndarray, missing: float) -> np.ndarray:
    """Values for (N,16) keys from a sorted table; `missing` where absent."""
    out = np.full(len(keys), missing, dtype=np.float64)
    if table is None or not len(keys):
        return out
    ids, vals = table
    tv = ids.copy().view("V16").ravel()
    kv = np.ascontiguousarray(keys).view("V16").ravel()
    pos = np.clip(np.searchsorted(tv, kv), 0, len(tv) - 1)
    hit = tv[pos] == kv
    out[hit] = vals[pos[hit]]
    return out


def clusters(lon: np.ndarray, lat: np.ndarray, cls: np.ndarray, dist_m: np.ndarray, res_psa: np.ndarray,
             res_wp: np.ndarray, brgy: list[str], lat0: float) -> list[dict[str, Any]]:
    """Unelectrified buildings (classes 4-6) grouped on a CLUSTER_M grid, as GeoJSON polygons."""
    kx = 111_320.0 * math.cos(math.radians(lat0))
    ky = 110_540.0
    sel = np.flatnonzero(np.isin(cls, (4, 5, 6)))
    cells: dict[tuple[int, int], list[int]] = {}
    for i in sel:
        cells.setdefault((int(lon[i] * kx // CLUSTER_M), int(lat[i] * ky // CLUSTER_M)), []).append(int(i))
    feats = []
    for (cx, cy), idx in cells.items():
        x0, y0 = cx * CLUSTER_M / kx, cy * CLUSTER_M / ky
        x1, y1 = (cx + 1) * CLUSTER_M / kx, (cy + 1) * CLUSTER_M / ky
        ia = np.array(idx)
        d = dist_m[ia]
        d = d[np.isfinite(d)]
        remote = int(np.isin(cls[ia], (5, 6)).sum())
        feats.append({
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [[[round(x0, 6), round(y0, 6)], [round(x1, 6), round(y0, 6)],
                                                              [round(x1, 6), round(y1, 6)], [round(x0, 6), round(y1, 6)],
                                                              [round(x0, 6), round(y0, 6)]]]},
            "properties": {
                "place": PLACE.slug,
                "lgu": PLACE.setting("display_name", PLACE.slug),
                "barangay": Counter(brgy[i] for i in idx).most_common(1)[0][0],
                "buildings": len(idx),
                "remote_buildings": remote,
                "people_psa": round(float(res_psa[ia].sum()), 1),
                "people_wp": round(float(res_wp[ia].sum()), 1),
                "dist_lit_km": round(float(d.mean()) / 1000, 2) if d.size else None,
                "remote": remote * 2 >= len(idx),
            },
        })
    return feats


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    ap.parse_args()
    from shapely import bounds as shp_bounds
    from shapely import points
    from shapely.geometry import shape
    from shapely.strtree import STRtree

    from enrich_osm_buildings import load_stitched_buildings

    tifs = [HREA / str(y) / "lightscore.tif" for y in YEARS] + [HREA / "2020" / "prplit.tif"]
    missing = [str(t) for t in tifs if not t.exists()]
    if missing:
        raise SystemExit(f"Missing HREA rasters {missing}; run scripts/fetch_hrea.py")
    origin = raster_origin(tifs[0])
    west, south, east, north = PLACE.bbox
    lat0 = (south + north) / 2
    win = grid_window(origin, (west, south, east, north))
    wide = grid_window(origin, (west - MARGIN_DEG, south - MARGIN_DEG, east + MARGIN_DEG, north + MARGIN_DEG))
    stack = np.stack([read_float(t, win) for t in tifs])  # years..., prplit
    win_west = origin[0] + win[0] * PIXEL
    win_north = origin[1] - win[1] * PIXEL
    dist_wide = lit_distance(read_float(tifs[len(YEARS) - 1], wide), lat0)
    dist = dist_wide[win[1] - wide[1]: win[1] - wide[1] + win[3], win[0] - wide[0]: win[0] - wide[0] + win[2]]

    with tempfile.TemporaryDirectory(prefix=f"{PLACE.slug}_bel_") as tmp:
        ids, geoms, _, _ = load_stitched_buildings(PLACE.pmtiles("buildings"), Path(tmp))
    keep, keys = [], []
    for i, bid in enumerate(ids):
        try:
            keys.append(np.frombuffer(uuid.UUID(str(bid)).bytes, dtype="u1"))
        except ValueError:
            continue
        keep.append(i)
    geoms = [geoms[i] for i in keep]
    keys_arr = np.vstack(keys) if keys else np.zeros((0, 16), dtype="u1")

    fc = json.loads((OUT_DIR / "boundaries.geojson").read_text(encoding="utf-8"))
    brgys = [f for f in fc["features"] if f["properties"].get("level") == "barangay"]
    names = [f["properties"]["name"] for f in brgys]
    rep = [g.representative_point() for g in geoms]
    lon = np.array([p.x for p in rep])
    lat = np.array([p.y for p in rep])
    pairs = STRtree([shape(f["geometry"]) for f in brgys]).query(points(lon, lat), predicate="within")
    brgy_of = np.full(len(geoms), -1)
    brgy_of[pairs[0]] = pairs[1]
    inside = np.flatnonzero(brgy_of >= 0)
    geoms = [geoms[i] for i in inside]
    keys_arr, lon, lat, brgy_of = keys_arr[inside], lon[inside], lat[inside], brgy_of[inside]

    vals = footprint_max(shp_bounds(np.array(geoms, dtype=object)), stack, win_west, win_north, lat0)
    series, pl = vals[: len(YEARS)], vals[len(YEARS)]
    ls = series[-1]
    rows, cols = dist.shape
    pr = np.clip(np.floor((win_north - lat) / PIXEL).astype(np.int64), 0, rows - 1)
    pc = np.clip(np.floor((lon - win_west) / PIXEL).astype(np.int64), 0, cols - 1)
    dist_m = dist[pr, pc].astype(np.float64)

    first_seen = lookup(read_sorted_table(OUT_DIR / "building_first_seen.bin", MAGIC_BFSN, "u1"), keys_arr, 0)
    post_2020 = first_seen >= POST_2020_CODE
    cls = classify(ls, dist_m, post_2020)
    since = lit_since(series)
    since[np.isnan(ls)] = 0
    rm = np.where(np.isfinite(dist_m), np.minimum(np.round(dist_m / 100), 255), 255).astype(np.uint8)

    pop_psa = read_sorted_table(OUT_DIR / "building_population.bin", MAGIC_BPOP, "<u2")
    pop_wp = read_sorted_table(OUT_DIR / "building_population_worldpop.bin", MAGIC_BPOP, "<u2")
    res_psa = lookup(pop_psa, keys_arr, 0) / 10
    res_wp = lookup(pop_wp, keys_arr, 0) / 10

    order = np.lexsort(keys_arr.T[::-1]) if len(keys_arr) else np.zeros(0, dtype=np.int64)
    with (OUT_DIR / "building_electrification.bin").open("wb") as fh:
        fh.write(struct.pack("<4I", MAGIC, 1, len(order), 2020))
        fh.write(keys_arr[order].tobytes())
        for arr in (cls, scale_u8(ls), scale_u8(pl), since, rm):
            fh.write(arr[order].tobytes())

    bname = [names[b] for b in brgy_of]
    feats = clusters(lon, lat, cls, dist_m, res_psa, res_wp, bname, lat0)
    (OUT_DIR / "unelectrified_clusters.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")), encoding="utf-8")

    def summary(sel: np.ndarray) -> dict[str, Any]:
        has = sel & ~np.isnan(ls)
        return {
            "buildings": [int(((cls == c) & sel).sum()) for c in range(len(CLASS_LABELS))],
            "peoplePsa": [int(round(res_psa[(cls == c) & sel].sum())) for c in range(len(CLASS_LABELS))],
            "peopleWorldpop": [int(round(res_wp[(cls == c) & sel].sum())) for c in range(len(CLASS_LABELS))],
            "litShareByYear": [round(float((np.nan_to_num(series[k][has]) >= LIT).mean()), 4) if has.any() else None
                               for k in range(len(YEARS))],
        }

    per = {name: summary(brgy_of == b) for b, name in enumerate(names)}
    meta = {
        "source": SOURCE,
        "citation": "HREA: High Resolution Electricity Access, hrea.isr.umich.edu (data on AWS s3://globalnightlight/HREAv1.1_COGs)",
        "method": (f"Each footprint takes the highest HREA 2020 lightscore among the 30 m settlement pixels touching it "
                   f"(after a {BUFFER_M:g} m buffer). Electrified >= {LIT}, unelectrified < {UNLIT}; remote = nearest lit "
                   f"pixel at least {REMOTE_M / 1000:g} km away. Buildings first seen 2021 or later (Open Buildings 2.5D "
                   "Temporal) are shown as built after 2020. People from building_population (both estimates)."),
        "note": CAVEAT,
        "classes": CLASS_LABELS,
        "thresholds": {"lit": LIT, "unlit": UNLIT, "remoteM": REMOTE_M, "bufferM": BUFFER_M, "clusterM": CLUSTER_M},
        "years": YEARS,
        "clusters": len(feats),
        **summary(np.ones(len(cls), dtype=bool)),
        "perBarangay": per,
    }
    (OUT_DIR / "building_electrification.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    b, pp = meta["buildings"], meta["peoplePsa"]
    print(f"{len(order):,} buildings: " + ", ".join(f"{CLASS_LABELS[c]} {b[c]:,} ({pp[c]:,} people)" for c in range(len(b)))
          + f"; {len(feats)} clusters")
    return 0


if __name__ == "__main__":
    sys.exit(main())
