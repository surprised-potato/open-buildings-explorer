#!/usr/bin/env python3
"""Compare the NAMRIA barangay polygons (data/namria/barangays.geojson) with our boundaries and the PSA barangay lists.

Read-only report: per LGU the barangay count against PSA, how many names match, and the overlap (IoU) between each NAMRIA
polygon and the Overture/OSM polygon we already use. Source: github.com/bendlikeabamboo/barangay-boundaries-repository.
Run: uv run python scripts/check_namria_boundaries.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from shapely.geometry import shape

sys.path.insert(0, str(Path(__file__).resolve().parent))
from names import best_match, match_key  # noqa: E402
from namria_boundaries import load_namria  # noqa: E402
from place import all_places  # noqa: E402

REPO = Path(__file__).resolve().parents[1]


def iou(a, b) -> float:
    u = a.union(b).area
    return a.intersection(b).area / u if u else 0.0


def main() -> int:
    namria = load_namria()
    rows, ious = [], []
    for p in all_places():
        if p.slug == "bacolod":
            continue
        nm = namria.get(p.psgc[:9], {})
        keys = set(nm)
        matched = {n: best_match(match_key(n), keys) for n in p.barangays}
        miss = sorted(n for n, k in matched.items() if k is None)
        f = REPO / "public" / "data" / p.slug / "boundaries.geojson"
        n_i = 0
        if f.exists():
            for ft in json.loads(f.read_text(encoding="utf-8"))["features"]:
                pr = ft["properties"]
                if pr.get("level") != "barangay" or pr.get("boundary_source") not in ("overture",):
                    continue
                k = best_match(match_key(pr["name"]), keys)
                if k:
                    g = shape(ft["geometry"])
                    v = iou(g, nm[k][1])
                    ious.append((v, g.area * 111.32 * 110.57, p.slug, pr["name"]))
                    n_i += 1
        rows.append((p.slug, p.barangay_count, len(nm), len(p.barangays) - len(miss), n_i, miss))
    print(f"{'lgu':22}{'PSA':>5}{'NAMRIA':>8}{'matched':>9}{'IoU n':>7}  unmatched")
    for r in rows:
        print(f"{r[0]:22}{r[1]:>5}{r[2]:>8}{r[3]:>9}{r[4]:>7}  {r[5]}")
    if ious:
        import statistics as st

        for lo, hi in ((0, 0.5), (0.5, 2), (2, 10), (10, 1e9)):
            v = [x[0] for x in ious if lo <= x[1] < hi]
            if v:
                print(f"area {lo}-{hi} km2: n={len(v)} IoU median {st.median(v):.2f} min {min(v):.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
