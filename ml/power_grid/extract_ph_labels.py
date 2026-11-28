#!/usr/bin/env python3
"""Extract nationwide Philippine power towers, substation polygons, and targeted hard negatives
from data/osm/geofabrik/philippines-*.osm.pbf with strict geographic train/val/test splits.

Outputs under data/power/ml/:
  - substations_{train,val,test}.geojson   (Polygon / MultiPolygon fenced substation yards >= 15 m)
  - towers_{train,val,test}.geojson        (Point HV steel lattice towers, corridor-clustered for train)
  - hard_negatives_{train,val}.geojson     (Targeted telecom masts, water towers, solar/industrial yards > 250 m from power)
  - labels_summary.json
"""
from __future__ import annotations

import argparse
import collections
import json
import math
import sys
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.power_grid.geo_utils import assign_ph_split, planar_dist_m  # noqa: E402

GEOFABRIK_DIR = REPO_ROOT / "data" / "osm" / "geofabrik"
DEFAULT_OUT_DIR = REPO_ROOT / "data" / "power" / "ml"
TOWER_HARD_NEG_MAN_MADE = {
    "mast",
    "tower",
    "communications_tower",
    "water_tower",
    "windmill",
    "chimney",
    "storage_tank",
}
SAFE_EXCLUSION_M = 250.0
MIN_SUBSTATION_DIM_M = 15.0


def newest_pbf(folder: Path = GEOFABRIK_DIR) -> Path:
    files = sorted(folder.glob("philippines-*.osm.pbf"))
    if not files:
        raise FileNotFoundError(f"No philippines-*.osm.pbf found in {folder}")
    return files[-1]


def _poly_max_dim_m(geom: Any) -> float:
    minx, miny, maxx, maxy = geom.bounds
    mid_lat = 0.5 * (miny + maxy)
    w_m = (maxx - minx) * 111_320.0 * math.cos(math.radians(mid_lat))
    h_m = (maxy - miny) * 110_570.0
    return max(w_m, h_m)


def _subsample_corridor_clusters(
    towers: list[dict[str, Any]],
    max_count: int,
) -> list[dict[str, Any]]:
    """Deterministically prioritize multi-tower 0.02° corridor cells so neighboring towers share z18 tiles."""
    if max_count <= 0 or len(towers) <= max_count:
        return towers
    cells: dict[tuple[int, int], list[dict[str, Any]]] = collections.defaultdict(list)
    for feat in towers:
        lon, lat = feat["geometry"]["coordinates"]
        cells[(int(math.floor(lon / 0.02)), int(math.floor(lat / 0.02)))].append(feat)
    # Sort cells deterministically: richest multi-tower corridors first, interleaved across latitudes
    ranked_cells = sorted(
        cells.items(),
        key=lambda kv: (-min(len(kv[1]), 25), (kv[0][0] * 73856093 ^ kv[0][1] * 19349663) & 0xFFFF),
    )
    selected: list[dict[str, Any]] = []
    for _, bucket in ranked_cells:
        for feat in bucket:
            selected.append(feat)
            if len(selected) >= max_count:
                return selected
    return selected


def extract_ph_labels(
    pbf_path: Path,
    out_dir: Path = DEFAULT_OUT_DIR,
    max_train_towers: int = 12_000,
    max_train_tower_negs: int = 18_000,
    max_train_sub_negs: int = 2_400,
) -> dict[str, Any]:
    import osmium
    from shapely import make_valid
    from shapely.geometry import LineString, Polygon, mapping
    from shapely.ops import polygonize, unary_union

    t0 = time.time()
    print(f"Pass 1: scanning {pbf_path.name} for PH power infrastructure & hard negatives...")

    towers_raw: list[tuple[int, float, float, dict[str, str]]] = []
    sub_ways_raw: list[tuple[int, dict[str, str], list[int]]] = []
    sub_rels_raw: list[tuple[int, dict[str, str], list[int]]] = []
    neg_nodes_raw: list[tuple[int, float, float, str, str]] = []
    neg_ways_raw: list[tuple[int, str, str, list[int]]] = []

    needed_nids: set[int] = set()
    needed_rel_wids: set[int] = set()

    fp = osmium.FileProcessor(str(pbf_path)).with_filter(
        osmium.filter.TagFilter(
            ("power", "tower"),
            ("power", "substation"),
            ("power", "plant"),
            ("man_made", "mast"),
            ("man_made", "tower"),
            ("man_made", "communications_tower"),
            ("man_made", "water_tower"),
            ("man_made", "windmill"),
            ("man_made", "chimney"),
            ("man_made", "storage_tank"),
            ("building", "industrial"),
            ("building", "warehouse"),
            ("building", "commercial"),
            ("building", "retail"),
            ("landuse", "industrial"),
            ("landuse", "quarry"),
        )
    )
    for obj in fp:
        tags = dict(obj.tags)
        pwr = tags.get("power")
        mm = tags.get("man_made")
        bldg = tags.get("building")
        lu = tags.get("landuse")

        if obj.is_node():
            if not obj.location.valid():
                continue
            lon, lat = round(obj.location.lon, 7), round(obj.location.lat, 7)
            if pwr == "tower":
                towers_raw.append((obj.id, lon, lat, tags))
            elif pwr is None and mm in TOWER_HARD_NEG_MAN_MADE:
                neg_nodes_raw.append((obj.id, lon, lat, "tower", f"man_made={mm}"))
        elif obj.is_way():
            nids = [nd.ref for nd in obj.nodes]
            if len(nids) < 2:
                continue
            if pwr == "substation":
                sub_ways_raw.append((obj.id, tags, nids))
                needed_nids.update(nids)
            elif pwr == "plant" and len(nids) >= 4:
                # Solar/biomass/coal plants are classic substation look-alikes
                if obj.id % 2 == 0:
                    neg_ways_raw.append((obj.id, "substation", f"plant={tags.get('plant:source', 'unknown')}", nids[:1]))
                    needed_nids.add(nids[0])
            elif pwr is None:
                if mm in TOWER_HARD_NEG_MAN_MADE:
                    neg_ways_raw.append((obj.id, "tower", f"man_made={mm}", nids[:1]))
                    needed_nids.add(nids[0])
                elif bldg in ("industrial", "warehouse"):
                    if obj.id % 4 == 0:
                        neg_ways_raw.append((obj.id, "substation", f"building={bldg}", nids[:1]))
                        needed_nids.add(nids[0])
                    elif obj.id % 5 == 0:
                        neg_ways_raw.append((obj.id, "tower", f"building={bldg}", nids[:1]))
                        needed_nids.add(nids[0])
                elif bldg in ("commercial", "retail") and obj.id % 16 == 0:
                    neg_ways_raw.append((obj.id, "tower", f"building={bldg}", nids[:1]))
                    needed_nids.add(nids[0])
                elif lu in ("industrial", "quarry") and obj.id % 2 == 0:
                    neg_ways_raw.append((obj.id, "substation", f"landuse={lu}", nids[:1]))
                    needed_nids.add(nids[0])
        elif obj.is_relation():
            if pwr == "substation" and tags.get("type") == "multipolygon":
                wids = [m.ref for m in obj.members if m.type == "w" and m.role in ("", "outer")]
                if wids:
                    sub_rels_raw.append((obj.id, tags, wids))
                    needed_rel_wids.update(wids)

    rel_way_nodes: dict[int, list[int]] = {}
    if needed_rel_wids:
        for obj in osmium.FileProcessor(str(pbf_path), osmium.osm.WAY).with_filter(
            osmium.filter.IdFilter(needed_rel_wids)
        ):
            nids = [nd.ref for nd in obj.nodes]
            if len(nids) >= 2:
                rel_way_nodes[obj.id] = nids
                needed_nids.update(nids)

    print(f"Pass 2: resolving {len(needed_nids):,} referenced node coordinates...")
    coords: dict[int, tuple[float, float]] = {}
    if needed_nids:
        for obj in osmium.FileProcessor(str(pbf_path), osmium.osm.NODE).with_filter(
            osmium.filter.IdFilter(needed_nids)
        ):
            if obj.location.valid():
                coords[obj.id] = (round(obj.location.lon, 7), round(obj.location.lat, 7))

    # Build exclusion grid (~0.003 deg ~ 330m cells) around ALL real towers & substations
    excl_cell = 0.003
    excl_grid: dict[tuple[int, int], list[tuple[float, float]]] = collections.defaultdict(list)

    def _mark_power_pt(lon: float, lat: float) -> None:
        excl_grid[(int(math.floor(lon / excl_cell)), int(math.floor(lat / excl_cell)))].append((lon, lat))

    def _near_power(lon: float, lat: float) -> bool:
        cx, cy = int(math.floor(lon / excl_cell)), int(math.floor(lat / excl_cell))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for plon, plat in excl_grid.get((cx + dx, cy + dy), ()):
                    if planar_dist_m(lon, lat, plon, plat) <= SAFE_EXCLUSION_M:
                        return True
        return False

    towers_by_split: dict[str, list[dict[str, Any]]] = {"train": [], "val": [], "test": []}
    for nid, lon, lat, tags in towers_raw:
        _mark_power_pt(lon, lat)
        split = assign_ph_split(lon, lat)
        towers_by_split[split].append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": {
                    "id": f"osm/node/{nid}",
                    "split": split,
                    "operator": tags.get("operator") or "",
                    "design": tags.get("design") or "",
                },
            }
        )

    substations_by_split: dict[str, list[dict[str, Any]]] = {"train": [], "val": [], "test": []}

    def _add_substation(fid: str, poly: Any, tags: dict[str, str]) -> None:
        if poly is None or poly.is_empty:
            return
        if not poly.is_valid:
            poly = make_valid(poly)
        if poly.is_empty or poly.geom_type not in ("Polygon", "MultiPolygon"):
            return
        max_dim = _poly_max_dim_m(poly)
        if max_dim < MIN_SUBSTATION_DIM_M:
            return
        c = poly.representative_point()
        lon, lat = round(float(c.x), 7), round(float(c.y), 7)
        _mark_power_pt(lon, lat)
        split = assign_ph_split(lon, lat)
        substations_by_split[split].append(
            {
                "type": "Feature",
                "geometry": mapping(poly),
                "properties": {
                    "id": fid,
                    "split": split,
                    "name": tags.get("name") or "",
                    "voltage": tags.get("voltage") or "",
                    "operator": tags.get("operator") or "",
                    "max_dim_m": round(max_dim, 1),
                    "center": [lon, lat],
                },
            }
        )

    for wid, tags, nids in sub_ways_raw:
        pts = [coords[nid] for nid in nids if nid in coords]
        if len(pts) >= 4 and pts[0] == pts[-1]:
            _add_substation(f"osm/way/{wid}", Polygon(pts), tags)

    for rel_id, tags, wids in sub_rels_raw:
        lines = []
        for wid in wids:
            pts = [coords[nid] for nid in rel_way_nodes.get(wid, ()) if nid in coords]
            if len(pts) >= 2:
                lines.append(LineString(pts))
        if lines:
            rings = list(polygonize(lines))
            if rings:
                _add_substation(f"osm/rel/{rel_id}", unary_union(rings), tags)

    # Filter & bucket hard negatives strictly > 250 m from any real tower/substation
    negs_by_split: dict[str, dict[str, list[dict[str, Any]]]] = {
        "train": {"tower": [], "substation": []},
        "val": {"tower": [], "substation": []},
    }
    for nid, lon, lat, neg_target, reason in neg_nodes_raw:
        split = assign_ph_split(lon, lat)
        if split == "test" or _near_power(lon, lat):
            continue
        negs_by_split[split][neg_target].append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": {"id": f"neg/node/{nid}", "neg_target": neg_target, "reason": reason, "split": split},
            }
        )

    for wid, neg_target, reason, first_nids in neg_ways_raw:
        nid0 = first_nids[0]
        if nid0 not in coords:
            continue
        lon, lat = coords[nid0]
        split = assign_ph_split(lon, lat)
        if split == "test" or _near_power(lon, lat):
            continue
        negs_by_split[split][neg_target].append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
                "properties": {"id": f"neg/way/{wid}", "neg_target": neg_target, "reason": reason, "split": split},
            }
        )

    # Fold in human-rejected active-learning feedback if present
    feedback_path = out_dir / "hard_negatives_feedback.json"
    feedback_added = 0
    if feedback_path.exists():
        fb_items = json.loads(feedback_path.read_text(encoding="utf-8"))
        for idx, item in enumerate(fb_items if isinstance(fb_items, list) else []):
            lon, lat = float(item["center_lon"]), float(item["center_lat"])
            target = "substation" if item.get("kind") == "substation" else "tower"
            negs_by_split["train"][target].insert(
                0,
                {
                    "type": "Feature",
                    "geometry": {"type": "Point", "coordinates": [lon, lat]},
                    "properties": {
                        "id": f"feedback/{idx}",
                        "neg_target": target,
                        "reason": "human_rejected_fp",
                        "split": "train",
                    },
                },
            )
            feedback_added += 1

    # Subsample train towers (corridor-clustered) & cap hard negatives deterministically
    raw_train_towers = len(towers_by_split["train"])
    towers_by_split["train"] = _subsample_corridor_clusters(towers_by_split["train"], max_train_towers)

    def _cap_det(items: list[dict[str, Any]], cap: int) -> list[dict[str, Any]]:
        if len(items) <= cap:
            return items
        step = max(1, len(items) // cap)
        return items[::step][:cap]

    negs_by_split["train"]["tower"] = _cap_det(negs_by_split["train"]["tower"], max_train_tower_negs)
    negs_by_split["train"]["substation"] = _cap_det(negs_by_split["train"]["substation"], max_train_sub_negs)
    negs_by_split["val"]["tower"] = _cap_det(negs_by_split["val"]["tower"], max(1500, max_train_tower_negs // 6))
    negs_by_split["val"]["substation"] = _cap_det(negs_by_split["val"]["substation"], max(400, max_train_sub_negs // 5))

    out_dir.mkdir(parents=True, exist_ok=True)
    for split in ("train", "val", "test"):
        (out_dir / f"towers_{split}.geojson").write_text(
            json.dumps({"type": "FeatureCollection", "features": towers_by_split[split]}, separators=(",", ":")),
            encoding="utf-8",
        )
        (out_dir / f"substations_{split}.geojson").write_text(
            json.dumps({"type": "FeatureCollection", "features": substations_by_split[split]}, separators=(",", ":")),
            encoding="utf-8",
        )
    for split in ("train", "val"):
        combined_negs = negs_by_split[split]["tower"] + negs_by_split[split]["substation"]
        (out_dir / f"hard_negatives_{split}.geojson").write_text(
            json.dumps({"type": "FeatureCollection", "features": combined_negs}, separators=(",", ":")),
            encoding="utf-8",
        )

    summary = {
        "pbf": pbf_path.name,
        "seconds": round(time.time() - t0, 1),
        "raw_ph_towers": len(towers_raw),
        "raw_train_towers_before_cap": raw_train_towers,
        "feedback_hard_negatives": feedback_added,
        "towers": {k: len(v) for k, v in towers_by_split.items()},
        "substations": {k: len(v) for k, v in substations_by_split.items()},
        "hard_negatives": {
            s: {t: len(negs_by_split[s][t]) for t in ("tower", "substation")} for s in ("train", "val")
        },
    }
    (out_dir / "labels_summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(f"Extracted PH labels in {summary['seconds']}s -> {out_dir}: {json.dumps(summary)}")
    return summary


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pbf", type=Path, default=None)
    ap.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--max-train-towers", type=int, default=12_000)
    args = ap.parse_args()
    extract_ph_labels(pbf_path=args.pbf or newest_pbf(), out_dir=args.out_dir, max_train_towers=args.max_train_towers)
    return 0


if __name__ == "__main__":
    sys.exit(main())
