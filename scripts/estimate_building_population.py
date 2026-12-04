"""Estimate residents per building by spreading each barangay's census population over its buildings.

Method (dasymetric): residents_b = population(barangay) x home_weight_b / sum(home_weight in barangay).
home_weight is the simulation's home weight (export_trafficsim_network.building_role_weights): residential
floor area in full, mixed use about half, unclassified a little, times the WorldPop 100 m grid's density factor
(POP_GRID_BLEND = 1): the barangay's census total is split over its cells in WorldPop's proportions, then within
a cell by home floor area. The census is top down (counted per barangay); WorldPop only decides where in the
barangay people live (docs/data-audit.md).
Buildings holding a government office, market, mall, bank, school, church etc. (POI inside, or an OSM POI within 3 m),
mixed-use footprints of 1,000 m2 or more and other non-apartment footprints of 3,000 m2 or more get no home weight
(export_trafficsim_network.home_allowed), unless that would leave a barangay with no homes at all.
It is computed here for every building in the tiles (the simulation's own table only keeps buildings inside
its zone outlines, which leave gaps).
Buildings are placed in barangays by the current boundary polygons (so Bacolod's Bata fix applies).
Barangay totals match the PSA 2024 POPCEN exactly; the split inside a barangay is an estimate. Age shares are the
barangay's (the census has no finer level).

Inputs : <place>_buildings.pmtiles, building_pois.json, WorldPop grid, boundaries.geojson, barangay_demographics.json,
         building_hazard.bin (storm surge per building, for exposure totals)
Outputs: building_population.bin   sorted 16-byte building ids, residents u16 (x10), barangay index u16
         building_population_worldpop.bin   same layout, second estimate that keeps WorldPop's own totals:
           each 100 m WorldPop cell's people split among the buildings in that cell by home weight
           (no rescaling to the census; cells with people but no building are reported as unplaced)
         building_population.json  barangay names, age shares, totals, residents reached by storm surge
         population fields merged into barangay_analytics.json and boundaries.geojson
           (population, pop_density_per_km2, pop_density_built_per_km2, children_pct (0-14), seniors_pct (60+))
           pop_density_per_km2 divides by the whole barangay polygon; pop_density_built_per_km2 divides by the
           area of the ~100 m grid cells that hold residents, so empty land does not dilute it
Run: uv run python scripts/estimate_building_population.py [--place slug]
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from building_tables import MAGIC_BBLD, MAGIC_BPOP, MAGIC_BHZD as HAZARD_MAGIC  # noqa: E402
from place import add_place_argument, current_place  # noqa: E402

PLACE = current_place()
OUT_DIR = PLACE.out_dir
RESIDENT_SCALE = 10  # stored value = round(residents x 10); u16 -> max 6553.5 residents
NO_BARANGAY = 0xFFFF
BANDS = ("age_0_4", "age_5_14", "age_15_24", "age_25_59", "age_60_plus")


def read_mobility_buildings(path: Path) -> dict[str, Any]:
    """Positions, home weights and ids from mobility_buildings.bin (layout in export_trafficsim_network.py)."""
    buf = path.read_bytes()
    head = np.frombuffer(buf, dtype="<u4", count=8)
    if int(head[0]) != MAGIC_BBLD:
        raise SystemExit("Bad mobility_buildings.bin magic")
    n, n_zones, n_nodes, has_ids = int(head[2]), int(head[3]), int(head[4]), int(head[6])
    o = 32

    def take(dtype: str, count: int, item: int) -> np.ndarray:
        nonlocal o
        arr = np.frombuffer(buf, dtype=dtype, count=count, offset=o)
        o += count * item
        o += (4 - o % 4) % 4
        return arr

    take("<u4", n_zones + 1, 4)
    lon = take("<f4", n, 4)
    lat = take("<f4", n, 4)
    take("<f4", n, 4)  # area
    take("<u2", n, 2)  # node
    take("u1", n, 1)  # class
    w_home = take("<u2", n, 2).astype(np.float64) / 64.0
    for _ in range(3):
        take("<u2", n, 2)
    take("<u2", 3 * n_zones * n_nodes, 2)
    if not has_ids:
        raise SystemExit("mobility_buildings.bin has no building ids; rerun the mobility stage")
    ids = np.frombuffer(buf, dtype="u1", count=16 * n, offset=o).reshape(n, 16)
    return {"n": n, "lon": lon, "lat": lat, "w_home": w_home, "ids": ids}


def read_surge(path: Path) -> dict[bytes, int]:
    if not path.exists():
        return {}
    buf = path.read_bytes()
    magic, _, n, _ = struct.unpack_from("<4I", buf, 0)
    if magic != HAZARD_MAGIC:
        return {}
    ids = buf[16:16 + 16 * n]
    vals = buf[16 + 16 * n:16 + 17 * n]
    return {ids[16 * i:16 * i + 16]: vals[i] & 7 for i in range(n) if vals[i] & 7}


POP_GRID = Path(__file__).resolve().parents[1] / "data" / "popgrid" / "phl_pop_2020_CN_100m_R2025A_v1.tif"


def all_buildings() -> dict[str, Any]:
    """Every building in the place's tiles with the simulation's home weight (WorldPop-adjusted)."""
    import uuid

    from export_trafficsim_network import apply_population_grid, building_role_weights, extract_building_points

    recs = extract_building_points(PLACE.pmtiles("buildings"), OUT_DIR / "building_pois.json")
    apply_population_grid(
        recs,
        POP_GRID,
        OUT_DIR / "boundaries.geojson",
        OUT_DIR / "barangay_demographics.json",
    )
    keep, ids = [], []
    for r in recs:
        try:
            ids.append(np.frombuffer(uuid.UUID(r["id"]).bytes, dtype="u1"))
            keep.append(r)
        except ValueError:
            continue
    return {
        "n": len(keep),
        "lon": np.array([r["lon"] for r in keep]),
        "lat": np.array([r["lat"] for r in keep]),
        "w_home": np.array([building_role_weights(r)[0] for r in keep], dtype=np.float64),
        # Home weight before the POI/footprint rules: used only in a barangay where those rules leave
        # no building with a home weight, so its census residents are still placed.
        "w_home_any": np.array([building_role_weights(r, respect_use=False)[0] for r in keep], dtype=np.float64),
        "ids": np.vstack(ids) if ids else np.zeros((0, 16), dtype="u1"),
    }


def distribute(
    brgy_of: np.ndarray, weights: np.ndarray, pops: list[float], fallback: np.ndarray | None = None
) -> np.ndarray:
    """Residents per building: each barangay's population split strictly in proportion to habitable
    home weight (residential + mixed_use + unknown, minus buildings whose POIs or size rule out homes).
    Buildings with w == 0 get 0, except in a barangay where every building has w == 0: there the
    `fallback` weights (home weight before the POI/footprint rules) are used so the census total is kept."""
    res = np.zeros(len(weights))
    for b, pop in enumerate(pops):
        idx = np.flatnonzero(brgy_of == b)
        if not len(idx) or pop <= 0:
            continue
        w = np.maximum(weights[idx], 0.0)
        total = w.sum()
        if total <= 0 and fallback is not None:
            w = np.maximum(fallback[idx], 0.0)
            total = w.sum()
        if total > 0:
            res[idx] = pop * (w / total)
    return res


BUILT_CELL_DEG = 0.0009  # ~100 m


def built_up_area_km2(lon: np.ndarray, lat: np.ndarray, residents: np.ndarray, brgy_of: np.ndarray, n_brgy: int) -> np.ndarray:
    """Area (km2) of the ~100 m grid cells that hold at least one resident, per barangay."""
    import math

    area = np.zeros(n_brgy)
    live = (residents >= 0.05) & (brgy_of >= 0)
    cx = np.floor(lon[live] / BUILT_CELL_DEG).astype(np.int64)
    cy = np.floor(lat[live] / BUILT_CELL_DEG).astype(np.int64)
    b = brgy_of[live]
    for key in set(zip(b.tolist(), cx.tolist(), cy.tolist())):
        lat_c = (key[2] + 0.5) * BUILT_CELL_DEG
        area[key[0]] += (BUILT_CELL_DEG * 111_320.0 * math.cos(math.radians(lat_c))) * (BUILT_CELL_DEG * 110_540.0) / 1e6
    return area


def distribute_by_cell(cell_of: np.ndarray, weights: np.ndarray, cell_pop: np.ndarray) -> np.ndarray:
    """Residents per building from a population grid: each cell's people split strictly among habitable
    buildings (w > 0) in that cell. Non-residential buildings (w == 0) always receive 0."""
    res = np.zeros(len(weights))
    ok = cell_of >= 0
    if not ok.any():
        return res
    cells = cell_of[ok]
    w = np.maximum(weights[ok].astype(np.float64), 0.0)
    wsum = np.bincount(cells, weights=w, minlength=len(cell_pop))
    has_habitable = wsum[cells] > 0
    share = np.where(has_habitable, w / np.where(has_habitable, wsum[cells], 1.0), 0.0)
    res[ok] = cell_pop[cells] * share
    return res


def worldpop_estimate(mb: dict[str, Any], geoms: list[Any]) -> tuple[np.ndarray, np.ndarray]:
    """WorldPop-only residents per building:
    1. Split each 100 m cell across habitable (w_home > 0) buildings in that cell.
    2. For cells with people but only non-residential buildings (or no buildings), redistribute to the
       nearest habitable building within ~300 m so commercial buildings never receive residents.
    3. Remaining cells with no habitable building within 300 m are reported as unplaced by barangay.
    """
    from shapely import points
    from shapely.strtree import STRtree

    from export_trafficsim_network import read_pop_grid

    grid, gw, gn, cs = read_pop_grid(POP_GRID, PLACE.analysis_bbox)
    nrows, ncols = grid.shape
    col = np.floor((mb["lon"] - gw) / cs).astype(np.int64)
    row = np.floor((gn - mb["lat"]) / cs).astype(np.int64)
    ok = (col >= 0) & (col < ncols) & (row >= 0) & (row < nrows)
    cell_of = np.where(ok, row * ncols + col, -1)
    flat = grid.ravel()
    w_home = np.maximum(mb["w_home"].astype(np.float64), 0.0)
    residents = distribute_by_cell(cell_of, w_home, flat)

    # Cells with people (> 0) that have NO habitable (w_home > 0) building inside them.
    hab_ok = ok & (w_home > 0)
    hab_cells = np.zeros(flat.size, dtype=bool)
    if hab_ok.any():
        hab_cells[cell_of[hab_ok]] = True
    orphan_cells = np.flatnonzero((~hab_cells) & (flat > 0))
    unplaced = np.zeros(len(geoms))

    if len(orphan_cells):
        cx = gw + (orphan_cells % ncols + 0.5) * cs
        cy = gn - (orphan_cells // ncols + 0.5) * cs
        orphan_pts = points(cx, cy)

        # Redistribute commercial-only / near-residential cell people to nearest habitable building within 300 m
        hab_idx = np.flatnonzero(w_home > 0)
        still_unplaced_mask = np.ones(len(orphan_cells), dtype=bool)
        if len(hab_idx):
            hab_pts = points(mb["lon"][hab_idx].astype(float), mb["lat"][hab_idx].astype(float))
            hab_tree = STRtree(hab_pts)
            # ~300 m in degrees at ~10.7 deg N (~0.0027 deg)
            nearest_pos = hab_tree.nearest(orphan_pts)
            dx = (mb["lon"][hab_idx[nearest_pos]] - cx) * np.cos(np.deg2rad(cy)) * 111_320.0
            dy = (mb["lat"][hab_idx[nearest_pos]] - cy) * 111_320.0
            dist_m = np.hypot(dx, dy)
            within = dist_m <= 300.0
            if within.any():
                target_b = hab_idx[nearest_pos[within]]
                np.add.at(residents, target_b, flat[orphan_cells[within]])
                still_unplaced_mask[within] = False

        rem = orphan_cells[still_unplaced_mask]
        if len(rem):
            rx = gw + (rem % ncols + 0.5) * cs
            ry = gn - (rem // ncols + 0.5) * cs
            ci, bi = STRtree(geoms).query(points(rx, ry), predicate="within")
            np.add.at(unplaced, bi, flat[rem[ci]])

    return residents, unplaced


def write_bpop(path: Path, mb: dict[str, Any], order: list[int], residents: np.ndarray, bidx: np.ndarray) -> None:
    stored = np.minimum(np.round(residents * RESIDENT_SCALE), 65535).astype("<u2")
    with path.open("wb") as fh:
        fh.write(struct.pack("<4I", MAGIC_BPOP, 1, len(order), RESIDENT_SCALE))
        fh.write(b"".join(mb["ids"][i].tobytes() for i in order))
        fh.write(stored[order].tobytes())
        fh.write(bidx[order].tobytes())


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    args = ap.parse_args()
    del args
    from shapely import points
    from shapely.geometry import shape
    from shapely.strtree import STRtree

    mb = all_buildings()
    fc = json.loads((OUT_DIR / "boundaries.geojson").read_text(encoding="utf-8"))
    brgys = [f for f in fc["features"] if f["properties"].get("level") == "barangay"]
    names = [f["properties"]["name"] for f in brgys]
    geoms = [shape(f["geometry"]) for f in brgys]
    demo = json.loads((OUT_DIR / "barangay_demographics.json").read_text(encoding="utf-8"))["barangays"]

    tree = STRtree(geoms)
    pts = points(mb["lon"].astype(float), mb["lat"].astype(float))
    pairs = tree.query(pts, predicate="within")
    brgy_of = np.full(mb["n"], -1, dtype=np.int64)
    brgy_of[pairs[0]] = pairs[1]
    pops = [float(demo.get(n, {}).get("population", 0)) for n in names]
    weights = mb["w_home"]
    residents = distribute(brgy_of, weights, pops, mb["w_home_any"])

    # Pack sorted by id (binary search in the app). Buildings outside every barangay of this place (the
    # tiles cover a box that reaches into neighbouring LGUs) are left out: they have residents in the
    # neighbour's own table, so here the app shows them as "outside this LGU" rather than as empty.
    # Rows without a building id (cropland and fishing work destinations from the mobility stage) are not buildings.
    order = sorted((i for i in range(mb["n"]) if brgy_of[i] >= 0 and mb["ids"][i].any()),
                   key=lambda i: mb["ids"][i].tobytes())
    bidx = np.where(brgy_of >= 0, brgy_of, NO_BARANGAY).astype("<u2")
    write_bpop(OUT_DIR / "building_population.bin", mb, order, residents, bidx)
    wp_res, wp_unplaced = worldpop_estimate(mb, geoms)
    write_bpop(OUT_DIR / "building_population_worldpop.bin", mb, order, wp_res, bidx)

    surge = read_surge(OUT_DIR / "building_hazard.bin")
    area_km2 = {f["properties"]["name"]: float(f["properties"].get("area_km2") or 0) for f in brgys}
    per: dict[str, Any] = {}
    for b, name in enumerate(names):
        rec = demo.get(name)
        idx = np.flatnonzero(brgy_of == b)
        surge_by = [0.0] * 5
        for i in idx:
            lvl = surge.get(mb["ids"][i].tobytes(), 0)
            surge_by[lvl] += residents[i]
        pop = float(rec["population"]) if rec else 0.0
        shares = {k: round(rec[k] / max(1, rec["banded_total"]), 4) for k in BANDS} if rec else {}
        per[name] = {
            "population": int(round(pop)),
            "buildings": int(len(idx)),
            "buildings_with_residents": int((residents[idx] >= 0.05).sum()),
            "age_shares": shares,
            "surge_residents": [round(v) for v in surge_by],
            "worldpop": int(round(wp_res[idx].sum() + wp_unplaced[b])),
            "worldpop_placed": int(round(wp_res[idx].sum())),
        }
    unplaced = float(sum(p for b, p in enumerate(pops) if not np.any(brgy_of == b)))
    meta = {
        "source": "PSA 2024 POPCEN barangay totals (age bands: 2020 CPH shape shifted to 2024) spread over buildings by the simulation's home weights",
        "method": "residents = barangay population x building home weight / barangay total home weight",
        "note": "Estimate. Totals match the census per barangay; individual buildings are modelled, not counted.",
        "residentScale": RESIDENT_SCALE,
        "barangays": names,
        "ageBands": list(BANDS),
        "surgeLabels": ["Not reached", "Surge 2-3 m", "Surge 3-4 m", "Surge 4-5 m", "Surge over 5 m"],
        "perBarangay": per,
        "population": int(round(sum(pops))),
        "placed": int(round(residents.sum())),
        "unplacedPopulation": int(round(unplaced)),
        "worldpop": {
            "source": "WorldPop 2020 constrained 100 m, R2025A v1 (University of Southampton, CC BY 4.0)",
            "method": "residents = WorldPop people in the building's 100 m cell x building home weight / cell total home weight",
            "note": "Second estimate, not rescaled to the census: WorldPop's own modelled totals. Barangay sums differ from PSA by design.",
            "file": "building_population_worldpop.bin",
            "population": int(round(float(wp_res[order].sum()) + float(wp_unplaced.sum()))),
            "placed": int(round(float(wp_res[order].sum()))),
            "unplacedPopulation": int(round(float(wp_unplaced.sum()))),
        },
    }
    (OUT_DIR / "building_population.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")

    # Barangay fields for choropleths and reports (merged in place, like the land-cover stage).
    built_km2 = built_up_area_km2(mb["lon"].astype(float), mb["lat"].astype(float), residents, brgy_of, len(names))
    built_by_name = dict(zip(names, built_km2))
    fields: dict[str, dict[str, Any]] = {}
    for name in names:
        rec = demo.get(name)
        if not rec:
            continue
        tot = max(1, rec["banded_total"])
        km2 = area_km2.get(name) or 0
        fields[name] = {
            "population": int(rec["population"]),
            "pop_density_per_km2": round(rec["population"] / km2, 1) if km2 > 0 else None,
            "pop_density_built_per_km2": round(float(residents[brgy_of == names.index(name)].sum()) / built_by_name[name], 1) if built_by_name.get(name, 0) > 0 else None,
            "children_pct": round(100 * (rec["age_0_4"] + rec["age_5_14"]) / tot, 1),
            "seniors_pct": round(100 * rec["age_60_plus"] / tot, 1),
        }
    for f in fc["features"]:
        if f["properties"].get("name") in fields and f["properties"].get("level") == "barangay":
            f["properties"].update(fields[f["properties"]["name"]])
    (OUT_DIR / "boundaries.geojson").write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")
    ap_path = OUT_DIR / "barangay_analytics.json"
    if ap_path.exists():
        an = json.loads(ap_path.read_text(encoding="utf-8"))
        for row in an.get("barangays", []):
            if row.get("name") in fields:
                row.update(fields[row["name"]])
        ap_path.write_text(json.dumps(an, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")

    placed_share = 100 * meta["placed"] / max(1, meta["population"])
    print(f"{len(order):,} buildings in the place ({mb['n'] - len(order):,} outside left out); {meta['placed']:,} of {meta['population']:,} residents placed ({placed_share:.1f}%); "
          f"{sum(int((residents >= 0.05).sum()) for _ in [0]):,} buildings with residents")
    return 0


if __name__ == "__main__":
    sys.exit(main())
