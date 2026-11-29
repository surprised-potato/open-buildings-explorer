#!/usr/bin/env python3
"""Cut highway=track and highway=service ways out of the Geofabrik file, for the road inventory only.

These roads are not part of the traffic simulation (roads.json, from extract_osm_region.py, keeps the
simulation's drivable classes). They live in their own file so adding them changes nothing upstream:
the province extract, its meta.json and every stage fingerprinted on it stay as they are.

  Input : data/osm/geofabrik/philippines-*.osm.pbf (newest; Geofabrik, ODbL; untrusted input)
  Output: data/osm/<region>/minor_roads.json  {"pbf", "osm_timestamp", "elements": [ways with nodes + geometry]}

Two passes (ways by tag, then their nodes by id), about a minute.
Run: uv run python -I scripts/extract_osm_minor_roads.py   (build_all_road_inventories.py runs it when needed)
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

GEOFABRIK_DIR = REPO_ROOT / "data" / "osm" / "geofabrik"
MINOR_CLASSES = ("track", "service")
OUT_NAME = "minor_roads.json"


def newest_pbf(folder: Path = GEOFABRIK_DIR) -> Path:
    files = sorted(folder.glob("philippines-*.osm.pbf"))
    if not files:
        raise SystemExit(f"No philippines-*.osm.pbf in {folder}.")
    return files[-1]


def extract(pbf: Path, bbox: tuple[float, float, float, float]) -> dict[str, Any]:
    import osmium

    w, s, e, n = bbox
    t0 = time.time()
    raw: list[tuple[int, dict[str, str], list[int]]] = []
    needed: set[int] = set()
    flt = osmium.filter.TagFilter(*[("highway", c) for c in MINOR_CLASSES])
    for obj in osmium.FileProcessor(str(pbf), osmium.osm.WAY).with_filter(flt):
        nids = [nd.ref for nd in obj.nodes]
        if len(nids) >= 2:
            raw.append((obj.id, dict(obj.tags), nids))
            needed.update(nids)
    coords: dict[int, tuple[float, float]] = {}
    for obj in osmium.FileProcessor(str(pbf), osmium.osm.NODE).with_filter(osmium.filter.IdFilter(needed)):
        coords[obj.id] = (round(obj.location.lat, 7), round(obj.location.lon, 7))
    elements = []
    for wid, tags, nids in raw:
        if any(nid not in coords for nid in nids):
            continue  # crosses the edge of the extract
        geom = [{"lat": coords[nid][0], "lon": coords[nid][1]} for nid in nids]
        if not any(s <= p["lat"] <= n and w <= p["lon"] <= e for p in geom):
            continue
        elements.append({"type": "way", "id": wid, "nodes": nids, "geometry": geom, "tags": tags})
    header = osmium.io.Reader(str(pbf), osmium.osm.osm_entity_bits.NOTHING).header()
    return {"pbf": pbf.name, "osm_timestamp": header.get("osmosis_replication_timestamp", ""),
            "classes": list(MINOR_CLASSES), "seconds": round(time.time() - t0, 1), "elements": elements}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--pbf", type=Path, default=None)
    args = ap.parse_args()
    bbox = tuple(load_region(args.region)["bbox"])
    pbf = args.pbf or newest_pbf()
    print(f"Reading {pbf.name} for {args.region} {bbox} (track, service) ...")
    res = extract(pbf, bbox)
    out = REPO_ROOT / "data" / "osm" / args.region / OUT_NAME
    out.write_text(json.dumps(res, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    by = {c: sum(1 for el in res["elements"] if el["tags"].get("highway") == c) for c in MINOR_CLASSES}
    print(f"{out.relative_to(REPO_ROOT)}: {by} in {res['seconds']}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
