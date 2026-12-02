"""Campuses as simulation zones (Phase 2 of the campuses layer).

Significant campuses (colleges / universities, malls, sugar mills, hospitals, and schools with 2,000+ students or
30+ buildings) become zones of their own in a place's simulation state, next to the barangay zones:
  * the polygon is the OSM campus outline; the buildings inside (campus_members.json) belong to the campus zone,
    not to the barangay that surrounds it (export_trafficsim_network.build_zones_and_trees);
  * a campus has no residents: pop = 0, so it produces no trips; it only attracts them;
  * attractions are moved out of the parent barangay, so nothing is counted twice:
      students  enrolment of the schools in the campus (facility_capacity.json, DepEd via NOSEPT 2022)
      jobs      parent's jobs x campus share of the parent's non-residential floor area
      commerce  parent's commerce x campus share of the parent's commercial floor area
    (the model also moves tertiary and regional-service building counts, scripts/model/generation.py).
Zone dicts carry kind="campus", parent, campus_id, category so the model, exporter and app can tell them apart.
"""
from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import Any

from shapely.geometry import Point, Polygon, shape

ALWAYS = {"higher_ed", "mall", "sugar_mill", "hospital"}
MIN_SCHOOL_BUILDINGS = 30
MIN_SCHOOL_STUDENTS = 2000.0  # smaller schools stay inside their barangay: every zone adds route trees to the
# mobility files and the published data must stay under the GitHub Pages limit (scripts/publish_data.py)
MAX_AREA_KM2 = 2.0
MAX_SHARE = 0.9  # campuses never take more than this share of a barangay's jobs or commerce
RESIDENTIAL = {"residential", "apartments", "house", "ancillary", "unknown", "hut", "dormitory"}
COMMERCIAL = {"commercial", "retail", "mall", "supermarket", "department_store", "marketplace", "market", "office"}
SUFFIX = " (campus)"


def floors_of(props: dict[str, Any], estimated: int | None = None) -> float:
    if estimated:
        return float(estimated)
    h = props.get("effective_height")
    try:
        return max(1.0, round(float(h) / 3.2)) if h else 1.0
    except (TypeError, ValueError):
        return 1.0


def outer_ring_latlon(geom: Any) -> list[tuple[float, float]]:
    g = geom.buffer(0)
    if g.geom_type == "MultiPolygon":
        g = max(g.geoms, key=lambda p: p.area)
    return [(round(y, 7), round(x, 7)) for x, y in list(g.exterior.coords)[:-1]]


def significant(category: str, n_buildings: int, students: float) -> bool:
    if category in ALWAYS:
        return True
    return category == "school" and (n_buildings >= MIN_SCHOOL_BUILDINGS or students >= MIN_SCHOOL_STUDENTS)


def unique_names(campuses: list[dict[str, Any]]) -> None:
    """Zone names are the sim's lookup key and campus names repeat: add the OSM id to duplicates."""
    count: dict[str, int] = {}
    for c in campuses:
        count[c["name"]] = count.get(c["name"], 0) + 1
    for c in campuses:
        tail = str(c["id"]).split("/")[-1]
        c["zone_name"] = (f"{c['name']} #{tail}" if count[c["name"]] > 1 else c["name"]) + SUFFIX


def load_buildings(place: Any) -> dict[str, dict[str, Any]]:
    """GERS id -> {geom (deg), area_m2, bclass, floors} from the place's buildings tiles."""
    import enrich_osm_buildings as eob
    from building_tables import floors_by_id

    floors_est = floors_by_id(place.out_dir / "building_floors.bin")
    with tempfile.TemporaryDirectory() as t:
        ids, geoms_deg, geoms_m, props = eob.load_stitched_buildings(place.pmtiles("buildings"), Path(t))
    out = {}
    for i, gd, gm in zip(ids, geoms_deg, geoms_m):
        p = props.get(i, {})
        out[i] = {"pt": gd.representative_point(), "area": float(gm.area), "bclass": str(p.get("bclass") or "unknown").lower(),
                  "floors": floors_of(p, floors_est.get(i))}
    return out


def plan(zones: list[dict[str, Any]], place: Any, buildings: dict[str, dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """The campus zones to add to `zones` (barangay zones), with parents and attraction shares. Nothing is modified."""
    cpath = place.out_dir / "campuses.geojson"
    mpath = place.out_dir / "campus_members.json"
    if not cpath.exists() or not mpath.exists():
        return []
    feats = json.loads(cpath.read_text(encoding="utf-8"))["features"]
    members = json.loads(mpath.read_text(encoding="utf-8"))
    buildings = buildings if buildings is not None else load_buildings(place)
    fac = _facility_schools(place)

    brgy = [(z, Polygon([(p[1], p[0]) for p in z["polygon"]]).buffer(0)) for z in zones if z.get("kind") != "campus"]
    cand: list[dict[str, Any]] = []
    for f in feats:
        p = f["properties"]
        if p.get("status") not in ("verified", "reviewed"):
            continue
        mem = [m for m in members.get(p["id"], []) if m in buildings]
        if not mem:
            continue
        foot = sum(buildings[m]["area"] for m in mem)
        stu = sum(s_["total"] for s_ in fac.values() if set(s_.get("buildings") or ()) & set(mem))
        if not significant(p["category"], len(mem), stu):
            continue
        geom = shape(f["geometry"])
        if geom.is_empty or geom.area * 111.32 * 111.32 > MAX_AREA_KM2:  # deg^2 -> km^2, rough
            continue
        cand.append({"id": p["id"], "name": p.get("name") or p["category"].replace("_", " ").title(), "category": p["category"],
                     "members": mem, "geom": geom, "footprint_m2": foot})
    unique_names(cand)

    # Parent barangay: the one holding the campus's buildings (majority), else the outline's centroid.
    gfa_all: dict[str, float] = {}
    com_all: dict[str, float] = {}
    for zi, (z, pg) in enumerate(brgy):
        gfa_all[z["id"]] = com_all[z["id"]] = 0.0
    bt = [(i, b) for i, b in buildings.items()]
    from shapely.strtree import STRtree

    tree = STRtree([pg for _, pg in brgy])
    parent_of_bldg: dict[str, int] = {}
    for bid, b in bt:
        hit = tree.query(b["pt"], predicate="within")
        if len(hit):
            zi = int(hit[0])
            parent_of_bldg[bid] = zi
            zid = brgy[zi][0]["id"]
            if b["bclass"] not in RESIDENTIAL:
                g = b["area"] * b["floors"]
                gfa_all[zid] += g
                if b["bclass"] in COMMERCIAL:
                    com_all[zid] += g
    out: list[dict[str, Any]] = []
    for c in cand:
        votes: dict[int, int] = {}
        for m in c["members"]:
            zi = parent_of_bldg.get(m)
            if zi is not None:
                votes[zi] = votes.get(zi, 0) + 1
        if votes:
            zi = max(votes, key=votes.get)  # type: ignore[arg-type]
        else:
            cp = c["geom"].representative_point()
            zi = min(range(len(brgy)), key=lambda k: brgy[k][1].centroid.distance(cp))
        pz = brgy[zi][0]
        gfa = sum(buildings[m]["area"] * buildings[m]["floors"] for m in c["members"] if buildings[m]["bclass"] not in RESIDENTIAL)
        com = sum(buildings[m]["area"] * buildings[m]["floors"] for m in c["members"] if buildings[m]["bclass"] in COMMERCIAL)
        students = sum(s["total"] for s in fac.values() if set(s.get("buildings") or ()) & set(c["members"]))
        out.append({**c, "parent": pz["name"], "parent_id": pz["id"], "students": float(students),
                    "gfa_share": gfa / gfa_all[pz["id"]] if gfa_all[pz["id"]] > 0 else 0.0,
                    "com_share": com / com_all[pz["id"]] if com_all[pz["id"]] > 0 else 0.0,
                    "polygon": outer_ring_latlon(c["geom"])})
    # A barangay never gives away more than MAX_SHARE of its jobs / commerce.
    for key in ("gfa_share", "com_share"):
        tot: dict[str, float] = {}
        for c in out:
            tot[c["parent_id"]] = tot.get(c["parent_id"], 0.0) + c[key]
        for c in out:
            if tot[c["parent_id"]] > MAX_SHARE:
                c[key] *= MAX_SHARE / tot[c["parent_id"]]
    return out


def _facility_schools(place: Any) -> dict[str, dict[str, Any]]:
    p = place.out_dir / "facility_capacity.json"
    return json.loads(p.read_text(encoding="utf-8")).get("schools", {}) if p.exists() else {}


def add_to_project(P: Any, place: Any, buildings: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    """Append campus zones (zone node + connectors, via Project.add_zones) and move attractions off their parents."""
    infos = plan(P.zones, place, buildings)
    if not infos:
        return {"campus_zones": 0}
    by_id = {z["id"]: z for z in P.zones}
    n0 = len(P.zones)
    P.add_zones([{"name": c["zone_name"], "polygon": c["polygon"]} for c in infos])
    moved = {"jobs": 0.0, "commerce": 0.0, "students": 0.0}
    for z, c in zip(P.zones[n0:], infos):
        par = by_id[c["parent_id"]]
        # Fields and fishing jobs (jobs_fixed) stay with the barangay; a campus takes a share of building jobs only.
        jobs = max(float(par.get("jobs") or 0.0) - float(par.get("jobs_fixed") or 0.0), 0.0) * c["gfa_share"]
        com = float(par.get("commerce") or 0.0) * c["com_share"]
        stu = float(c["students"])  # DepEd enrolment (the model's own scale); the parent's state value loses the same
        z.update(pop=0, jobs=round(jobs, 2), commerce=round(com, 2), students=round(stu, 2), poi={}, floor={},
                 kind="campus", parent=c["parent"], campus_id=c["id"], category=c["category"], n_buildings=len(c["members"]))
        par["jobs"] = round(float(par.get("jobs") or 0.0) - jobs, 2)
        par["commerce"] = round(float(par.get("commerce") or 0.0) - com, 2)
        par["students"] = round(max(0.0, float(par.get("students") or 0.0) - stu), 2)
        for k, v in (("jobs", jobs), ("commerce", com), ("students", stu)):
            moved[k] += v
    cats: dict[str, int] = {}
    for c in infos:
        cats[c["category"]] = cats.get(c["category"], 0) + 1
    return {"campus_zones": len(infos), "by_category": cats, "moved": {k: round(v) for k, v in moved.items()}}
