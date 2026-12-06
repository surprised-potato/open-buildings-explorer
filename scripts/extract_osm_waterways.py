#!/usr/bin/env python3
"""Extract OSM waterways (rivers, streams, canals, dams, weirs) for Negros Occidental from Geofabrik PBF.

Waterway lines keep `tunnel` (culverts), `layer` and `width` when tagged: the road inventory uses them to tell
bridges from culverts where roads cross water.

Output:
  data/osm/negros-occidental/waterways.geojson

Run:
  uv run python -I scripts/extract_osm_waterways.py
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import osmium

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

KEEP_WAYS = {"river", "stream", "canal", "drain"}
KEEP_NODES = {"dam", "weir", "waterfall"}


class WaterwayHandler(osmium.SimpleHandler):
    def __init__(self, bbox: tuple[float, float, float, float]) -> None:
        super().__init__()
        self.west, self.south, self.east, self.north = bbox
        self.features: list[dict] = []

    def _in_bbox(self, lon: float, lat: float) -> bool:
        return self.west <= lon <= self.east and self.south <= lat <= self.north

    def node(self, n) -> None:
        ww = n.tags.get("waterway")
        if ww not in KEEP_NODES or not n.location.valid():
            return
        lon, lat = n.location.lon, n.location.lat
        if not self._in_bbox(lon, lat):
            return
        self.features.append({
            "type": "Feature",
            "properties": {
                "osm_id": f"n{n.id}",
                "waterway": ww,
                "name": n.tags.get("name"),
            },
            "geometry": {"type": "Point", "coordinates": [round(lon, 6), round(lat, 6)]},
        })

    def way(self, w) -> None:
        ww = w.tags.get("waterway")
        if ww not in KEEP_WAYS and ww not in KEEP_NODES:
            return
        coords: list[list[float]] = []
        any_in = False
        for nd in w.nodes:
            if not nd.location.valid():
                continue
            lon, lat = nd.location.lon, nd.location.lat
            if self._in_bbox(lon, lat):
                any_in = True
            coords.append([round(lon, 6), round(lat, 6)])
        if not any_in or len(coords) < 2:
            return
        props = {"osm_id": f"w{w.id}", "waterway": ww, "name": w.tags.get("name")}
        # culverts (tunnel=culvert, or below ground) and a mapped width tell road crossings apart (bridge inference)
        for key in ("tunnel", "layer", "width"):
            if w.tags.get(key):
                props[key] = w.tags.get(key)
        self.features.append({
            "type": "Feature",
            "properties": props,
            "geometry": {"type": "LineString", "coordinates": coords},
        })


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    out = REPO_ROOT / "data" / "osm" / args.region / "waterways.geojson"
    if out.exists() and not args.force:
        print(f"Using cached {out}")
        return 0

    pbfs = sorted((REPO_ROOT / "data" / "osm" / "geofabrik").glob("*.osm.pbf"))
    if not pbfs:
        raise SystemExit("No Geofabrik .osm.pbf found in data/osm/geofabrik/")
    pbf = pbfs[-1]
    reg = load_region(args.region)
    bbox = tuple(float(x) for x in reg["bbox"])
    print(f"Extracting waterways from {pbf.name} for {args.region}...", flush=True)

    handler = WaterwayHandler(bbox)
    handler.apply_file(str(pbf), locations=True)
    out.parent.mkdir(parents=True, exist_ok=True)
    fc = {"type": "FeatureCollection", "features": handler.features}
    out.write_text(json.dumps(fc), encoding="utf-8")
    rivers = sum(1 for f in handler.features if f["properties"]["waterway"] == "river")
    streams = sum(1 for f in handler.features if f["properties"]["waterway"] == "stream")
    dams = sum(1 for f in handler.features if f["properties"]["waterway"] in ("dam", "weir"))
    print(f"Saved {out}: {len(handler.features)} features ({rivers} rivers, {streams} streams, {dams} dams/weirs)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
