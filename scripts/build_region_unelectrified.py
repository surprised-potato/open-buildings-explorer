"""Merge every place's unelectrified_clusters.geojson into one region-wide file for the map.

Inputs : public/data/<place>/unelectrified_clusters.geojson and building_electrification.json (from
         scripts/estimate_building_electrification.py), for each place in the region registry
Outputs: public/data/_region/unelectrified_clusters.geojson  all clusters, each tagged with its place
         public/data/_region/unelectrified_meta.json         per-LGU totals by class, source and caveat
Run: uv run python -I scripts/build_region_unelectrified.py [--region negros-occidental]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

PUBLIC = REPO_ROOT / "public" / "data"


def merge(region: dict[str, Any], public: Path = PUBLIC) -> tuple[dict[str, Any], dict[str, Any]]:
    feats: list[dict[str, Any]] = []
    lgus: dict[str, Any] = {}
    first_meta: dict[str, Any] | None = None
    for p in region["places"]:
        slug = p["slug"]
        cpath = public / slug / "unelectrified_clusters.geojson"
        mpath = public / slug / "building_electrification.json"
        if not (cpath.exists() and mpath.exists()):
            continue
        feats += json.loads(cpath.read_text(encoding="utf-8"))["features"]
        m = json.loads(mpath.read_text(encoding="utf-8"))
        first_meta = first_meta or m
        lgus[slug] = {"name": p.get("display_name", slug), "buildings": m["buildings"], "peoplePsa": m["peoplePsa"],
                      "peopleWorldpop": m["peopleWorldpop"], "clusters": m["clusters"]}
    meta = {
        "source": first_meta["source"] if first_meta else None,
        "note": first_meta["note"] if first_meta else None,
        "classes": first_meta["classes"] if first_meta else [],
        "thresholds": first_meta["thresholds"] if first_meta else {},
        "lgus": lgus,
        "clusters": len(feats),
    }
    return {"type": "FeatureCollection", "features": feats}, meta


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--region", default="negros-occidental")
    args = ap.parse_args()
    fc, meta = merge(load_region(args.region))
    out = PUBLIC / "_region"
    out.mkdir(parents=True, exist_ok=True)
    (out / "unelectrified_clusters.geojson").write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")
    (out / "unelectrified_meta.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"{len(meta['lgus'])} LGUs, {meta['clusters']:,} clusters")
    return 0


if __name__ == "__main__":
    sys.exit(main())
