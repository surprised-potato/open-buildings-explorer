#!/usr/bin/env python3
"""Campuses layer: schools, colleges / universities, malls, sugar mills, hospitals.

Stage A (verified): OSM campus / mall / mill outlines -> merged campuses -> the buildings inside each.
Stage B (candidates, only with --candidates; not published): buildings no campus claims are clustered (road-aware single linkage), scored per
category from seeds (POIs, name keywords, building classes) and shape features, then named from the names
of their buildings and POIs (campus_naming.py).

Outputs in public/data/<place>/: campuses.geojson, campus_labels.geojson, campus_members.json
Hand review: overrides/<place>/campuses.json {reject:[id], accept:[id], rename:{id:name}, category:{id:cat},
add:{id:[building ids]}, remove:{id:[building ids]}}.
`--eval` hides the verified campuses, runs Stage B alone and prints recall / naming accuracy.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from shapely import concave_hull
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, mapping, shape
from shapely.ops import polygonize, unary_union
from shapely.strtree import STRtree

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from campus_naming import name_campus, normalise, same_name  # noqa: E402
from place import add_place_argument  # noqa: E402

CATEGORIES = ("school", "higher_ed", "mall", "sugar_mill", "hospital")
NOT_A_MILL = re.compile(r"power|energy|reliability|diesel|electric|solar|utility|biopower|bioenergy|geotherm", re.I)
MILL_NAME = re.compile(r"sugar|milling|\bcentral\b|refinery|distillery|biscom|sonedco|ursumco|hdj|vmc|lopez sugar", re.I)
BRAND_MALL = re.compile(r"\bsm\b|sm city|robinson|ayala|gaisano|citymall|city mall|savemore|\bmall\b|plaza", re.I)
HIGHER_NAME = re.compile(r"universit|college|polytechnic|state univ", re.I)
SCHOOL_NAME = re.compile(r"school|academy|elementary|high school|kindergarten|learning cent|montessori", re.I)
BUILDING_CLASSES = {
    "school": {"school", "kindergarten"},
    "higher_ed": {"university", "college"},
    "mall": {"mall", "retail", "commercial", "supermarket", "department_store"},
    "sugar_mill": {"industrial", "factory", "warehouse", "manufacture"},
    "hospital": {"hospital", "clinic"},
}
# Area limits (m²) for one campus outline of each category.
MAX_AREA = {"industrial": 1_500_000, "school": 500_000, "higher_ed": 1_500_000, "mall": 250_000, "sugar_mill": 1_500_000, "hospital": 300_000}
PITCH_VALUES = {"pitch", "track", "stadium", "sports_centre"}
ARTERIAL_EPS_M = 30.0
MIN_SCORE = 0.5
LAYER_VERSION = 1


# ------------------------------------------------------------------ OSM outlines
def category_of(tags: dict[str, str], industrial_any: bool = False) -> str | None:
    """Campus category of an OSM element, or None. With industrial_any, unnamed industrial outlines come back as "industrial"
    (possible mill sites: kept only where a bagasse power plant confirms them, see seed_mills)."""
    amenity, shop = tags.get("amenity", ""), tags.get("shop", "")
    name = tags.get("name", "")
    if amenity in ("school", "kindergarten"):
        return "school"
    if amenity in ("university", "college"):
        return "higher_ed"
    if amenity == "hospital":
        return "hospital"
    if shop in ("mall", "department_store"):
        return "mall"
    if tags.get("industrial") == "sugar_mill" or (
        (tags.get("man_made") == "works" or tags.get("landuse") == "industrial") and MILL_NAME.search(name)
        and not NOT_A_MILL.search(name)
    ):
        return "sugar_mill"
    if tags.get("landuse") in ("education", "institutional") and name:
        if HIGHER_NAME.search(name):
            return "higher_ed"
        if SCHOOL_NAME.search(name) or tags.get("landuse") == "education":
            return "school"
    if tags.get("landuse") == "education":
        return "school"
    if industrial_any and (tags.get("landuse") == "industrial" or tags.get("man_made") == "works"):
        return "industrial"
    return None


def _coords(pts: list[dict[str, Any]]) -> list[tuple[float, float]]:
    return [(float(p["lon"]), float(p["lat"])) for p in pts if "lon" in p and "lat" in p]


def parse_outlines(elements: list[dict[str, Any]], to_m, coerce, industrial_any: bool = False) -> list[dict[str, Any]]:
    """Campus outlines with id / tags kept (enrich_osm_buildings.parse_osm_compounds drops them)."""
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, Any]] = set()
    for el in elements:
        typ, eid, tags = el.get("type"), el.get("id"), el.get("tags") or {}
        if typ not in ("way", "relation") or eid is None or (typ, eid) in seen:
            continue
        seen.add((typ, eid))
        cat = category_of(tags, industrial_any)
        if cat is None:
            continue
        poly = None
        if typ == "way":
            c = _coords(el.get("geometry") or [])
            if len(c) >= 4 and c[0] == c[-1]:
                poly = coerce(Polygon(c))
        else:
            lines = [LineString(_coords(m.get("geometry") or [])) for m in el.get("members") or []
                     if m.get("type") == "way" and (m.get("role") or "outer") in ("", "outer") and len(m.get("geometry") or []) >= 2]
            rings = list(polygonize(lines)) if lines else []
            poly = coerce(unary_union(rings)) if rings else None
        if poly is None:
            continue
        pm = to_m(poly)
        if pm.area < 25 or pm.area > MAX_AREA[cat]:
            continue
        out.append({"osm_id": f"{typ}/{eid}", "tags": tags, "category": cat, "name": tags.get("name", "").strip(),
                    "poly_m": pm, "generic": "landuse" in tags and "amenity" not in tags and "shop" not in tags})
    return out


def merge_outlines(outlines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Union same-category outlines that touch (within 10 m) and are not named differently."""
    n = len(outlines)
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for cat in {o["category"] for o in outlines}:
        idx = [i for i, o in enumerate(outlines) if o["category"] == cat]
        geoms = [outlines[i]["poly_m"].buffer(5) for i in idx]
        tree = STRtree(geoms)
        for a, g in enumerate(geoms):
            for b in tree.query(g):
                b = int(b)
                if b <= a or not g.intersects(geoms[b]):
                    continue
                na, nb = normalise(outlines[idx[a]]["name"]), normalise(outlines[idx[b]]["name"])
                if na and nb and not same_name(na, nb):
                    continue
                parent[find(idx[a])] = find(idx[b])
    groups: dict[int, list[dict[str, Any]]] = {}
    for i, o in enumerate(outlines):
        groups.setdefault(find(i), []).append(o)
    merged = []
    for members in groups.values():
        members.sort(key=lambda o: (o["generic"], -o["poly_m"].area))
        names = [m["name"] for m in members if m["name"]]
        poly = unary_union([m["poly_m"] for m in members])
        if poly.area > MAX_AREA[members[0]["category"]]:
            continue
        merged.append({"osm_ids": [m["osm_id"] for m in members], "category": members[0]["category"],
                       "name": max(names, key=names.count) if names else "", "poly_m": poly,
                       "generic": all(m["generic"] for m in members),
                       "tags": members[0]["tags"]})
    return merged


# ------------------------------------------------------------------ sugar mills from bagasse power plants
IND_CLASSES = {"industrial", "factory", "warehouse", "manufacture"}
MILL_RADIUS_M = 300.0
PLANTS = SCRIPTS_DIR.parent / "data" / "power" / "sources" / "plants.geojson"
PLANT_REPORT = SCRIPTS_DIR.parent / "data" / "power" / "plants_report.json"


def load_mill_plants(place_slug: str, bbox: tuple[float, float, float, float]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Bagasse cogeneration plants (they sit at sugar mills): (those with a location in this place's bbox, those the DOE list
    names in this municipality but nobody has placed yet). From scripts/build_power_plants.py."""
    located, unlocated = [], []
    if PLANTS.exists():
        w, s_, e, n = bbox
        for f in json.loads(PLANTS.read_text(encoding="utf-8"))["features"]:
            p = f["properties"]
            tech = str(p.get("technology") or "").lower()
            if p.get("plant_source") != "biomass" or "bagasse" not in tech or f["geometry"]["type"] not in ("Point", "Polygon"):
                continue
            c = f["geometry"]["coordinates"] if f["geometry"]["type"] == "Point" else shape(f["geometry"]).representative_point().coords[0]
            if w <= c[0] <= e and s_ <= c[1] <= n:
                located.append({"name": p.get("name", ""), "owner": p.get("owner", ""), "mw": p.get("installed_mw"), "lon": c[0], "lat": c[1]})
    if PLANT_REPORT.exists():
        for r in json.loads(PLANT_REPORT.read_text(encoding="utf-8")).get("needs_placement", []):
            slug = re.sub(r"[^a-z0-9]+", "-", str(r.get("municipality", "")).lower()).strip("-")
            if slug == place_slug and "bagasse" in str(r.get("technology", "")).lower():
                unlocated.append({"name": r["name"], "owner": r.get("owner", ""), "mw": r.get("mw")})
    return located, unlocated


def _mill_name(owner: str, plant: str) -> str:
    return re.sub(r"\s*\([^)]*\)\s*$", "", owner or plant).strip() or plant


def seed_mills(outlines: list[dict[str, Any]], located: list[dict[str, Any]], unlocated: list[dict[str, Any]], to_m: Any,
               geoms_m: list[Any], areas: np.ndarray, bclass: list[str], barrier: Any) -> list[dict[str, Any]]:
    """Confirm or create sugar-mill campuses from bagasse plants. A located plant confirms the industrial outline it sits in or
    within MILL_RADIUS_M of, else the cluster of industrial buildings around it; an unlocated one (DOE names only a municipality)
    confirms the outline whose name or short_name matches its owner. Unconfirmed industrial outlines are dropped."""
    from build_power_plants import name_similarity

    out = [o for o in outlines if o["category"] != "industrial"]
    ind = [o for o in outlines if o["category"] == "industrial"]
    mills = [o for o in out if o["category"] == "sugar_mill"]
    note = lambda pl: f"Bagasse power plant {pl['name']}" + (f" ({pl['mw']:g} MW)" if isinstance(pl.get("mw"), (int, float)) else "")  # noqa: E731

    def confirm(o: dict[str, Any], pl: dict[str, Any], how: str) -> None:
        o.update(category="sugar_mill", source="plant")
        o["evidence"] = [*o.get("evidence", []), f"{note(pl)} {how}"]
        o["name"] = o["name"] or _mill_name(pl["owner"], pl["name"])
        if o not in out:
            out.append(o)

    for pl in located:
        center = to_m(Point(pl["lon"], pl["lat"]))
        zone = center.buffer(MILL_RADIUS_M)
        hits = [o for o in mills + ind if o["poly_m"].intersects(zone)]
        if hits:
            confirm(max(hits, key=lambda o: o["poly_m"].area), pl, "at the site")
            continue
        idx = [i for i in range(len(geoms_m)) if bclass[i] in IND_CLASSES and areas[i] >= 300 and geoms_m[i].distance(center) <= MILL_RADIUS_M]
        groups = [g for g in cluster_buildings(idx, geoms_m, areas, barrier)
                  if len(g) >= 2 or float(areas[g].max()) >= 3000]
        if groups:
            g = min(groups, key=lambda grp: min(geoms_m[i].distance(center) for i in grp))
            foot = unary_union([geoms_m[i] for i in g]).buffer(8)
            hull = (foot if len(g) < 3 else concave_hull(foot, ratio=0.3)).buffer(10)
            o = {"osm_ids": [f"plant/{pl['name']}"], "category": "sugar_mill", "name": _mill_name(pl["owner"], pl["name"]), "poly_m": hull,
                 "generic": False, "tags": {}, "source": "plant", "evidence": [f"{note(pl)} with {len(g)} industrial buildings around it"]}
            out.append(o)
    for pl in unlocated:
        best, best_sim = None, 0.0
        for o in mills + ind:
            t = o.get("tags") or {}
            sim = max([name_similarity(x, y) for x in (pl["owner"], pl["name"]) for y in (o["name"], t.get("short_name", ""), t.get("alt_name", "")) if y], default=0.0)
            if sim > best_sim:
                best, best_sim = o, sim
        if best is not None and best_sim >= 0.5:
            confirm(best, pl, "(site matched by name; the DOE list gives no coordinates)")
    return out


# ------------------------------------------------------------------ buildings
def assign_buildings(campuses: list[dict[str, Any]], geoms_m: list[Any]) -> dict[int, int]:
    """building index -> campus index; centroid inside the 3 m buffered outline or >=50% overlap; smallest outline wins."""
    tree = STRtree(geoms_m)
    owner: dict[int, int] = {}
    for ci in sorted(range(len(campuses)), key=lambda i: campuses[i]["poly_m"].area):
        zone = campuses[ci]["poly_m"].buffer(3)
        for bi in tree.query(zone):
            bi = int(bi)
            if bi in owner:
                continue
            g = geoms_m[bi]
            if zone.contains(g.centroid) or (g.area > 0 and zone.intersection(g).area >= 0.5 * g.area):
                owner[bi] = ci
    return owner


def arterial_barrier(roads_m: list[Any]):
    if not roads_m:
        return None, None
    return STRtree(roads_m), roads_m


def cluster_buildings(idx: list[int], geoms_m: list[Any], areas: np.ndarray, barrier) -> list[list[int]]:
    """Single-linkage clusters of centroids; edges join buildings within ARTERIAL_EPS_M (plus their radii)
    and are cut where the straight line crosses an arterial road."""
    if not idx:
        return []
    pts = np.array([[geoms_m[i].centroid.x, geoms_m[i].centroid.y] for i in idx])
    rad = np.minimum(np.sqrt(areas[idx] / math.pi), 80.0)
    tree = cKDTree(pts)
    pairs = tree.query_pairs(ARTERIAL_EPS_M + 160.0, output_type="ndarray")
    rows, cols = [], []
    road_tree, roads = barrier if barrier else (None, None)
    for a, b in pairs:
        d = float(np.hypot(*(pts[a] - pts[b])))
        if d > ARTERIAL_EPS_M + rad[a] + rad[b]:
            continue
        if road_tree is not None:
            seg = LineString([pts[a], pts[b]])
            if any(roads[int(k)].intersects(seg) for k in road_tree.query(seg)):
                continue
        rows.append(a)
        cols.append(b)
    graph = coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(len(idx), len(idx)))
    _, labels = connected_components(graph, directed=False)
    out: dict[int, list[int]] = {}
    for k, lab in enumerate(labels):
        out.setdefault(int(lab), []).append(idx[k])
    return list(out.values())


def poi_category(tags: dict[str, str]) -> str | None:
    return category_of(tags)


def score_cluster(members: list[int], geoms_m: list[Any], areas: np.ndarray, bclass: list[str], names: list[str],
                  seeds: list[tuple[Point, str, str]], pitches: list[Point]) -> dict[str, Any] | None:
    """Features -> best (category, score). Rule weights from the plan; evidence strings explain the score."""
    foot = unary_union([geoms_m[i] for i in members])
    hull = (foot.buffer(8) if len(members) < 3 else concave_hull(foot.buffer(8), ratio=0.3)).buffer(10)
    if hull.geom_type not in ("Polygon", "MultiPolygon") or hull.area <= 0:
        return None
    a = areas[members]
    open_ratio = max(0.0, 1.0 - float(a.sum()) / hull.area)
    rect = 0
    for i in members:
        g = geoms_m[i]
        mrr = g.minimum_rotated_rectangle
        xs, ys = mrr.exterior.coords.xy
        e1 = math.hypot(xs[1] - xs[0], ys[1] - ys[0])
        e2 = math.hypot(xs[2] - xs[1], ys[2] - ys[1])
        if min(e1, e2) > 0 and max(e1, e2) / min(e1, e2) >= 2.5 and g.area / max(mrr.area, 1e-9) >= 0.85:
            rect += 1
    rect_share = rect / len(members)
    zone = hull.buffer(50)
    has_pitch = any(zone.contains(p) for p in pitches)
    near_seeds = [(cat, nm) for p, cat, nm in seeds if zone.contains(p)]
    resid = sum(1 for i in members if bclass[i] == "residential" and areas[i] < 120) / len(members)
    if resid > 0.6:
        return None
    big = float(a.max())
    best: tuple[float, str, list[str]] = (0.0, "", [])
    for cat in CATEGORIES:
        ev: list[str] = []
        share = sum(1 for i in members if bclass[i] in BUILDING_CLASSES[cat]) / len(members)
        s = 0.0
        generic = cat in ("mall", "sugar_mill")  # their building classes are too common to prove a campus
        if share:
            s += (0.10 if generic else 0.40) * share
            ev.append(f"{share:.0%} of buildings classed {'/'.join(sorted(BUILDING_CLASSES[cat]))}")
        if any(c == cat for c, _ in near_seeds):
            s += 0.30
            ev.append("POI of this category inside")
        txt = " ".join(names[i] for i in members) + " " + " ".join(n for _, n in near_seeds)
        kw = {"school": SCHOOL_NAME, "higher_ed": HIGHER_NAME, "mall": BRAND_MALL, "sugar_mill": MILL_NAME,
              "hospital": re.compile(r"hospital|medical cent", re.I)}[cat]
        has_kw = bool(kw.search(txt))
        if has_kw:
            s += 0.20
            ev.append("name keyword")
        if generic and not has_kw and not any(c == cat for c, _ in near_seeds):
            continue  # needs a POI or a name that says mall / mill
        if cat in ("school", "higher_ed"):
            if 3 <= len(members) <= (60 if cat == "higher_ed" else 40):
                s += 0.15
            if open_ratio > 0.5:
                s += 0.10
                ev.append(f"open space {open_ratio:.0%}")
            if rect_share >= 0.3:
                s += 0.05
                ev.append("classroom-block shapes")
            if has_pitch:
                s += 0.10
                ev.append("sports pitch inside")
        elif cat == "mall":
            if big >= 8000:
                s += 0.20
                ev.append(f"largest building {big:,.0f} m²")
            if open_ratio < 0.4:
                s += 0.05
        elif cat == "sugar_mill":
            if big >= 3000:
                s += 0.20
                ev.append(f"largest shed {big:,.0f} m²")
            if len(members) >= 3:
                s += 0.05
        elif cat == "hospital":
            if len(members) >= 2:
                s += 0.10
        if s > best[0]:
            best = (s, cat, ev)
    score, cat, ev = best
    if score < MIN_SCORE:
        return None
    return {"category": cat, "score": round(min(score, 1.0), 2), "evidence": ev, "hull": hull,
            "features": {"n": len(members), "footprint_m2": round(float(a.sum())), "median_m2": round(float(np.median(a))),
                         "open_ratio": round(open_ratio, 2), "rect_share": round(rect_share, 2), "pitch": has_pitch}}


# ------------------------------------------------------------------ main build
def load_inputs(tmp: Path):
    import enrich_osm_buildings as eob

    ids, geoms_deg, geoms_m, props = eob.load_stitched_buildings(eob.PLACE.pmtiles("buildings"), tmp)
    roads_m = eob.load_roads_by_tier(eob.PLACE.pmtiles("roads"), tmp)
    return eob, ids, geoms_deg, geoms_m, props, roads_m


def build(eob, ids, geoms_deg, geoms_m, props, roads_m, hide_verified: bool = False, with_candidates: bool = False) -> tuple[list[dict[str, Any]], dict[str, list[str]]]:
    out_dir = eob.PLACE.out_dir
    pois_path = out_dir / "building_pois.json"
    bpois = json.loads(pois_path.read_text(encoding="utf-8")) if pois_path.exists() else {}
    n = len(ids)
    areas = np.array([g.area for g in geoms_m])
    bclass = [str(props[i].get("bclass") or "unknown") for i in ids]
    names = [str((bpois.get(i) or {}).get("name") or props[i].get("orig_name") or "") for i in ids]
    to_m = eob.geom_to_meters
    deg_of = {i: g for i, g in zip(ids, geoms_deg)}

    # ---- Stage A
    verified: list[dict[str, Any]] = []
    owner: dict[int, int] = {}
    outlines = merge_outlines(parse_outlines(eob.fetch_osm_compounds(), to_m, eob.coerce_polygonal, industrial_any=True))
    located, unlocated = load_mill_plants(eob.PLACE.slug, eob.PLACE.bbox)
    outlines = seed_mills(outlines, located, unlocated, to_m, geoms_m, areas, bclass, arterial_barrier(roads_m))
    owner = assign_buildings(outlines, geoms_m)
    counts: dict[int, int] = {}
    for ci in owner.values():
        counts[ci] = counts.get(ci, 0) + 1
    keep = [ci for ci, o in enumerate(outlines) if counts.get(ci, 0) >= (2 if o["generic"] else 1)]
    remap = {ci: k for k, ci in enumerate(keep)}
    owner = {bi: remap[ci] for bi, ci in owner.items() if ci in remap}
    outlines = [outlines[ci] for ci in keep]
    print(f"Stage A: {len(outlines)} verified campuses, {len(owner):,} buildings assigned.")

    osm_pois = eob.fetch_osm_pois()
    seeds: list[tuple[Point, str, str]] = []
    pitches: list[Point] = []
    for el in osm_pois:
        tags = el.get("tags") or {}
        c = el if "lat" in el else el.get("center")
        if not c:
            continue
        p = to_m(Point(c["lon"], c["lat"]))
        if tags.get("leisure") in PITCH_VALUES:
            pitches.append(p)
        cat = poi_category(tags)
        if cat:
            seeds.append((p, cat, tags.get("name", "")))

    members_by_campus: dict[int, list[int]] = {}
    for bi, ci in owner.items():
        members_by_campus.setdefault(ci, []).append(bi)
    for ci, o in enumerate(outlines):
        mem = members_by_campus.get(ci, [])
        nm = name_campus([names[i] for i in mem if names[i]],
                         [(s[2], s[1]) for s in seeds if s[2] and o["poly_m"].buffer(50).contains(s[0])], o["category"],
                         osm_name=o["name"], fallback="")
        verified.append({"id": (f"plant:{o['osm_ids'][0].split('/', 1)[1]}" if str(o["osm_ids"][0]).startswith("plant/") else f"osm:{o['osm_ids'][0]}"), "status": "verified", "category": o["category"], "score": 1.0,
                         "osm_ids": o["osm_ids"], "poly_m": o["poly_m"], "members": mem,
                         "source": o.get("source", "osm"),
                         "evidence": (o.get("evidence", []) if str(o["osm_ids"][0]).startswith("plant/")
                                      else [f"OSM {', '.join(o['osm_ids'][:3])}", *o.get("evidence", [])]), **nm})

    # ---- Stage B (auto-detected candidates): off unless asked for; the published layer is OSM-verified campuses only
    pool_owner = {} if hide_verified else owner
    inst_classes = set().union(*BUILDING_CLASSES.values())
    elig = [i for i in range(n) if i not in pool_owner and (bclass[i] in inst_classes or areas[i] >= 600)
            and not (bclass[i] == "residential" and areas[i] < 600)]
    roads_tree = arterial_barrier(roads_m)
    cands: list[dict[str, Any]] = []
    for mem in (cluster_buildings(elig, geoms_m, areas, roads_tree) if with_candidates else []):
        if len(mem) < 3 and float(areas[mem].max()) < 3000:
            continue
        r = score_cluster(mem, geoms_m, areas, bclass, names, seeds, pitches)
        if r is None:
            continue
        zone = r["hull"].buffer(50)
        nm = name_campus([names[i] for i in mem if names[i]], [(s[2], s[1]) for s in seeds if s[2] and zone.contains(s[0])],
                         r["category"], fallback=f"{r['category'].replace('_', ' ').title()} candidate", strict=True)
        cands.append({"id": f"cand:{sorted(ids[i] for i in mem)[0][:8]}", "status": "candidate", "category": r["category"],
                      "score": r["score"], "poly_m": r["hull"], "members": mem, "evidence": r["evidence"],
                      "features": r["features"], **nm})
    if with_candidates:
        print(f"Stage B: {len(cands)} candidates from {len(elig):,} eligible buildings.")

    allc = verified + cands
    member_ids = {c["id"]: [ids[i] for i in c["members"]] for c in allc}
    for c in allc:
        c["n_buildings"] = len(c["members"])
    return allc, member_ids


def apply_overrides(campuses: list[dict[str, Any]], members: dict[str, list[str]], path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return campuses
    ov = json.loads(path.read_text(encoding="utf-8"))
    out = []
    for c in campuses:
        cid = c["id"]
        if cid in set(ov.get("reject", [])):
            members.pop(cid, None)
            continue
        if cid in ov.get("rename", {}):
            c.update(name=ov["rename"][cid], name_source="override", name_confidence="high")
        if cid in ov.get("category", {}):
            c["category"] = ov["category"][cid]
        if cid in set(ov.get("accept", [])):
            c["status"] = "reviewed"
        add, rem = set(ov.get("add", {}).get(cid, [])), set(ov.get("remove", {}).get(cid, []))
        if add or rem:
            members[cid] = sorted((set(members[cid]) | add) - rem)
            c["n_buildings"] = len(members[cid])
        out.append(c)
    return out


def write_outputs(eob, campuses: list[dict[str, Any]], members: dict[str, list[str]]) -> None:
    from shapely.ops import transform

    out_dir = eob.PLACE.out_dir
    inv = lambda x, y: (x / eob.M_PER_DEG_LON, y / eob.M_PER_DEG_LAT)  # noqa: E731
    feats, labels = [], []
    for c in campuses:
        poly = transform(lambda x, y, z=None: (np.asarray(x) / eob.M_PER_DEG_LON, np.asarray(y) / eob.M_PER_DEG_LAT), c["poly_m"])
        props = {k: c[k] for k in ("id", "name", "category", "status", "score", "n_buildings", "name_source", "source",
                                   "name_confidence", "name_alternatives", "evidence") if k in c}
        if "osm_ids" in c:
            props["osm_ids"] = c["osm_ids"]
        if "features" in c:
            props["features"] = c["features"]
        feats.append({"type": "Feature", "properties": props, "geometry": mapping(poly)})
        pt = poly.representative_point()
        labels.append({"type": "Feature", "properties": {"id": c["id"], "name": c["name"], "category": c["category"], "status": c["status"]},
                       "geometry": {"type": "Point", "coordinates": [round(pt.x, 6), round(pt.y, 6)]}})
    dump = lambda p, o: p.write_text(json.dumps(o, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")  # noqa: E731
    dump(out_dir / "campuses.geojson", {"type": "FeatureCollection", "version": LAYER_VERSION, "features": feats})
    dump(out_dir / "campus_labels.geojson", {"type": "FeatureCollection", "features": labels})
    dump(out_dir / "campus_members.json", members)
    by = {}
    for c in campuses:
        by[(c["status"], c["category"])] = by.get((c["status"], c["category"]), 0) + 1
    print(f"Wrote {len(feats)} campuses to {out_dir}:", ", ".join(f"{s}/{k}={v}" for (s, k), v in sorted(by.items())))


def evaluate(eob, ids, geoms_m, props, roads_m, geoms_deg) -> None:
    """Holdout: hide verified outlines from Stage B, then compare candidates with the OSM campuses."""
    allc, _ = build(eob, ids, geoms_deg, geoms_m, props, roads_m, hide_verified=True, with_candidates=True)
    ver = [c for c in allc if c["status"] == "verified" and c["n_buildings"] >= 3]
    cand = [c for c in allc if c["status"] == "candidate"]
    tree = STRtree([c["poly_m"] for c in cand])
    by_cat: dict[str, list[int]] = {}
    name_ok = name_total = 0
    for v in ver:
        best, best_iou = None, 0.0
        for k in tree.query(v["poly_m"]):
            c = cand[int(k)]
            u = v["poly_m"].union(c["poly_m"]).area
            iou = v["poly_m"].intersection(c["poly_m"]).area / u if u else 0.0
            if iou > best_iou:
                best, best_iou = c, iou
        hit = best_iou >= 0.3
        by_cat.setdefault(v["category"], []).append(int(hit))
        if hit and v["name_source"] == "osm":
            name_total += 1
            name_ok += int(same_name(normalise(v["name"]), normalise(best["name"])) or normalise(v["name"]) in normalise(best["name"])
                           or normalise(best["name"]) in normalise(v["name"]))
    print("\n== Holdout evaluation (verified campuses with >=3 buildings) ==")
    for cat, hits in sorted(by_cat.items()):
        print(f"  {cat:<10} recall {sum(hits)}/{len(hits)} = {sum(hits) / len(hits):.0%}")
    tot = [h for hs in by_cat.values() for h in hs]
    if tot:
        print(f"  overall    recall {sum(tot)}/{len(tot)} = {sum(tot) / len(tot):.0%}")
    if name_total:
        print(f"  naming     {name_ok}/{name_total} = {name_ok / name_total:.0%} match the OSM name")
    print(f"  candidates {len(cand)} (check precision by eye in the app)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    add_place_argument(ap)
    ap.add_argument("--eval", action="store_true", help="holdout evaluation; writes nothing")
    ap.add_argument("--candidates", action="store_true", help="also detect and write unverified candidate campuses (off by default)")
    args = ap.parse_args()
    with tempfile.TemporaryDirectory() as t:
        eob, ids, geoms_deg, geoms_m, props, roads_m = load_inputs(Path(t))
        if args.eval:
            evaluate(eob, ids, geoms_m, props, roads_m, geoms_deg)
            return
        campuses, members = build(eob, ids, geoms_deg, geoms_m, props, roads_m, with_candidates=args.candidates)
        campuses = apply_overrides(campuses, members, eob.PLACE.overrides_dir() / "campuses.json")
        write_outputs(eob, campuses, members)


if __name__ == "__main__":
    main()
