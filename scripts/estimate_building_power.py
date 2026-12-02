#!/usr/bin/env python3
"""Relative electricity demand per building (weights) -> building_power.bin / .json. calibrate_power_use.py turns weights into kWh.

Weight = people (homes) or floor area x intensity ratio (everything else), switched off or halved where night lights (HREA,
building_electrification.bin) say the building is probably or possibly not electrified. Sugar-mill campus members are flagged.
The weights do not depend on any utility's figures, so they are rebuilt only when the buildings change; the utility totals
are applied by scripts/calibrate_power_use.py into public/data/_region/power_use.json (kWh = weight x factor of the LGU's utility).

building_power.bin   16-byte header <4I (magic 'BPWR', version 1, n, 0), n sorted 16-byte GERS ids, n f32 weights,
                     n u8 sales class (0 residential, 1 commercial, 2 industrial, 3 public), n u8 flags
                     (1 mill member, 2 dark: weight 0, 4 uncertain access: halved, 8 no population: floor area used)
building_power.json  weight sums, building counts and floor area per class, per barangay weights
Run: uv run scripts/estimate_building_power.py --place bacolod
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
import uuid
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import power_use as pu  # noqa: E402
from building_tables import MAGIC_BELE, MAGIC_BPOP, MAGIC_BPWR, floors_by_id, gers_bytes, lookup, pack_header, read_sorted_table  # noqa: E402
from place import add_place_argument  # noqa: E402


def mill_members(out_dir: Path) -> set[str]:
    """Building ids that belong to a sugar-mill campus."""
    members_p, campuses_p = out_dir / "campus_members.json", out_dir / "campuses.geojson"
    if not (members_p.exists() and campuses_p.exists()):
        return set()
    members = json.loads(members_p.read_text(encoding="utf-8"))
    cats = {f["properties"]["id"]: f["properties"].get("category") for f in json.loads(campuses_p.read_text(encoding="utf-8"))["features"]}
    return {b for cid, ids in members.items() if cats.get(cid) == "sugar_mill" for b in ids}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    ap.parse_args()
    from shapely import points
    from shapely.geometry import shape
    from shapely.strtree import STRtree

    import enrich_osm_buildings as eob

    place = eob.PLACE
    out_dir = place.out_dir
    with tempfile.TemporaryDirectory() as t:
        ids, geoms, geoms_m, props = eob.load_stitched_buildings(place.pmtiles("buildings"), Path(t))
    keep, keys = [], []
    for i, bid in enumerate(ids):
        try:
            keys.append(np.frombuffer(uuid.UUID(str(bid)).bytes, dtype="u1"))
        except ValueError:
            continue
        keep.append(i)
    ids = [ids[i] for i in keep]
    geoms = [geoms[i] for i in keep]
    areas = np.array([float(geoms_m[i].area) for i in keep])
    keys_arr = np.vstack(keys) if keys else np.zeros((0, 16), dtype="u1")

    # The place's buildings and their barangays: the population table's (the same set every other per-building table
    # and the region tiles use). The buildings tiles also hold about 300 m of each neighbour; counting those would
    # give this LGU's utility factor to the neighbours' buildings and inflate the LGU total.
    pop_path = out_dir / "building_population.bin"
    pop_table = read_sorted_table(pop_path, MAGIC_BPOP, "<u2")
    if pop_table is not None:
        names = json.loads((out_dir / "building_population.json").read_text(encoding="utf-8"))["barangays"]
        bidx_table = read_sorted_table(pop_path, MAGIC_BPOP, "<u2", column_offset=2 * len(pop_table[0]))
        brgy_of = lookup(bidx_table, keys_arr, -1).astype(int)
        inside = np.flatnonzero(brgy_of >= 0)
        print(f"{place.slug}: {len(ids) - len(inside):,} buildings in the tiles belong to neighbouring LGUs, left out")
        ids = [ids[i] for i in inside]
        geoms = [geoms[i] for i in inside]
        areas, keys_arr, brgy_of = areas[inside], keys_arr[inside], brgy_of[inside]
    else:  # no population table yet: barangay by polygon, every building kept
        fc = json.loads((out_dir / "boundaries.geojson").read_text(encoding="utf-8"))
        brgys = [f for f in fc["features"] if f["properties"].get("level") == "barangay"]
        names = [f["properties"]["name"] for f in brgys]
        rep = [g.representative_point() for g in geoms]
        pairs = STRtree([shape(f["geometry"]) for f in brgys]).query(points([p.x for p in rep], [p.y for p in rep]), predicate="within")
        brgy_of = np.full(len(ids), -1)
        brgy_of[pairs[0]] = pairs[1]

    floors = floors_by_id(out_dir / "building_floors.bin")
    el = lookup(read_sorted_table(out_dir / "building_electrification.bin", MAGIC_BELE, "u1"), keys_arr, 0)
    people = lookup(pop_table, keys_arr, 0) / 10 if pop_table is not None else None
    mills = mill_members(out_dir)
    intensity = pu.load_intensity()

    n = len(ids)
    weight = np.zeros(n, np.float32)
    cls = np.zeros(n, np.uint8)
    flags = np.zeros(n, np.uint8)
    gfa = np.zeros(n)
    for i, bid in enumerate(ids):
        c, ratio = pu.classify((props.get(bid) or {}).get("bclass"), intensity)
        fl = floors.get(bid) or 1
        gfa[i] = areas[i] * fl
        w, f = pu.weight_of(c, ratio, gfa[i], None if people is None else float(people[i]), int(el[i]), bid in mills)
        weight[i], cls[i], flags[i] = w, c, f

    order = np.lexsort(keys_arr.T[::-1]) if n else np.zeros(0, dtype=np.int64)
    with (out_dir / "building_power.bin").open("wb") as fh:
        fh.write(pack_header(MAGIC_BPWR, n, 0))
        fh.write(keys_arr[order].tobytes())
        fh.write(weight[order].astype("<f4").tobytes())
        fh.write(cls[order].tobytes())
        fh.write(flags[order].tobytes())

    per_brgy = {}
    for b, name in enumerate(names):
        sel = brgy_of == b
        per_brgy[name] = [round(float(weight[sel & (cls == c)].sum()), 2) for c in range(4)]
    meta = {
        "classes": pu.CLASSES,
        "n": n,
        "weightSum": [round(float(weight[cls == c].sum()), 2) for c in range(4)],
        "buildings": [int((cls == c).sum()) for c in range(4)],
        "floorAreaM2": [round(float(gfa[cls == c].sum())) for c in range(4)],
        "dark": int(((flags & pu.FLAG_DARK) > 0).sum()),
        "uncertain": int(((flags & pu.FLAG_UNCERTAIN) > 0).sum()),
        "millMembers": int(((flags & pu.FLAG_MILL) > 0).sum()),
        "noPeopleTable": people is None,
        "perBarangay": per_brgy,
        "note": ("Relative demand weights: people for homes, floor area x intensity ratio otherwise, zero where HREA night lights say "
                 "the building is probably unelectrified. Apply the factors in _region/power_use.json to get kWh."),
    }
    (out_dir / "building_power.json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")
    print(f"{place.slug}: {n:,} buildings, weights {meta['weightSum']}, dark {meta['dark']}, mill members {meta['millMembers']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
