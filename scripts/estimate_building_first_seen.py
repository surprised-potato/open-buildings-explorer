"""When each building first appears in Google Open Buildings 2.5D Temporal, and new building sites with no footprint.

Inputs : data/obt/<year>/presence.vrt (2016-2023) and data/obt/2023/height.vrt, from
         scripts/fetch_open_buildings_temporal.py (4 m pixels, uint8 confidence x250, UTM 51N);
         <place>_buildings.pmtiles; boundaries.geojson
Method : the 2.5D model gives, per 4 m pixel and year, a building-presence confidence. Each footprint
         takes its strongest pixel per year; series_codes turns that series into a first year with two
         thresholds (see there: the model's confidence drifts upward over the years).
         New sites: pixels new after 2016 by the same rule, more than one pixel away from any footprint,
         grouped (8-connected) into patches of at least MIN_SITE_PX pixels that are new as a whole.
Outputs: building_first_seen.bin  sorted 16-byte building ids, u8 first-year code, u8 2023 height (0.5 m)
           code 0 = no building signal in 2023 (e.g. built after mid-2023, or too small for 10 m imagery),
           1 = built by 2016, 2..8 = first seen 2017..2023; height 255 = none
         building_first_seen.json  counts per year (LGU and barangay), thresholds, sources
         new_building_sites.geojson  patches with first_year, area_m2, height_m, confidence
Run: uv run python -I scripts/estimate_building_first_seen.py [--place slug]
"""
from __future__ import annotations

import argparse
import json
import struct
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from building_tables import MAGIC_BFSN as MAGIC  # noqa: E402
from fetch_open_buildings_temporal import utm51  # noqa: E402
from place import REPO_ROOT, add_place_argument, current_place  # noqa: E402

PLACE = current_place()
OUT_DIR = PLACE.out_dir
OBT = REPO_ROOT / "data" / "obt"
YEARS = list(range(2016, 2024))
PIX = 4.0
PRESENT = 0.5 * 250  # clearly built: confidence >= 0.5 (stored x250)
WEAK = 0.25 * 250  # at least weakly there; below it counts as absent
MIN_SITE_PX = 4  # 64 m2
NODATA = 255


def window(bbox: list[float]) -> tuple[float, float, float, float]:
    """UTM window (xmin, ymin, xmax, ymax) covering the lon/lat bbox, snapped to the 4 m pixel grid."""
    pts = [utm51(x, y) for x in (bbox[0], bbox[2]) for y in (bbox[1], bbox[3])]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    snap = lambda v, up: (np.ceil if up else np.floor)(v / PIX) * PIX
    return float(snap(min(xs), False)), float(snap(min(ys), False)), float(snap(max(xs), True)), float(snap(max(ys), True))


def read_window(vrt: Path, win: tuple[float, float, float, float]) -> np.ndarray:
    """uint8 array (rows top to bottom) for the window; nodata where the mosaic has no tile."""
    xmin, ymin, xmax, ymax = win
    w, h = int(round((xmax - xmin) / PIX)), int(round((ymax - ymin) / PIX))
    with tempfile.TemporaryDirectory(prefix="obt_") as tmp:
        out = Path(tmp) / "w.bin"
        subprocess.run(["gdal_translate", "-q", "-of", "ENVI", "-ot", "Byte", "-a_nodata", str(NODATA),
                        "-projwin", str(xmin), str(ymax), str(xmax), str(ymin), "-outsize", str(w), str(h),
                        str(vrt), str(out)], check=True)
        return np.fromfile(out, dtype=np.uint8).reshape(h, w)


def series_codes(s: np.ndarray) -> np.ndarray:
    """(years, N) confidence series -> code per series: 0 not built in 2023, 1 by 2016, 2..8 first seen 2017..2023.

    The model grows more confident in later years even where nothing changed (Bacolod's old downtown: mean
    0.61 in 2016-2020, 0.76 in 2023), so a single threshold invents new buildings in 2021-2023. Hysteresis
    instead: built in 2023 means >= PRESENT; new from year Y means at least weakly there (>= WEAK) every
    year from Y on, and clearly absent before (mean < WEAK, at most one year >= PRESENT). Anything else, such as one
    weak year in an old building, is 'by 2016'.
    """
    s = np.where(s == NODATA, 0, s).astype(np.float32)
    n = s.shape[0]
    code = np.ones(s.shape[1], dtype=np.uint8)
    weak = s >= WEAK
    # earliest y0 such that weak[y0:] are all true
    tail_ok = np.flip(np.cumprod(np.flip(weak, 0), axis=0), 0).astype(bool)
    y0 = np.where(tail_ok.any(0), tail_ok.argmax(0), n)
    for y in range(1, n):
        sel = y0 == y
        if sel.any():
            before = s[:y, sel]
            # one strong year before (noise) is tolerated; two mean something stood there already
            new = (before.mean(0) < WEAK) & ((before >= PRESENT).sum(0) < 2)
            code[np.flatnonzero(sel)[new]] = y + 1
    code[s[-1] < PRESENT] = 0
    return code


GRID_CHUNK_PX = 4_000_000  # pixels per series_codes call: ~0.3 GB of temporaries instead of ~20 GB per LGU


def first_year_grid(stack: np.ndarray) -> np.ndarray:
    """Per-pixel codes for a (years, rows, cols) stack (same rule as series_codes), a band of rows at a time.

    series_codes makes float32 and int64 temporaries the size of the whole stack; on an LGU-sized window
    (12k x 12k pixels x 8 years) that peaked at ~27 GB, enough to run the machine out of memory when the
    pipeline ran several places at once."""
    n, rows, cols = stack.shape
    out = np.empty((rows, cols), dtype=np.uint8)
    step = max(1, GRID_CHUNK_PX // max(cols, 1))
    for r in range(0, rows, step):
        band = stack[:, r:r + step]
        out[r:r + step] = series_codes(band.reshape(n, -1)).reshape(band.shape[1:])
    return out


def utm_arrays(lon: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    xy = np.array([utm51(float(a), float(b)) for a, b in zip(lon, lat)])
    return xy[:, 0], xy[:, 1]


def footprint_codes(geoms: list[Any], stack: np.ndarray, height: np.ndarray | None,
                    win: tuple[float, float, float, float]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Per building: first-year code (series_codes on the footprint's strongest pixel per year), 2023 height
    (0.5 m units, 255 none), and the mask of pixels under footprints."""
    from shapely import contains_xy, transform

    xmin, _, _, ymax = win
    rows, cols = stack.shape[1:]
    series = np.zeros((stack.shape[0], len(geoms)), dtype=np.uint8)
    has_px = np.zeros(len(geoms), dtype=bool)
    out_h = np.full(len(geoms), 255, dtype=np.uint8)
    covered = np.zeros((rows, cols), dtype=bool)
    clean = np.where(stack == NODATA, 0, stack)
    for k, g in enumerate(geoms):
        gu = transform(g, lambda xy: np.array([utm51(x, y) for x, y in xy]))
        gb = gu.buffer(PIX / 2)  # small houses cover no pixel centre on their own
        bx0, by0, bx1, by1 = gb.bounds
        c0, c1 = max(0, int((bx0 - xmin) // PIX)), min(cols, int((bx1 - xmin) // PIX) + 1)
        r0, r1 = max(0, int((ymax - by1) // PIX)), min(rows, int((ymax - by0) // PIX) + 1)
        if c0 >= c1 or r0 >= r1:
            continue
        cc, rr = np.meshgrid(np.arange(c0, c1), np.arange(r0, r1))
        inside = contains_xy(gb, xmin + (cc + 0.5) * PIX, ymax - (rr + 0.5) * PIX)
        if not inside.any():
            continue
        r_in, c_in = rr[inside], cc[inside]
        covered[r_in, c_in] = True
        px = clean[:, r_in, c_in]
        series[:, k] = px.max(axis=1)
        has_px[k] = True
        if height is not None:
            hv = height[r_in, c_in]
            hv = hv[(hv != NODATA) & (px[-1] >= PRESENT)]
            if hv.size:
                out_h[k] = int(np.median(hv))
    out_code = series_codes(series)
    out_code[~has_px] = 0
    return out_code, out_h, covered


def new_sites(stack: np.ndarray, height: np.ndarray | None, covered: np.ndarray,
              win: tuple[float, float, float, float], outline) -> list[dict[str, Any]]:
    """Patches of new building pixels (first seen 2017-2023) more than one pixel from any footprint."""
    from scipy import ndimage
    from shapely.geometry import box, mapping
    from shapely.ops import unary_union

    code = first_year_grid(stack)
    near = ndimage.binary_dilation(covered, structure=np.ones((3, 3), dtype=bool))
    cand = (code >= 2) & ~near
    lab, n = ndimage.label(cand, structure=np.ones((3, 3), dtype=int))
    if not n:
        return []
    sizes = ndimage.sum(cand, lab, index=np.arange(1, n + 1))
    xmin, _, _, ymax = win
    inv = _utm_to_lonlat_fn()
    clean = np.where(stack == NODATA, 0, stack)
    objs = ndimage.find_objects(lab)
    feats = []
    for lbl in np.flatnonzero(sizes >= MIN_SITE_PX) + 1:
        sl = objs[lbl - 1]
        rr, cc = np.nonzero(lab[sl] == lbl)
        rr, cc = rr + sl[0].start, cc + sl[1].start
        site_code = int(series_codes(clean[:, rr, cc].mean(axis=1).reshape(-1, 1))[0])
        if site_code < 2:
            continue  # as a whole the patch was already there (or is gone)
        poly = unary_union([box(xmin + c * PIX, ymax - (r + 1) * PIX, xmin + (c + 1) * PIX, ymax - r * PIX)
                            for r, c in zip(rr, cc)]).simplify(1.0)
        ll = inv(poly)
        if outline is not None and not outline.contains(ll.representative_point()):
            continue
        hv = height[rr, cc][height[rr, cc] != NODATA] if height is not None else np.array([])
        feats.append({
            "type": "Feature",
            "geometry": mapping(ll),
            "properties": {
                "first_year": site_code + 2015,
                "area_m2": int(len(rr) * PIX * PIX),
                "height_m": round(float(np.median(hv)) / 2, 1) if hv.size else None,
                "confidence": round(float(clean[-1, rr, cc].mean()) / 250, 2),
            },
        })
    return feats


def _utm_to_lonlat_fn():
    """Inverse of utm51 by Newton steps on the forward series (accurate to centimetres here)."""
    from shapely import transform

    def inv_pt(x: float, y: float) -> tuple[float, float]:
        lon, lat = 123.0 + (x - 500000) / 111320 / np.cos(np.radians(y / 110574)), y / 110574
        for _ in range(4):
            fx, fy = utm51(lon, lat)
            dx, dy = utm51(lon + 1e-5, lat), utm51(lon, lat + 1e-5)
            j = np.array([[(dx[0] - fx) / 1e-5, (dy[0] - fx) / 1e-5], [(dx[1] - fy) / 1e-5, (dy[1] - fy) / 1e-5]])
            step = np.linalg.solve(j, np.array([x - fx, y - fy]))
            lon, lat = lon + step[0], lat + step[1]
        return lon, lat

    return lambda geom: transform(geom, lambda xy: np.array([inv_pt(x, y) for x, y in xy]))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    ap.parse_args()
    from shapely.geometry import shape
    from shapely.strtree import STRtree

    from enrich_osm_buildings import load_stitched_buildings

    vrts = [OBT / str(y) / "presence.vrt" for y in YEARS]
    missing = [str(v) for v in vrts if not v.exists()]
    if missing:
        raise SystemExit(f"Missing 2.5D Temporal mosaics {missing}; run scripts/fetch_open_buildings_temporal.py")
    win = window(list(PLACE.bbox))
    stack = np.stack([read_window(v, win) for v in vrts])
    hvrt = OBT / "2023" / "height.vrt"
    height = read_window(hvrt, win) if hvrt.exists() else None

    with tempfile.TemporaryDirectory(prefix=f"{PLACE.slug}_bfs_") as tmp:
        ids, geoms, _, _ = load_stitched_buildings(PLACE.pmtiles("buildings"), Path(tmp))
    fc = json.loads((OUT_DIR / "boundaries.geojson").read_text(encoding="utf-8"))
    brgys = [f for f in fc["features"] if f["properties"].get("level") == "barangay"]
    city = [f for f in fc["features"] if f["properties"].get("level") == "city"]
    outline = shape(city[0]["geometry"]).buffer(0) if city else None
    tree = STRtree([shape(f["geometry"]) for f in brgys])
    names = [f["properties"]["name"] for f in brgys]

    keep = []
    for i, (bid, g) in enumerate(zip(ids, geoms)):
        try:
            uuid.UUID(str(bid))
        except ValueError:
            continue
        keep.append(i)
    ids = [ids[i] for i in keep]
    geoms = [geoms[i] for i in keep]
    bcode, bh, covered = footprint_codes(geoms, stack, height, win)

    from shapely import points

    pts = points([g.representative_point().x for g in geoms], [g.representative_point().y for g in geoms])
    pairs = tree.query(pts, predicate="within")
    brgy_of = np.full(len(ids), -1)
    brgy_of[pairs[0]] = pairs[1]
    inside = brgy_of >= 0

    order = sorted(np.flatnonzero(inside), key=lambda i: uuid.UUID(str(ids[i])).bytes)
    with (OUT_DIR / "building_first_seen.bin").open("wb") as fh:
        fh.write(struct.pack("<4I", MAGIC, 1, len(order), 2015))
        fh.write(b"".join(uuid.UUID(str(ids[i])).bytes for i in order))
        fh.write(bcode[order].tobytes())
        fh.write(bh[order].tobytes())

    sites = new_sites(stack, height, covered, win, outline)
    (OUT_DIR / "new_building_sites.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": sites}, separators=(",", ":")), encoding="utf-8")

    def counts(sel: np.ndarray) -> list[int]:
        return [int(((bcode == c) & sel).sum()) for c in range(9)]

    per_brgy = {}
    for b, name in enumerate(names):
        sel = brgy_of == b
        per_brgy[name] = {"byCode": counts(sel), "newSites": 0}
    site_tree_pts = points([shape(s["geometry"]).representative_point().x for s in sites],
                           [shape(s["geometry"]).representative_point().y for s in sites]) if sites else None
    if sites:
        sp = tree.query(site_tree_pts, predicate="within")
        for b in sp[1]:
            per_brgy[names[b]]["newSites"] += 1
    by_year_sites = {y: sum(1 for s in sites if s["properties"]["first_year"] == y) for y in YEARS[1:]}
    meta = {
        "source": "Google Open Buildings 2.5D Temporal v1 (Sentinel-2, annual 2016-2023), CC BY 4.0 / ODbL",
        "citation": "W. Sirko et al., High-Resolution Building and Road Detection from Sentinel-2, arXiv:2310.11622 (2023)",
        "method": ("Each footprint takes its most confident 4 m pixel per year. It is built in 2023 when that "
                   f"confidence is at least {PRESENT / 250:.2f}; it is new from year Y when it is at least "
                   f"{WEAK / 250:.2f} every year from Y on and was clearly absent before (mean below {WEAK / 250:.2f}, "
                   f"at most one year at {PRESENT / 250:.2f}). Two thresholds because the model grows more confident in later years."),
        "note": ("Estimate from 10 m satellite imagery. 'By 2016' means the building was already there when the "
                 "record starts. Small or low houses may never show up; mid-year images mean a building first seen "
                 "in year Y was built between mid Y-1 and mid Y."),
        "codes": ["No building signal in 2023", "By 2016"] + [str(y) for y in YEARS[1:]],
        "presentThreshold": PRESENT / 250,
        "buildings": int(len(order)),
        "byCode": counts(inside),
        "newSites": len(sites),
        "newSitesByYear": by_year_sites,
        "newSiteAreaM2": int(sum(s["properties"]["area_m2"] for s in sites)),
        "perBarangay": per_brgy,
    }
    (OUT_DIR / "building_first_seen.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    bc = meta["byCode"]
    print(f"{len(order):,} buildings: no signal {bc[0]:,}, by 2016 {bc[1]:,}, new 2017-2023 {sum(bc[2:]):,} "
          f"({', '.join(f'{y}:{n}' for y, n in zip(YEARS[1:], bc[2:]))}); {len(sites)} new sites without a footprint "
          f"({meta['newSiteAreaM2'] / 1e4:.1f} ha)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
