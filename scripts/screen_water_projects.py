#!/usr/bin/env python3
"""Pre-screen and rank province-wide Mini-Hydro, Bulk Water, and Small Impounding candidates.

Inputs:
  public/data/_region/watershed/reach_graph.json
  public/data/_region/watershed/fabdem_90m.bin + grid_meta.json
  public/data/_region/power_grid.geojson
  public/data/_region/unelectrified_clusters.geojson
  public/data/_region/boundaries.geojson

  config/water/known_projects.json       existing / permitted / proposed plants (e.g. Bago 3 HPP)

Output:
  public/data/_region/watershed/candidates.json
    hydro          one-reach mini/micro-hydro with a short headrace
    diversion      long contour-headrace schemes from hydro_diversion.py (Bago 3 type)
    known_projects the known plants; candidates that reproduce one get known_match, ones on the
                   river stretch a known plant diverts get conflicts

Run:
  uv run python -I scripts/screen_water_projects.py
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import deque
from pathlib import Path

import numpy as np
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT  # noqa: E402
import hydro_diversion  # noqa: E402

PHP_PER_USD = 57.0
G = 9.81
ETA_HYDRO = 0.76  # Calibrated to Maragandang 2 MHPP Feasibility Study
EFLOW_FRAC = 0.20
LPCD = 150.0  # liters per capita per day


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def hydro_economics(design_kw: float, gwh_yr: float, grid_km: float) -> tuple[float, float]:
    """Screening CAPEX (PHP millions) and LCOE (PHP/kWh) for run-of-river mini/micro-hydro."""
    if design_kw <= 0 or gwh_yr <= 0:
        return 0.0, 0.0
    # IRENA / PH DOE small-hydro benchmark: ~$2,400–$4,200/kW depending on scale
    usd_per_kw = 4200.0 if design_kw < 250 else (3400.0 if design_kw < 1500 else 2600.0)
    grid_usd = grid_km * 85_000.0  # ~$85k/km 13.8-69 kV tie line
    capex_php = (design_kw * usd_per_kw + grid_usd) * PHP_PER_USD
    # CRF at 10% WACC, 25 yr = 0.1102; O&M = 2.5% CAPEX/yr
    annual_cost = capex_php * (0.1102 + 0.025)
    lcoe = annual_cost / (gwh_yr * 1e6)
    return round(capex_php / 1e6, 1), round(lcoe, 2)


def bulk_water_economics(yield_mld: float, pipe_km: float, gravity: bool) -> tuple[float, float]:
    """Screening CAPEX (PHP millions) and unit cost (PHP/m^3) for bulk water intake + treatment + pipeline."""
    if yield_mld <= 0:
        return 0.0, 0.0
    # Intake + conventional treatment ~$0.55M/MLD + pipeline ~$0.28M/km * sqrt(MLD/10)
    intake_treat_usd = yield_mld * 550_000.0
    pipe_usd = pipe_km * 280_000.0 * math.sqrt(max(0.5, yield_mld / 10.0))
    capex_php = (intake_treat_usd + pipe_usd) * PHP_PER_USD
    annual_m3 = yield_mld * 1000.0 * 365.0
    # CRF (10%, 25 yr) + O&M (4%) + pumping energy (~PHP 4.5/m^3 if non-gravity)
    annual_cost = capex_php * (0.1102 + 0.04)
    unit_cost = (annual_cost / annual_m3) + (0.0 if gravity else 4.5)
    return round(capex_php / 1e6, 1), round(unit_cost, 2)


def select_turbine(net_head_m: float, q_design: float) -> str:
    if net_head_m >= 100.0 and q_design < 4.0:
        return "Pelton"
    if net_head_m >= 35.0 and q_design >= 1.2:
        return "Francis"
    if net_head_m >= 65.0:
        return "Francis"
    if net_head_m < 30.0 and q_design >= 2.5:
        return "Kaplan"
    return "Crossflow"


def compute_hydro_layout(
    fab_grid: np.ndarray,
    ged_grid: np.ndarray,
    meta: dict,
    weir_ll: list[float],
    ph_ll: list[float],
    q_des: float,
    q_firm: float,
    grid_km: float,
) -> dict | None:
    """Compute Weir -> Forebay -> Penstock -> Flood-Safe Powerhouse layout on 90m bare-earth DEM."""
    w, h = int(meta["width"]), int(meta["height"])
    west, south, east, north = meta["bbox"]
    scale = float(meta["scale"])
    nd = int(meta["nodata"])

    def sample(grid: np.ndarray, lon: float, lat: float) -> float | None:
        if lon < west or lon > east or lat < south or lat > north:
            return None
        c = int(round((lon - west) / (east - west) * (w - 1)))
        r = int(round((north - lat) / (north - south) * (h - 1)))
        if not (0 <= r < h and 0 <= c < w):
            return None
        v = int(grid[r, c])
        return None if v == nd else v * scale

    zw = sample(fab_grid, weir_ll[0], weir_ll[1])
    zp = sample(fab_grid, ph_ll[0], ph_ll[1])
    if zw is None or zp is None:
        return None
    if zp > zw:
        weir_ll, ph_ll = ph_ll, weir_ll
        zw, zp = zp, zw
    if zw - zp < 12.0:
        return None

    dx = ph_ll[0] - weir_ll[0]
    dy = ph_ll[1] - weir_ll[1]
    chord = math.hypot(dx, dy)
    if chord < 1e-5:
        return None

    best_fb = None
    best_bank = "left"
    best_score = -1e9
    for bank, sign in (("left", 1.0), ("right", -1.0)):
        nx, ny = (sign * -dy) / chord, (sign * dx) / chord
        for along in (0.58, 0.70, 0.80, 0.88):
            for off_m in (120.0, 240.0, 380.0, 550.0, 750.0):
                off_deg = off_m / 111320.0
                lon = weir_ll[0] + dx * along + nx * off_deg
                lat = weir_ll[1] + dy * along + ny * off_deg
                zf = sample(fab_grid, lon, lat)
                if zf is None:
                    continue
                drop = zw - zf
                if drop < 1.5 or drop > 35.0:
                    continue
                head_pres = zf - zp
                if head_pres < 12.0:
                    continue
                pen_m = haversine_km(lon, lat, ph_ll[0], ph_ll[1]) * 1000.0
                score = head_pres * 1.4 - pen_m * 0.08 - abs(drop - 5.0) * 1.2
                if score > best_score:
                    best_score = score
                    best_bank = bank
                    best_fb = ([round(lon, 5), round(lat, 5)], round(zf, 1), round(pen_m, 0))

    if best_fb is None:
        mid_lon = round(weir_ll[0] + dx * 0.7, 5)
        mid_lat = round(weir_ll[1] + dy * 0.7, 5)
        pen_m = round(haversine_km(mid_lon, mid_lat, ph_ll[0], ph_ll[1]) * 1000.0, 0)
        best_fb = ([mid_lon, mid_lat], round(zw - 4.0, 1), pen_m)

    fb_ll, _, pen_m = best_fb
    hr_m = round(haversine_km(weir_ll[0], weir_ll[1], fb_ll[0], fb_ll[1]) * 1120.0, 0)  # ~1.12x contour sinuosity
    ph_elev = round(zp + 4.0, 1)  # +4 m flood-safe bench above thalweg
    weir_elev = round(zw, 1)
    gross_h = max(8.0, round(weir_elev - ph_elev, 1))
    hr_loss = round(min(gross_h * 0.15, hr_m * 0.0035), 1)
    fb_elev = round(weir_elev - hr_loss, 1)

    # Darcy-Weisbach penstock sizing
    raw_d = math.sqrt((4.0 * max(0.05, q_des)) / (math.pi * 3.0))
    diam_m = max(0.25, min(2.4, math.ceil(raw_d * 20.0) / 20.0))
    vel = max(0.05, q_des) / (math.pi * diam_m * diam_m / 4.0)
    hf = 0.018 * (max(30.0, pen_m) / diam_m) * (vel * vel / (2.0 * G)) * 1.15
    net_h = max(5.0, round(gross_h - hr_loss - hf, 1))

    surge_h = max(10.0, (fb_elev - ph_elev) * 1.25)
    t_mm = max(6, math.ceil((1000.0 * G * surge_h * diam_m) / (2.0 * 140e6) * 1000.0 + 2.0))
    steel_tons = round(math.pi * diam_m * (t_mm * 0.75 / 1000.0) * max(30.0, pen_m) * 7850.0 / 1000.0, 1)

    turbine = select_turbine(net_h, q_des)
    design_kw = round(ETA_HYDRO * G * q_des * net_h)
    firm_kw = round(ETA_HYDRO * G * q_firm * net_h)
    gwh_yr = round(design_kw * 0.56 * 8760.0 / 1e6, 2)

    capex_php = (
        22e6 + design_kw * 14_000.0
        + hr_m * 18_000.0
        + steel_tons * 195_000.0
        + (design_kw * 1650.0 + grid_km * 85_000.0) * PHP_PER_USD
    )
    lcoe = round((capex_php * (0.1102 + 0.025)) / max(1.0, gwh_yr * 1e6), 2)

    gzw = sample(ged_grid, weir_ll[0], weir_ll[1])
    gzp = sample(ged_grid, ph_ll[0], ph_ll[1])
    head_diff = round(abs((zw - zp) - ((gzw or zw) - (gzp or zp))), 1)

    return {
        "weir_coord": [round(weir_ll[0], 5), round(weir_ll[1], 5)],
        "weir_elev_m": weir_elev,
        "forebay_coord": fb_ll,
        "forebay_elev_m": fb_elev,
        "powerhouse_coord": [round(ph_ll[0], 5), round(ph_ll[1], 5)],
        "powerhouse_elev_m": ph_elev,
        "chosen_bank": best_bank,
        "headrace_m": int(hr_m),
        "penstock_m": int(pen_m),
        "penstock_diam_m": round(diam_m, 2),
        "penstock_tons": steel_tons,
        "gross_head_m": gross_h,
        "net_head_m": net_h,
        "head_diff_m": head_diff,
        "turbine": turbine,
        "design_kw": design_kw,
        "firm_kw": firm_kw,
        "gwh_yr": gwh_yr,
        "capex_m_php": round(capex_php / 1e6, 1),
        "lcoe_php": lcoe,
    }


def screen_impounding_at(
    grid: np.ndarray,
    meta: dict,
    start_ll: list[float],
    end_ll: list[float],
) -> dict | None:
    """Evaluate valley constriction and bounded upstream storage at a reach midpoint."""
    w, h = int(meta["width"]), int(meta["height"])
    west, south, east, north = meta["bbox"]
    scale = float(meta["scale"])
    nd = int(meta["nodata"])
    cell_m = float(meta["cell_m"])

    mid_lon = 0.5 * (start_ll[0] + end_ll[0])
    mid_lat = 0.5 * (start_ll[1] + end_ll[1])
    dx = end_ll[0] - start_ll[0]
    dy = end_ll[1] - start_ll[1]
    norm = math.hypot(dx, dy)
    if norm < 1e-6:
        return None
    # Perpendicular vector (valley cross-section)
    px, py = -dy / norm, dx / norm

    def sample_z(lon: float, lat: float) -> float | None:
        c = int(round((lon - west) / (east - west) * (w - 1)))
        r = int(round((north - lat) / (north - south) * (h - 1)))
        if not (0 <= r < h and 0 <= c < w):
            return None
        v = int(grid[r, c])
        return None if v == nd else v * scale

    z0 = sample_z(mid_lon, mid_lat)
    if z0 is None or z0 < 15.0:
        return None

    # Sample ±450 m perpendicular profile (step 45 m)
    step_deg = 45.0 / 111320.0
    left_max = z0
    right_max = z0
    prof: list[float] = []
    for k in range(-10, 11):
        z = sample_z(mid_lon + k * step_deg * px, mid_lat + k * step_deg * py)
        zv = z if z is not None else z0
        prof.append(zv)
        if k < 0:
            left_max = max(left_max, zv)
        elif k > 0:
            right_max = max(right_max, zv)

    abut_h = min(left_max, right_max) - z0
    if abut_h < 10.0:
        return None
    dam_h = min(28.0, round(abut_h * 0.72, 1))
    crest_z = z0 + dam_h

    # Estimate crest length & embankment fill volume (earthfill 1:2.5 / 1:2.0, crest 6 m)
    crest_len = 0.0
    fill_m3 = 0.0
    for zv in prof:
        hd = max(0.0, crest_z - zv)
        if hd > 0.5:
            crest_len += 45.0
            area_sec = 6.0 * hd + 0.5 * (2.5 + 2.0) * hd * hd
            fill_m3 += area_sec * 45.0
    if crest_len < 60.0 or fill_m3 <= 0:
        return None

    # Bounded BFS flood-fill on upstream side of midpoint
    mc = int(round((mid_lon - west) / (east - west) * (w - 1)))
    mr = int(round((north - mid_lat) / (north - south) * (h - 1)))
    # Seed 1 cell upstream toward start_ll
    uc = int(round(mc - math.copysign(1, dx) if abs(dx) > 1e-6 else mc))
    ur = int(round(mr + math.copysign(1, dy) if abs(dy) > 1e-6 else mr))
    if not (0 <= ur < h and 0 <= uc < w):
        return None

    # Barrier: cells within 1.5 cells of the cross-section line through (mr, mc)
    visited: set[tuple[int, int]] = set()
    q: deque[tuple[int, int]] = deque([(ur, uc)])
    visited.add((ur, uc))
    max_cells = 1400  # ~11 km^2 cap
    vol_m3 = 0.0
    area_m2 = 0.0
    cell_area = cell_m * cell_m
    # Direction vector pointing upstream in grid coords (col increases E, row increases S)
    up_dc = start_ll[0] - end_ll[0]
    up_dr = -(start_ll[1] - end_ll[1])

    while q and len(visited) < max_cells:
        r, c = q.popleft()
        v = int(grid[r, c])
        if v == nd:
            continue
        zv = v * scale
        if zv >= crest_z:
            continue
        # Only stay on the upstream half-plane of the dam axis
        if (c - mc) * up_dc + (r - mr) * up_dr < 0:
            continue
        vol_m3 += (crest_z - zv) * cell_area
        area_m2 += cell_area
        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            nr, nc = r + dr, c + dc
            if 0 <= nr < h and 0 <= nc < w and (nr, nc) not in visited:
                if abs(nr - mr) <= 45 and abs(nc - mc) <= 45:
                    visited.add((nr, nc))
                    q.append((nr, nc))

    storage_mcm = vol_m3 / 1e6
    if storage_mcm < 0.25 or len(visited) >= max_cells:
        return None
    ratio = vol_m3 / fill_m3
    if ratio < 4.0:
        return None
    # Earthfill screening CAPEX: ~PHP 1,400/m^3 fill + 35% spillway/intake
    capex_m = round((fill_m3 * 1400.0 * 1.35) / 1e6, 1)
    cost_per_m3 = round((capex_m * 1e6) / vol_m3, 1)
    return {
        "dam_height_m": dam_h,
        "crest_elev_m": round(crest_z, 1),
        "crest_length_m": round(crest_len, 0),
        "fill_m3": round(fill_m3, 0),
        "storage_mcm": round(storage_mcm, 2),
        "area_ha": round(area_m2 / 1e4, 1),
        "storage_fill_ratio": round(ratio, 1),
        "capex_m_php": capex_m,
        "cost_per_m3_php": cost_per_m3,
        "axis": [
            [round(mid_lon - 5 * step_deg * px, 5), round(mid_lat - 5 * step_deg * py, 5)],
            [round(mid_lon + 5 * step_deg * px, 5), round(mid_lat + 5 * step_deg * py, 5)],
        ],
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--region", default="negros-occidental")
    args = ap.parse_args()

    ws_dir = REPO_ROOT / "public" / "data" / "_region" / "watershed"
    graph_path = ws_dir / "reach_graph.json"
    grid_meta_path = ws_dir / "grid_meta.json"
    fab_bin_path = ws_dir / "fabdem_90m.bin"
    if not graph_path.exists():
        raise SystemExit(f"Missing {graph_path}: run build_watershed_network.py first")

    graph = json.loads(graph_path.read_text(encoding="utf-8"))
    reaches = graph["reaches"]
    grid_meta = json.loads(grid_meta_path.read_text(encoding="utf-8"))
    fab_grid = np.fromfile(fab_bin_path, dtype="<i2").reshape((grid_meta["height"], grid_meta["width"]))
    ged_grid = np.fromfile(ws_dir / "gedtm30_90m.bin", dtype="<i2").reshape((grid_meta["height"], grid_meta["width"]))

    # Load OSM road nodes for powerhouse road-access distance
    road_pts: list[Point] = []
    roads_path = REPO_ROOT / "data" / "osm" / args.region / "roads.json"
    if roads_path.exists():
        rdata = json.loads(roads_path.read_text(encoding="utf-8"))
        elems = rdata.get("elements", []) if isinstance(rdata, dict) else []
        node_idx = 0
        for el in elems:
            if el.get("type") == "node" and "lon" in el and "lat" in el:
                if node_idx % 8 == 0:
                    road_pts.append(Point(float(el["lon"]), float(el["lat"])))
                node_idx += 1
            elif el.get("geometry"):
                g = el["geometry"]
                pt = g[len(g) // 2]
                if "lon" in pt and "lat" in pt:
                    road_pts.append(Point(float(pt["lon"]), float(pt["lat"])))
    road_tree = STRtree(road_pts) if road_pts else None

    # Load power grid points/lines for hydro grid-tie distance
    grid_geoms = []
    pg_path = REPO_ROOT / "public" / "data" / "_region" / "power_grid.geojson"
    if pg_path.exists():
        pg = json.loads(pg_path.read_text(encoding="utf-8"))
        for f in pg.get("features", []):
            g = f.get("geometry")
            if g:
                grid_geoms.append(shape(g))
    grid_tree = STRtree(grid_geoms) if grid_geoms else None

    # Load remote unelectrified clusters for off-grid micro-hydro matching
    dark_pts: list[tuple[Point, float]] = []
    unel_path = REPO_ROOT / "public" / "data" / "_region" / "unelectrified_clusters.geojson"
    if unel_path.exists():
        unel = json.loads(unel_path.read_text(encoding="utf-8"))
        for f in unel.get("features", []):
            props = f.get("properties") or {}
            if props.get("remote") and (props.get("people_psa") or 0) >= 20:
                g = shape(f["geometry"])
                dark_pts.append((g.centroid, float(props.get("people_psa") or 0)))
    dark_tree = STRtree([p for p, _ in dark_pts]) if dark_pts else None

    # Load LGU/barangay urban demand centers (population >= 3000)
    demand_centers: list[dict] = []
    b_path = REPO_ROOT / "public" / "data" / "_region" / "boundaries.geojson"
    if b_path.exists():
        bfc = json.loads(b_path.read_text(encoding="utf-8"))
        for f in bfc.get("features", []):
            props = f.get("properties") or {}
            if props.get("level") == "barangay" and (props.get("population") or 0) >= 3000:
                lon = props.get("centroid_lon")
                lat = props.get("centroid_lat")
                if lon is not None and lat is not None:
                    demand_centers.append({
                        "name": str(props.get("name") or ""),
                        "lgu": str(props.get("lgu") or ""),
                        "pop": int(props.get("population") or 0),
                        "elev_m": float(props.get("mean_elev_m") or 10.0),
                        "pt": Point(float(lon), float(lat)),
                        "lon": float(lon),
                        "lat": float(lat),
                    })
    demand_tree = STRtree([d["pt"] for d in demand_centers]) if demand_centers else None

    hydro_cands: list[dict] = []
    bulk_cands: list[dict] = []
    impound_cands: list[dict] = []

    for r in reaches:
        mid = r["mid"]
        pt = Point(mid[0], mid[1])

        # 1. Run-of-River Mini / Micro-Hydro
        if r["head_m"] >= 20.0 and r["len_m"] <= 2600.0 and (r["q80"] >= 0.12 or r["q50"] >= 0.35):
            net_head = 0.92 * r["head_m"]
            q_firm = r["q80"] * (1.0 - EFLOW_FRAC)
            q_des = r["q50"] * (1.0 - EFLOW_FRAC)
            firm_kw = ETA_HYDRO * G * q_firm * net_head
            design_kw = ETA_HYDRO * G * q_des * net_head
            if design_kw >= 40.0:
                gwh_yr = design_kw * 0.55 * 8760.0 / 1e6
                grid_km = 15.0
                if grid_tree is not None:
                    idx = grid_tree.nearest(pt)
                    if idx is not None:
                        grid_km = round(grid_geoms[int(idx)].distance(pt) * 111.0, 2)
                dark_km = None
                dark_pop = 0
                if dark_tree is not None:
                    idx = dark_tree.nearest(pt)
                    if idx is not None:
                        dpt, dpop = dark_pts[int(idx)]
                        dkm = haversine_km(mid[0], mid[1], dpt.x, dpt.y)
                        if dkm <= 8.0:
                            dark_km = round(dkm, 2)
                            dark_pop = int(round(dpop))
                capex_m, lcoe = hydro_economics(design_kw, gwh_yr, grid_km)
                hydro_cands.append({
                    "id": f"hydro-{r['id']}",
                    "kind": "hydro",
                    "reach_id": r["id"],
                    "name": r["name"] or f"Reach #{r['id']}",
                    "lgu": r["lgu"] or "",
                    "coord": mid,
                    "tot_km2": r["tot_km2"],
                    "head_m": r["head_m"],
                    "head_diff_m": r["head_diff_m"],
                    "penstock_m": round(r["len_m"], 0),
                    "q50": r["q50"],
                    "q80": r["q80"],
                    "q95": r["q95"],
                    "firm_kw": round(firm_kw, 0),
                    "design_kw": round(design_kw, 0),
                    "gwh_yr": round(gwh_yr, 2),
                    "grid_km": grid_km,
                    "dark_km": dark_km,
                    "dark_pop": dark_pop,
                    "offgrid_fit": dark_km is not None and grid_km > 3.0,
                    "capex_m_php": capex_m,
                    "lcoe_php": lcoe,
                })

        # 2. Bulk Water Intakes
        net_q95 = r["q95"] * (1.0 - EFLOW_FRAC)
        yield_mld = net_q95 * 86.4
        if yield_mld >= 4.0 and r["z1"] >= 5.0 and demand_tree is not None:
            idx = demand_tree.nearest(pt)
            if idx is not None:
                dc = demand_centers[int(idx)]
                pipe_km = round(haversine_km(mid[0], mid[1], dc["lon"], dc["lat"]), 2)
                if pipe_km <= 18.0:
                    gravity = r["z1"] >= dc["elev_m"] + 15.0
                    capex_m, unit_php = bulk_water_economics(yield_mld, pipe_km, gravity)
                    pop_served = int(round(yield_mld * 1e6 / LPCD))
                    bulk_cands.append({
                        "id": f"bulk-{r['id']}",
                        "kind": "bulk_water",
                        "reach_id": r["id"],
                        "name": r["name"] or f"Reach #{r['id']}",
                        "lgu": r["lgu"] or dc["lgu"],
                        "coord": mid,
                        "tot_km2": r["tot_km2"],
                        "elev_m": r["z1"],
                        "q95": r["q95"],
                        "q50": r["q50"],
                        "yield_mld": round(yield_mld, 1),
                        "pop_served": pop_served,
                        "target_name": dc["name"],
                        "pipe_km": pipe_km,
                        "gravity": gravity,
                        "capex_m_php": capex_m,
                        "unit_cost_php": unit_php,
                    })

        # 3. Small Impounding / Reservoir Sites
        if 5.0 <= r["tot_km2"] <= 220.0 and r["z1"] >= 20.0 and r["slope_pct"] <= 8.0:
            imp = screen_impounding_at(fab_grid, grid_meta, r["start"], r["end"])
            if imp is not None:
                impound_cands.append({
                    "id": f"impound-{r['id']}",
                    "kind": "impounding",
                    "reach_id": r["id"],
                    "name": r["name"] or f"Reach #{r['id']}",
                    "lgu": r["lgu"] or "",
                    "coord": mid,
                    "tot_km2": r["tot_km2"],
                    "q50": r["q50"],
                    "q95": r["q95"],
                    "head_diff_m": r["head_diff_m"],
                    **imp,
                })

    # De-duplicate nearby sites on the same river/basin and keep top ranked
    hydro_cands.sort(key=lambda x: (-x["design_kw"], x["lcoe_php"]))
    bulk_cands.sort(key=lambda x: (x["unit_cost_php"], -x["yield_mld"]))
    impound_cands.sort(key=lambda x: (-x["storage_fill_ratio"], -x["storage_mcm"]))

    def thin_spatial(items: list[dict], min_km: float, limit: int) -> list[dict]:
        kept: list[dict] = []
        for it in items:
            lon, lat = it["coord"]
            if any(haversine_km(lon, lat, k["coord"][0], k["coord"][1]) < min_km for k in kept):
                continue
            kept.append(it)
            if len(kept) >= limit:
                break
        return kept

    top_hydro = thin_spatial(hydro_cands, 2.0, 75)
    # Enrich every screened hydro candidate with explicit Weir, Forebay, Penstock, Powerhouse & Road Access
    reach_by_id = {r["id"]: r for r in reaches}
    enriched_hydro: list[dict] = []
    for h in top_hydro:
        rec = reach_by_id.get(h["reach_id"])
        if not rec:
            continue
        q_des = max(0.08, rec["q50"] * (1.0 - EFLOW_FRAC))
        q_firm = max(0.04, rec["q80"] * (1.0 - EFLOW_FRAC))
        lay = compute_hydro_layout(
            fab_grid, ged_grid, grid_meta, rec["start"], rec["end"], q_des, q_firm, h["grid_km"]
        )
        if lay and lay["net_head_m"] >= 10.0 and lay["design_kw"] >= 50:
            h.update(lay)
            ph_pt = Point(lay["powerhouse_coord"][0], lay["powerhouse_coord"][1])
            road_km = None
            if road_tree is not None:
                ridx = road_tree.nearest(ph_pt)
                if ridx is not None:
                    rp = road_pts[int(ridx)]
                    road_km = round(haversine_km(ph_pt.x, ph_pt.y, rp.x, rp.y), 2)
            h["road_km"] = road_km
            enriched_hydro.append(h)

    enriched_hydro.sort(key=lambda x: (-x["design_kw"], x["lcoe_php"]))
    top_hydro = enriched_hydro[:60]
    for h in top_hydro:
        h.setdefault("scheme", "reach")

    # Long-diversion schemes (Bago 3 type): weir, contour headrace of several km, penstock far downstream.
    lgu_polys = []
    if b_path.exists():
        for f in json.loads(b_path.read_text(encoding="utf-8")).get("features", []):
            props = f.get("properties") or {}
            if props.get("level") == "barangay" and props.get("lgu"):
                lgu_polys.append((str(props["lgu"]), shape(f["geometry"])))
    lgu_tree = STRtree([pg for _, pg in lgu_polys]) if lgu_polys else None

    def lgu_at(lon: float, lat: float) -> str:
        if lgu_tree is None:
            return ""
        p = Point(lon, lat)
        for i in lgu_tree.query(p):
            if lgu_polys[int(i)][1].contains(p):
                return lgu_polys[int(i)][0]
        return ""

    schemes, div_grid = hydro_diversion.find_diversion_schemes(inside=lambda lon, lat: bool(lgu_at(lon, lat)))
    diversion: list[dict] = []
    for n, r in enumerate(schemes, start=1):
        s = r["scheme"]
        reach = r["reach"]
        diversion.append({
            "id": f"diversion-{n}",
            "kind": "hydro",
            "reach_id": reach["id"],
            "name": reach.get("name") or f"Reach #{reach['id']}",
            "lgu": lgu_at(*s["weir_coord"]) or reach.get("lgu") or "",
            "coord": s["weir_coord"],
            "dark_km": None,
            "dark_pop": 0,
            "offgrid_fit": False,
            "_bypass_cells": r["bypass_cells"],
            **s,
        })

    known_path = REPO_ROOT / "config" / "water" / "known_projects.json"
    known = json.loads(known_path.read_text(encoding="utf-8"))["projects"] if known_path.exists() else []
    hydro_diversion.annotate_known(diversion + top_hydro, div_grid, known)
    for d in diversion:
        d.pop("_bypass_cells", None)

    out = {
        "meta": {
            "region": args.region,
            "eflow_reserve_pct": int(EFLOW_FRAC * 100),
            "caveat": (
                "Pre-feasibility screening from 30 m FABDEM (CC BY-NC-SA 4.0) + GEDTM-30 cross-check "
                "and ERA5-Land rainfall (2005-2024), calibrated to the Imbang / Maragandang 2 DPWH-BRS "
                "daily Flow Duration Curve (R^2=0.952) and PAGASA La Granja rainfall. Site-specific "
                "stream gauging and geotechnical surveys are still required for detailed engineering."
            ),
        },
        "hydro": top_hydro,
        "diversion": diversion,
        "known_projects": known,
        "bulk_water": thin_spatial(bulk_cands, 2.5, 50),
        "impounding": thin_spatial(impound_cands, 3.0, 40),
    }

    out_path = ws_dir / "candidates.json"
    out_path.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print(
        f"Screened candidates -> {out_path.name}: "
        f"{len(out['hydro'])} hydro, {len(diversion)} diversion, {len(out['bulk_water'])} bulk water, "
        f"{len(out['impounding'])} impounding, {len(known)} known projects"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
