#!/usr/bin/env python3
"""Report on the NAMRIA barangay polygons against our boundaries and the PSA barangay lists.

Read-only. Per LGU: PSA barangay count, NAMRIA polygons found inside the city outline, names matched, how many barangays in our
boundaries file have only a few vertices, how many are multi-part, and the overlap (IoU) between each Overture/OSM polygon we use
and the NAMRIA polygon of the same name. Data: fetch_namria_fullres.py (see namria_boundaries.py).
Run: uv run python scripts/check_namria_boundaries.py
"""
from __future__ import annotations

import json
import statistics as st
import sys
from pathlib import Path

from shapely.geometry import shape
from shapely.validation import make_valid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from names import best_match, match_key  # noqa: E402
from namria_boundaries import load_namria, namria_for_city  # noqa: E402
from place import all_places  # noqa: E402

REPO = Path(__file__).resolve().parents[1]


def iou(a, b) -> float:
    u = a.union(b).area
    return a.intersection(b).area / u if u else 0.0


def vertices(g) -> int:
    return sum(len(r.coords) for p in getattr(g, "geoms", [g]) for r in [p.exterior, *p.interiors])


def main() -> int:
    entries = load_namria()
    rows, ious, verts = [], [], []
    for p in all_places():
        f = REPO / "public" / "data" / p.slug / "boundaries.geojson"
        if not f.exists():
            continue
        feats = json.loads(f.read_text(encoding="utf-8"))["features"]
        city = make_valid(shape(feats[0]["geometry"])).buffer(0)
        nm = namria_for_city(city, entries) if p.slug != "bacolod" else {}
        keys = set(nm)
        miss = sorted(n for n in p.barangays if best_match(match_key(n), keys) is None) if p.slug != "bacolod" else []
        few = multi = n_i = 0
        for ft in feats:
            pr = ft["properties"]
            if pr.get("level") != "barangay":
                continue
            g = shape(ft["geometry"])
            v = vertices(g)
            verts.append(v)
            few += v < 12
            multi += g.geom_type == "MultiPolygon"
            if str(pr.get("boundary_source", "")).split(" ")[0] in ("overture", "osm"):
                k = best_match(match_key(pr["name"]), keys)
                if k:
                    ious.append((iou(g, nm[k][1]), g.area * 111.32 * 110.57, p.slug, pr["name"]))
                    n_i += 1
        rows.append((p.slug, p.barangay_count, len(nm), len(p.barangays) - len(miss), few, multi, n_i, miss))
    print(f"{'lgu':22}{'PSA':>5}{'NAMRIA':>8}{'matched':>9}{'<12 vtx':>9}{'multi':>7}{'IoU n':>7}  unmatched")
    for r in rows:
        print(f"{r[0]:22}{r[1]:>5}{r[2]:>8}{r[3]:>9}{r[4]:>9}{r[5]:>7}{r[6]:>7}  {r[7]}")
    if verts:
        print(f"vertices per barangay outline: median {st.median(verts)}, under 12: {sum(v < 12 for v in verts)} of {len(verts)}")
    for lo, hi in ((0, 0.5), (0.5, 2), (2, 10), (10, 1e9)):
        v = [x[0] for x in ious if lo <= x[1] < hi]
        if v:
            print(f"Overture/OSM vs NAMRIA, area {lo}-{hi} km2: n={len(v)} IoU median {st.median(v):.2f} min {min(v):.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
