"""Build a place's simulation network, zones and demand (a trafficsim_map "state") without Overpass.

The "hybrid" route of pipeline-plan.md:
  roads, activity POIs, activity buildings  <- OSM, cut from a Geofabrik extract (extract_osm_region.py)
  graph, zone connectors, economy, demand,
  mode calibration                          <- the author's trafficsim_map code (vendor/trafficsim), unchanged
  zones                                     <- our barangay boundaries (PSA-checked, overrides applied)
  zone population                           <- barangay_demographics.json (PSA 2024 POPCEN)
  mode constants, demand parameters         <- Bacolod's calibrated state (the reference), then re-calibrated
                                               so each place's mode shares hit the same targets

Output: build/<place>/trafficsim_state/state.{json,npz}, the format export_trafficsim_network.py reads, and
build/<place>/network_report.json with counts, coverage, calibration and the assumptions used.

Urban public service roads join the graph too (scripts/service_roads.py: untyped or alley, public access,
urban barangay by barangay_typology.json from the previous run; none on a first run without it).

Places with their own `trafficsim_state_dir` in the registry (Bacolod) keep that calibrated state: it is
copied to build/<place>/trafficsim_state with the same service roads spliced in (existing nodes, edge
indices, zones, closures and mode constants unchanged; no recalibration).
Run: uv run python scripts/build_road_network.py --place talisay
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, Place, add_place_argument, current_place, get_place  # noqa: E402

sys.path.insert(0, str(REPO_ROOT / "vendor" / "trafficsim"))
import osm_import  # noqa: E402
from engine import assign as fast_assign  # noqa: E402
from server import economy, store  # noqa: E402
from server.project import Project  # noqa: E402

import campus_zones  # noqa: E402
from names import match_key  # noqa: E402
import lanes as lane_model  # noqa: E402
import service_roads  # noqa: E402

PLACE = current_place()
REGION_OSM = REPO_ROOT / "data" / "osm" / "negros-occidental"
CLIP_MARGIN_DEG = 0.01
CALIBRATION_ROUNDS = 14
POP_SOURCE = "PSA 2020 Census of Population and Housing (via HDX, CC BY)"  # fallback when the file names no source


def reference_state_dir() -> Path:
    ref = get_place("bacolod").trafficsim_state
    if not ref:
        raise SystemExit("The reference place (bacolod) has no trafficsim_state_dir in the registry")
    return ref


# ---------------------------------------------------------------- geometry helpers

def outer_ring(geom: dict) -> list[tuple[float, float]]:
    """GeoJSON Polygon/MultiPolygon -> largest outer ring as [(lat, lon)] (trafficsim's convention)."""
    from shapely.geometry import shape

    g = shape(geom).buffer(0)
    if g.geom_type == "MultiPolygon":
        g = max(g.geoms, key=lambda p: p.area)
    return [(round(y, 7), round(x, 7)) for x, y in list(g.exterior.coords)[:-1]]


def ring_bbox(ring: list[tuple[float, float]], margin: float = 0.0) -> tuple[float, float, float, float]:
    la = [p[0] for p in ring]
    lo = [p[1] for p in ring]
    return min(la) - margin, min(lo) - margin, max(la) + margin, max(lo) + margin


def clip_elements(elements: list[dict], bbox: tuple[float, float, float, float]) -> list[dict]:
    """Keep elements with any point inside bbox (S, W, N, E)."""
    s, w, n, e = bbox
    out = []
    for el in elements:
        if "geometry" in el:
            pts = el["geometry"]
            if any(s <= p["lat"] <= n and w <= p["lon"] <= e for p in pts):
                out.append(el)
        else:
            c = el.get("center") or el
            if s <= c["lat"] <= n and w <= c["lon"] <= e:
                out.append(el)
    return out


def load_elements(name: str, osm_dir: Path) -> list[dict]:
    path = osm_dir / name
    if not path.exists():
        raise SystemExit(f"{path} is missing: run scripts/extract_osm_region.py first")
    return json.loads(path.read_text(encoding="utf-8"))["elements"]


# ---------------------------------------------------------------- calibration (from trafficsim server/app.py)

def calibrate_modes(P: Project, rounds: int = CALIBRATION_ROUNDS) -> dict[str, Any]:
    """Tune mode constants so modelled mode shares match each mode's target (same loop as trafficsim's
    /api/modes/calibrate)."""
    cfg = [dict(c) for c in P.mode_cfg]
    tgt = np.array([max(float(c.get("target", 0)), 1e-4) for c in cfg])
    tgt = tgt / tgt.sum()
    hist: list[float] = []
    sh = tgt
    for _ in range(rounds):
        P.mode_cfg = cfg
        P.modes = economy.mode_objects(cfg, P.b_cost, P.b_dur)
        P.prepare_modes()
        res = fast_assign.assign(P.net, dict(P.modes), dict(P.od), max_iterations=2, gap_tolerance=1.0)
        tot = sum(res.mode_trips.values()) or 1.0
        sh = np.array([res.mode_trips[c["id"]] / tot for c in cfg])
        err = float(np.abs(sh - tgt).max())
        hist.append(round(err, 4))
        if err < 0.01:
            break
        for c, s_, t_ in zip(cfg, sh, tgt):
            c["asc"] = float(c.get("asc", 0)) + 0.8 * math.log(t_ / max(s_, 1e-4))
        base = cfg[0]["asc"]
        for c in cfg:
            c["asc"] = round(c["asc"] - base, 4)
    P.install_modes(cfg)
    return {"error_history": hist, "shares": {c["id"]: round(float(s_), 4) for c, s_ in zip(cfg, sh)},
            "targets": {c["id"]: round(float(t_), 4) for c, t_ in zip(cfg, tgt)}}


# ---------------------------------------------------------------- build

def sim_service_ways(place: Place, osm_dir: Path, clip: tuple[float, float, float, float]) -> list[dict]:
    path = osm_dir / "minor_roads.json"
    if not path.exists():
        return []
    minor = clip_elements(json.loads(path.read_text(encoding="utf-8"))["elements"], clip)
    return service_roads.select(minor, service_roads.urban_areas(place.out_dir))


def apply_lane_capacity(P: Project, place: Place, ways: list[dict]) -> tuple[dict[str, Any], dict[str, Any]]:
    """PKJI lane capacity (scripts/lanes.py) on every edge matched to an OSM way; other edges keep theirs."""
    import numpy as np

    net = P.net
    attrs = lane_model.edge_attributes(net.node_ids, net.src, net.dst, ways, place.out_dir, place.slug,
                                       float(place.population or 0))
    m = attrs["matched"] & np.isfinite(attrs["capacity"])
    before = float(np.nanmean(net.capacity[m])) if m.any() else float("nan")
    net.capacity[m] = attrs["capacity"][m]
    return attrs, {"edges": int(len(m)), "matched": int(m.sum()), "mean_capacity_before": round(before, 1),
                   "mean_capacity_after": round(float(np.mean(net.capacity[m])) if m.any() else float("nan"), 1),
                   "friction_classes": {lane_model.FRICTION[k]: int((attrs["friction"][m] == k).sum()) for k in range(5)},
                   "method": "MKJI 1997 / PKJI 2014 road capacity x width x side friction x city size (scripts/lanes.py)"}


def save_lane_attrs(attrs: dict[str, Any], out: Path) -> None:
    import numpy as np

    out.mkdir(parents=True, exist_ok=True)
    np.savez(out / "edge_lanes.npz", **{k: attrs[k] for k in lane_model.EDGE_FIELDS})


def set_zone_population(zones: list[dict], demographics: dict[str, Any]) -> list[str]:
    """Barangay zones take the census population of barangay_demographics.json; returns zones without one.

    Campus zones are skipped (they hold jobs and students, not residents)."""
    demo = demographics.get("barangays", {})
    year = int(demographics.get("population_year", 2020))
    src = str(demographics.get("source") or POP_SOURCE)
    missing = []
    for z in zones:
        if z.get("kind") == "campus":
            continue
        rec = demo.get(z["name"])
        if rec:
            z.update(pop=int(rec["population"]), pop_year=year, pop_src=src)
        else:
            missing.append(z["name"])
    return missing


def splice_calibrated(place: Place, boundaries: dict, osm_dir: Path, out: Path,
                      demographics: dict[str, Any] | None = None) -> dict[str, Any]:
    """Bacolod: its calibrated state plus the simulated service roads, written to `out`."""
    t0 = time.time()
    city = next(f for f in boundaries["features"] if f["properties"].get("level") == "city")
    clip = ring_bbox(outer_ring(city["geometry"]), CLIP_MARGIN_DEG)
    P = Project()
    if not store.load(P, str(place.trafficsim_state)):
        raise SystemExit(f"Cannot load {place.trafficsim_state}")
    roads = clip_elements(load_elements("roads.json", osm_dir), clip)
    service = sim_service_ways(place, osm_dir, clip)
    rep = service_roads.splice(P, service, roads)
    before = sum(int(z.get("pop") or 0) for z in P.zones)
    no_pop = set_zone_population(P.zones, demographics) if demographics else []
    pop_rep = {"before": before, "after": sum(int(z.get("pop") or 0) for z in P.zones), "without_population": no_pop,
               "year": (demographics or {}).get("population_year")}
    campus_rep = campus_zones.add_to_project(P, place)  # before lane attrs: arrays must line up with the saved edges
    attrs, lane_rep = apply_lane_capacity(P, place, roads + service)
    P.prepare_modes()
    store.save(P, str(out))
    save_lane_attrs(attrs, out)
    return {"place": place.slug, "mode": "calibrated state + service roads", "reference": str(place.trafficsim_state),
            "service_roads": {**rep, "rule": "untyped or alley, public access, urban barangay"},
            "campus_zones": campus_rep,
            "lane_capacity": lane_rep,
            "zone_population": pop_rep,
            "assumptions": ["Mode constants and demand parameters are the calibrated state's; not recalibrated after adding "
                            "service roads or updating zone populations to the current census",
                            f"Service roads: {service_roads.SIM_SERVICE_SPEED_KMH} km/h unless tagged, "
                            "800 veh/h per lane"],
            "seconds": round(time.time() - t0, 1)}


def apply_fixed_jobs(zones: list[dict], barangay_jobs: dict[str, dict[str, float]]) -> dict[str, Any]:
    """Put each barangay's agriculture and fishing jobs on its zone as z['jobs_fixed'] (kept by economy.allocate)."""
    by_name = {match_key(str(z.get("name"))): z for z in zones}
    placed = unplaced = 0.0
    n = 0
    for name, rec in barangay_jobs.items():
        jobs = float(rec.get("agriculture_forestry", 0.0)) + float(rec.get("fishing", 0.0))
        z = by_name.get(match_key(name))
        if z is None:
            unplaced += jobs
            continue
        z["jobs_fixed"] = float(z.get("jobs_fixed") or 0.0) + jobs
        placed += jobs
        n += 1
    return {"placed": placed, "unplaced": unplaced, "zones": n}


def build(place: Place, boundaries: dict, demographics: dict, osm_dir: Path, ref_dir: Path,
          calibrate: bool = True) -> tuple[Project, dict[str, Any]]:
    t0 = time.time()
    report: dict[str, Any] = {"place": place.slug, "assumptions": []}
    ref = json.loads((ref_dir / "state.json").read_text(encoding="utf-8"))

    feats = boundaries["features"]
    city = next(f for f in feats if f["properties"].get("level") == "city")
    city_ring = outer_ring(city["geometry"])
    clip = ring_bbox(city_ring, CLIP_MARGIN_DEG)

    roads = clip_elements(load_elements("roads.json", osm_dir), clip)
    service = sim_service_ways(place, osm_dir, clip)
    report["service_roads"] = {"ways": len(service), "rule": "untyped or alley, public access, urban barangay"}
    roads = roads + service
    P = Project()
    nodes, edges = osm_import.build_graph({"elements": roads}, next(iter(P.modes)), polygon=city_ring, max_edges=None)
    if not edges:
        raise SystemExit(f"No roads inside {place.display_name}")
    P.load_objects(nodes, edges, name=f"{place.name} (OSM, Geofabrik)")
    P.boundary = [list(p) for p in city_ring]
    report["network"] = {"ways_in_clip": len(roads), "nodes": len(nodes), "edges": len(edges)}

    # Zones: one per barangay from our boundaries, population from PSA.
    brgys = sorted((f for f in feats if f["properties"].get("level") == "barangay"), key=lambda f: f["properties"]["name"])
    P.add_zones([{"name": f["properties"]["name"], "polygon": outer_ring(f["geometry"])} for f in brgys])
    missing_pop = set_zone_population(P.zones, demographics)
    report["zones"] = {"count": len(P.zones), "without_population": missing_pop}

    # Economy: trafficsim's activity counts and floor area, from the same OSM extract.
    pois = clip_elements(load_elements("econ_pois.json", osm_dir), clip)
    bldgs = clip_elements(load_elements("econ_buildings.json", osm_dir), clip)
    counts = economy.count_by_zone(pois, P.zones)
    floors = economy.floor_by_zone(bldgs, P.zones)
    for z in P.zones:
        z["poi"] = counts.get(z["id"], {})
        z["floor"] = {k: round(v, 1) for k, v in floors.get(z["id"], {}).items()}
    econ = copy.deepcopy(ref["econ"])
    ref_pop = float(sum(float(z.get("pop") or 0) for z in ref["zones"]))
    pop = float(sum(float(z.get("pop") or 0) for z in P.zones))
    emp_path = place.out_dir / "employment.json"
    emp = json.loads(emp_path.read_text(encoding="utf-8")) if emp_path.exists() else None
    for key in ("jobs_total", "students_total"):
        if key == "jobs_total" and emp is not None:
            sj = emp["lgu"]["sector_jobs"]
            econ[key] = round(sj["industry"] + sj["services"])
            fixed = apply_fixed_jobs(P.zones, emp["barangay_jobs"])
            report["employment"] = {
                "path": emp["path"], "source": emp["source"], "building_jobs": econ[key],
                "fields_and_fishing_jobs": round(fixed["placed"]), "unplaced_fields_jobs": round(fixed["unplaced"]),
                "zones_with_fixed_jobs": fixed["zones"]}
            report["assumptions"].append(
                f"jobs_total = industry + services jobs from employment.json ({emp['path']}, LFS-controlled); "
                "agriculture and fishing jobs sit on their barangay zones as jobs_fixed")
            continue
        per_person = float(ref["econ"][key]) / ref_pop
        econ[key] = round(pop * per_person)
        report["assumptions"].append(
            f"{key} = population x Bacolod's {per_person:.3f} per resident (no LGU-level labour-force or enrolment figure loaded)")
    econ["enabled"] = True
    P.econ = econ
    summary = P.economic_demand()
    report["economy"] = {"pois": len(pois), "activity_buildings": len(bldgs), "jobs_total": econ["jobs_total"],
                         "students_total": econ["students_total"], "population": pop,
                         "trips": round(float(summary.get("trips", 0) or summary.get("total_trips", 0) or 0), 1)}

    # Campus zones (colleges, malls, mills, hospitals, bigger schools): their attractions leave the parent barangay.
    report["campus_zones"] = campus_zones.add_to_project(P, place)
    # Modes: start from Bacolod's calibrated constants, then re-fit to the same target shares.
    P.install_modes(ref["mode_cfg"], ref.get("b_cost"), ref.get("b_dur"))
    # After zones and connectors exist, so the arrays line up with the saved state's edges.
    lane_attrs, report["lane_capacity"] = apply_lane_capacity(P, place, roads)
    report["_lane_attrs"] = lane_attrs
    report["assumptions"].append("Mode constants start from Bacolod's calibrated values; targets are Bacolod's (Cebu survey) shares")
    if calibrate:
        report["calibration"] = calibrate_modes(P)
    report["seconds"] = round(time.time() - t0, 1)
    return P, report


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    ap.add_argument("--osm-dir", type=Path, default=REGION_OSM)
    ap.add_argument("--reference-state", type=Path, default=None)
    ap.add_argument("--out", type=Path, default=REPO_ROOT / "build" / PLACE.slug / "trafficsim_state")
    ap.add_argument("--no-calibrate", action="store_true")
    args = ap.parse_args()

    boundaries = json.loads((PLACE.out_dir / "boundaries.geojson").read_text(encoding="utf-8"))
    demo_path = PLACE.out_dir / "barangay_demographics.json"
    demographics = json.loads(demo_path.read_text(encoding="utf-8")) if demo_path.exists() else {}
    if PLACE.trafficsim_state:
        report = splice_calibrated(PLACE, boundaries, args.osm_dir, args.out, demographics)
        (args.out.parent / "network_report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        r = report["service_roads"]
        print(f"{PLACE.slug}: calibrated state + {r['edges_added']} service-road edges ({r['edges_split']} edges split, "
              f"{r['edges_dropped_unconnected']} unconnected dropped); {r['nodes']} nodes, {r['edges']} edges -> {args.out}")
        return 0
    P, report = build(PLACE, boundaries, demographics, args.osm_dir, args.reference_state or reference_state_dir(),
                      calibrate=not args.no_calibrate)
    store.save(P, str(args.out))
    save_lane_attrs(report.pop("_lane_attrs"), args.out)
    (args.out.parent / "network_report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    cal = report.get("calibration", {})
    print(f"{PLACE.slug}: {report['network']['nodes']} nodes, {report['network']['edges']} edges, "
          f"{report['zones']['count']} zones; calibration error {cal.get('error_history', ['-'])[-1]}; "
          f"{report['seconds']}s -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
