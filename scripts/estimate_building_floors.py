#!/usr/bin/env python3
"""Estimated floors per building from common-sense rules (floor_rules.py) -> building_floors.bin / .json.

Building heights are class defaults, so floors from height were wrong for markets, warehouses, churches, stalls and other
one-storey buildings that are tall. This table is what the structure valuation, the barangay floor-area totals, the
simulation's building weights and the inspector use for "floors". Heights are untouched (they drive the 3D view).

building_floors.bin   16-byte header <4I (magic 'BFLR', version 1, n, 0), n sorted 16-byte GERS ids, n u8 floors, n u8 rule ids
building_floors.json  rule names, counts, and the effect: floors and floor area before (height / 3.2) and after, per class group,
                      plus a check against the buildings that have a mapped floor count (rules run without that count)
Run: uv run scripts/estimate_building_floors.py --place bacolod [--report]
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from building_tables import MAGIC_BFLR, gers_bytes, pack_header, sorted_order  # noqa: E402
from floor_rules import RULES, estimate_floors  # noqa: E402
from place import add_place_argument  # noqa: E402

GROUPS = {
    "industrial": {"industrial", "warehouse", "factory", "manufacture", "storage_tank", "roof", "garage", "hangar", "shed"},
    "religious": {"religious", "church", "chapel", "cathedral", "mosque", "temple"},
    "shops": {"commercial", "retail", "mixed_use", "supermarket", "marketplace", "office"},
    "schools": {"school", "college", "university"},
    "civic and health": {"civic", "government", "public", "hospital", "healthcare"},
    "hotels": {"hotel"},
}


def group_of(cls: str) -> str:
    return next((g for g, cs in GROUPS.items() if cls in cs), "residential and other")


def poi_view(rec: dict[str, Any] | None) -> tuple[str, set[str]]:
    """(name, place-of-interest values) of a building from building_pois.json."""
    if not rec:
        return "", set()
    name = str(rec.get("name") or rec.get("label") or "")
    vals = {str(p.get("poi_value") or "").lower() for p in rec.get("pois", [])}
    vals |= {str(p.get("category") or "").lower() for p in rec.get("pois", [])}
    names = " ".join(str(p.get("name") or "") for p in rec.get("pois", []))
    return f"{name} {names}".strip(), vals


def compute(ids: list[str], props: dict[str, dict[str, Any]], pois: dict[str, Any], areas: dict[str, float]) -> tuple[np.ndarray, np.ndarray]:
    floors = np.ones(len(ids), np.uint8)
    rules = np.zeros(len(ids), np.uint8)
    for i, bid in enumerate(ids):
        p = props.get(bid, {})
        text, vals = poi_view(pois.get(bid))
        text = f"{p.get('orig_name') or ''} {text}".strip()
        n, rule = estimate_floors(
            p.get("bclass"), areas.get(bid) or p.get("area_m2"), p.get("effective_height") or p.get("height"),
            p.get("height_source"), p.get("num_floors"), text, vals,
        )
        floors[i], rules[i] = min(n, 60), rule
    return floors, rules


def summarize(ids: list[str], props: dict[str, dict[str, Any]], areas: dict[str, float], floors: np.ndarray, rules: np.ndarray,
              pois: dict[str, Any]) -> dict[str, Any]:
    by_group: dict[str, dict[str, float]] = defaultdict(lambda: {"n": 0, "floorsBefore": 0.0, "floorsAfter": 0.0, "gfaBefore": 0.0, "gfaAfter": 0.0})
    for bid, fl in zip(ids, floors):
        p = props.get(bid, {})
        h = p.get("effective_height") or p.get("height")
        before = p.get("num_floors") or (max(1, round(h / 3.2)) if h else 1)
        a = areas.get(bid) or p.get("area_m2") or 0.0
        g = by_group[group_of(str(p.get("bclass") or "unknown").lower())]
        g["n"] += 1
        g["floorsBefore"] += before
        g["floorsAfter"] += int(fl)
        g["gfaBefore"] += a * before
        g["gfaAfter"] += a * int(fl)
    groups = {k: {"buildings": int(v["n"]), "avgFloorsBefore": round(v["floorsBefore"] / max(v["n"], 1), 2),
                  "avgFloorsAfter": round(v["floorsAfter"] / max(v["n"], 1), 2), "floorAreaM2Before": round(v["gfaBefore"]),
                  "floorAreaM2After": round(v["gfaAfter"])} for k, v in sorted(by_group.items())}
    # Check: run the rules on the buildings with a mapped floor count as if they had none, compare with the mapped count.
    check: dict[str, list[tuple[int, int]]] = defaultdict(list)
    legacy: dict[str, list[tuple[int, int]]] = defaultdict(list)
    for bid in ids:
        p = props.get(bid, {})
        if p.get("height_source") != "floors" or not p.get("effective_height"):
            continue
        truth = max(1, round(p["effective_height"] / 3.2))
        text, vals = poi_view(pois.get(bid))
        text = f"{p.get('orig_name') or ''} {text}".strip()
        cls = str(p.get("bclass") or "unknown").lower()
        pred, _ = estimate_floors(cls, areas.get(bid) or p.get("area_m2"), None if True else None, None, None, text, vals)
        # default class height, the way fetch_bacolod.estimate_building_height gives it, for the old rule
        import fetch_bacolod as fb  # noqa: PLC0415

        old_h, _ = fb.estimate_building_height(None, None, cls, areas.get(bid) or p.get("area_m2"))
        # the rules fall back to the old figure from a height; give them the class default height
        pred, _ = estimate_floors(cls, areas.get(bid) or p.get("area_m2"), old_h, "estimated", None, text, vals)
        check[group_of(cls)].append((truth, pred))
        legacy[group_of(cls)].append((truth, max(1, round(old_h / 3.2))))
    validation = {}
    for g, pairs in check.items():
        t = np.array([x[0] for x in pairs], float)
        n_ = np.array([x[1] for x in pairs], float)
        o_ = np.array([x[1] for x in legacy[g]], float)
        validation[g] = {"buildings": len(pairs), "meanErrorBefore": round(float(np.mean(o_ - t)), 2), "meanErrorAfter": round(float(np.mean(n_ - t)), 2),
                         "meanAbsErrorBefore": round(float(np.mean(np.abs(o_ - t))), 2), "meanAbsErrorAfter": round(float(np.mean(np.abs(n_ - t))), 2),
                         "exactBefore": round(float(np.mean(o_ == t)), 2), "exactAfter": round(float(np.mean(n_ == t)), 2)}
    counts = Counter(int(r) for r in rules)
    return {"rules": RULES, "ruleCounts": {RULES[k]: v for k, v in sorted(counts.items())}, "groups": groups, "validation": validation}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    ap.add_argument("--report", action="store_true", help="print the effect and the check against mapped floor counts")
    args = ap.parse_args()
    import enrich_osm_buildings as eob  # noqa: PLC0415

    place = eob.PLACE
    with tempfile.TemporaryDirectory() as t:
        ids, _, geoms_m, props = eob.load_stitched_buildings(place.pmtiles("buildings"), Path(t))
    areas = {bid: float(g.area) for bid, g in zip(ids, geoms_m)}
    pois_path = place.out_dir / "building_pois.json"
    pois = json.loads(pois_path.read_text(encoding="utf-8")) if pois_path.exists() else {}
    order = sorted_order(ids)
    ids = [ids[i] for i in order]
    floors, rules = compute(ids, props, pois, areas)
    out = place.out_dir / "building_floors.bin"
    with out.open("wb") as fh:
        fh.write(pack_header(MAGIC_BFLR, len(ids), 0))
        for bid in ids:
            fh.write(gers_bytes(bid))
        fh.write(floors.tobytes())
        fh.write(rules.tobytes())
    meta = summarize(ids, props, areas, floors, rules, pois)
    meta["n"] = len(ids)
    meta["note"] = ("Estimated floors per building from class, footprint, name and place-of-interest rules; mapped OSM / Overture floor counts "
                    "and measured heights are kept as they are. Heights are not changed.")
    (place.out_dir / "building_floors.json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")
    print(f"{place.slug}: {len(ids):,} buildings, average floors of non-residential "
          f"{np.mean([floors[i] for i, b in enumerate(ids) if group_of(str(props.get(b, {}).get('bclass') or '').lower()) != 'residential and other']):.2f} -> {out}")
    if args.report:
        print(json.dumps({k: meta[k] for k in ("ruleCounts", "groups", "validation")}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
