#!/usr/bin/env python3
"""Power plants with capacity, fuel and owner: DOE and WRI lists matched to the OSM plants.

Sources
  overrides/_region/power_plants/doe_negros.csv      DOE "List of Existing Power Plants (grid-connected)", Visayas grid,
                                                     31 May 2024 (hand-transcribed Negros rows; installed / dependable MW).
                                                     No coordinates, only barangay / municipality.
  data/power/plants/wri/gppd_v1_3.zip                WRI Global Power Plant Database v1.3 (CC BY 4.0): coordinates and a second
                                                     capacity figure for some plants.
  data/osm/negros-occidental/power.json              the OSM plants (geometry, name, operator) the result is merged into.
  overrides/_region/power_plants/placements.csv      hand placements (id,lon,lat,note) for DOE plants with no OSM or WRI match.
  overrides/_region/power_plants/doe_projects.csv    planned and under-construction projects (own layer, power_projects.geojson).

DOE rows of one owner, municipality and fuel are one site (VMC + VMC expansion, the SACASOL units). A site is matched to an OSM plant
by name, by distance to its WRI or hand-placed coordinates (<= 1.5 km), or, for an unnamed OSM plant, by sharing the LGU and fuel with
no other candidate. Matched OSM plants keep their OSM geometry and id; the result overrides them (build_power_grid.py drop-in tier).

Outputs
  data/power/sources/plants.geojson                  merged plants (drop-in for build_power_grid.py)
  data/power/plants_report.json                      matches, DOE plants that still need a placement, capacity conflicts
  public/data/_region/power_projects.geojson         placed projects (only those with a hand placement)
Run: uv run python scripts/build_power_plants.py
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import math
import re
import sys
import zipfile
from pathlib import Path
from typing import Any

SCRIPTS = Path(__file__).resolve().parent
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from build_power_grid import _geom_centroid, load_osm_power  # noqa: E402

REPO = SCRIPTS.parent
PLANT_DIR = REPO / "overrides" / "_region" / "power_plants"
WRI_ZIP = REPO / "data" / "power" / "plants" / "wri" / "gppd_v1_3.zip"
OSM_POWER = REPO / "data" / "osm" / "negros-occidental" / "power.json"
BOUNDARIES = REPO / "public" / "data" / "_region" / "boundaries.geojson"
OUT_PLANTS = REPO / "data" / "power" / "sources" / "plants.geojson"
OUT_REPORT = REPO / "data" / "power" / "plants_report.json"
OUT_PROJECTS = REPO / "public" / "data" / "_region" / "power_projects.geojson"

MATCH_RADIUS_M = 1500.0
NEGROS_BBOX = (122.3, 9.0, 123.7, 11.2)  # west, south, east, north of Negros island
CONFLICT_SHARE = 0.15  # figures that differ by more than this are listed as a conflict
M_PER_DEG_LAT = 111_320.0
FUEL_ALIASES = {"oil": "diesel", "bagasse": "biomass", "biogas": "biomass", "biofuel": "biomass", "waste": "biomass",
                "natural gas": "gas", "lng": "gas", "bess": "battery", "hydroelectric": "hydro", "photovoltaic": "solar",
                "pv": "solar", "wind turbine": "wind", "coal": "coal", "diesel": "diesel", "gas": "gas", "solar": "solar",
                "hydro": "hydro", "wind": "wind", "geothermal": "geothermal", "biomass": "biomass", "battery": "battery"}
NAME_STOP = {"inc", "corporation", "corp", "company", "co", "power", "plant", "project", "station", "the", "of", "philippines",
             "energy", "ltd", "dpp", "gpp", "hepp", "bess", "cogeneration", "central"}
ROMAN = re.compile(r"^(i|ii|iii|iv|v|vi|[a-d]|\d+[a-z]?)$")
KEEP_UPPER = {"DPP", "GPP", "BESS", "HEPP", "PH2", "II", "III", "SCBI", "SCBP", "VMC", "URC", "CAB", "HPCO", "BISCOM", "I", "A", "B", "C", "D"}


def fuel_of(raw: Any) -> str | None:
    s = str(raw or "").strip().lower()
    return FUEL_ALIASES.get(s, s or None)


def fuels_compatible(a: str | None, b: str | None) -> bool:
    return not a or not b or a == b


def parse_mw(raw: Any) -> float | None:
    """'132.5 MW' -> 132.5; junk such as 'yes' -> None."""
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*(mw|kw|mwp)?\b", str(raw or "").strip().lower())
    if not m or not re.match(r"^\s*\d", str(raw or "")):
        return None
    v = float(m.group(1).replace(",", "."))
    return v / 1000.0 if m.group(2) == "kw" else v


def name_tokens(raw: str) -> set[str]:
    s = str(raw or "").lower().replace("(", " ").replace(")", " ")
    toks = {t for t in re.split(r"[^a-z0-9ñ]+", s) if t and t not in NAME_STOP}
    return toks


def name_similarity(a: str, b: str) -> float:
    ta, tb = name_tokens(a), name_tokens(b)
    if not ta or not tb:
        return 0.0
    inter = len(ta & tb)
    return max(inter / len(ta | tb), inter / min(len(ta), len(tb)) * 0.9)


def display_name(doe_name: str, owner: str) -> str:
    """'URC' -> owner name; 'SOUTH NEGROS BIOPOWER' -> 'South Negros Biopower'; 'CALUMANGAN DPP' keeps DPP and '(SCBI)'."""
    name = doe_name.strip()
    if name.isupper() and len(name) <= 5 and owner:
        return re.sub(r"\s*\([^)]*\)\s*$", "", owner).strip()
    if name.isupper() or name.islower():
        words = []
        for w in name.split():
            core = w.strip("()")
            words.append(w if core.upper() in KEEP_UPPER else w.capitalize() if not w.startswith("(") else w.upper())
        return " ".join(words)
    return name


def metres(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot((lon1 - lon2) * k, lat1 - lat2) * M_PER_DEG_LAT


# ------------------------------------------------------------------ readers
def read_csv(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8", newline="") as fh:
        return [{k: (v or "").strip() for k, v in row.items()} for row in csv.DictReader(fh)]


def read_wri(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    with zipfile.ZipFile(path) as z:
        rows = csv.DictReader(io.TextIOWrapper(z.open("global_power_plant_database.csv"), encoding="utf-8"))
        out = []
        for r in rows:
            if r["country"] != "PHL":
                continue
            out.append({"id": r["gppd_idnr"], "name": r["name"], "fuel": fuel_of(r["primary_fuel"]), "mw": float(r["capacity_mw"] or 0),
                        "lon": float(r["longitude"]), "lat": float(r["latitude"]), "owner": r["owner"], "year": r["commissioning_year"]})
        return out


def read_placements(path: Path) -> dict[str, tuple[float, float]]:
    return {r["id"]: (float(r["lon"]), float(r["lat"])) for r in read_csv(path) if r.get("id") and r.get("lon") and r.get("lat")}


def read_lgu_polygons(path: Path) -> dict[str, Any]:
    from shapely.geometry import shape

    if not path.exists():
        return {}
    feats = json.loads(path.read_text(encoding="utf-8"))["features"]
    return {f["properties"]["lgu"]: shape(f["geometry"]).buffer(0) for f in feats if f["properties"].get("level") == "city"}


def lgu_at(polys: dict[str, Any], lon: float, lat: float) -> str | None:
    from shapely.geometry import Point

    p = Point(lon, lat)
    return next((slug for slug, g in polys.items() if g.contains(p)), None)


# ------------------------------------------------------------------ matching
def group_sites(rows: list[dict[str, str]]) -> list[dict[str, Any]]:
    """DOE rows of one owner, municipality and fuel are one site (units of the same plant)."""
    sites: dict[tuple[str, str, str], dict[str, Any]] = {}
    for r in rows:
        owner_key = " ".join(sorted(name_tokens(re.sub(r"\([^)]*\)", " ", r["owner"])))) or r["name"].lower()
        key = (owner_key, r["municipality"].lower(), fuel_of(r["fuel"]) or "")
        s = sites.setdefault(key, {"rows": [], "fuel": fuel_of(r["fuel"]), "municipality": r["municipality"], "province": r["province"],
                                   "owner": r["owner"]})
        s["rows"].append(r)
    out = []
    for s in sites.values():
        rs = s["rows"]
        biggest = max(rs, key=lambda r: float(r["installed_mw"] or 0))
        s["installed_mw"] = round(sum(float(r["installed_mw"] or 0) for r in rs), 2)
        s["dependable_mw"] = round(sum(float(r["dependable_mw"] or 0) for r in rs), 2)
        s["name"] = display_name(biggest["name"], s["owner"]) if len(rs) == 1 else _site_name(rs, s["owner"])
        s["id"] = rs[0]["id"] if len(rs) == 1 else "doe/" + re.sub(r"[^a-z0-9]+", "-", s["name"].lower()).strip("-")
        s["technology"] = biggest.get("technology", "")
        s["status"] = biggest.get("status", "operational")
        s["source_date"] = biggest.get("source_date", "")
        out.append(s)
    return out


def _site_name(rs: list[dict[str, str]], owner: str) -> str:
    """A shared prefix of the unit names ('SACASOL I - A', 'SACASOL I - B' -> 'SACASOL I'), else the owner."""
    names = [r["name"] for r in rs]
    pre = names[0]
    for n in names[1:]:
        while pre and not n.startswith(pre):
            pre = pre[:-1]
    pre = re.sub(r"[\s\-–&]+$", "", pre).strip()
    pre = re.sub(r"\s+[IVX]*\s*$", lambda m: m.group(0), pre)
    if len(pre) >= 4:
        name = display_name(pre, owner)
        if len(name.split()) == 1:  # "Kabankalan" -> "Kabankalan BESS"
            kind = {"battery": "BESS", "solar": "Solar", "biomass": "Biomass plant"}.get(fuel_of(rs[0]["fuel"]) or "", "plant")
            name = f"{name} {kind}"
        return name
    return re.sub(r"\s*\([^)]*\)\s*$", "", owner).strip()


def match_wri(site: dict[str, Any], wri: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The WRI row that is this site: similar name and compatible fuel, or the same fuel and capacity within 3 percent."""
    best, best_score = None, 0.0
    names = [r["name"] for r in site["rows"]] + [site["name"]]
    for w in wri:
        if not fuels_compatible(site["fuel"], w["fuel"]) or not w["fuel"]:
            continue
        sim = max(name_similarity(n, w["name"]) for n in names)
        mw_close = any(abs(w["mw"] - float(r["installed_mw"] or 0)) <= 0.03 * max(w["mw"], 1.0) for r in site["rows"])
        far = all(abs(w["mw"] - float(r["installed_mw"] or 0)) > 0.5 * max(w["mw"], float(r["installed_mw"] or 0), 1.0) for r in site["rows"])
        score = sim + (0.4 if mw_close and sim > 0.2 else 0.0) - (0.5 if far else 0.0)
        if score > best_score and score >= 0.6:
            best, best_score = w, score
    return best


def osm_candidates(site: dict[str, Any], coords: tuple[float, float] | None, osm: list[dict[str, Any]]) -> list[tuple[float, dict[str, Any], str]]:
    """Every OSM plant this site could be, as (score, plant, how): by name, or by distance to the site's coordinates."""
    out = []
    for o in osm:
        if not fuels_compatible(site["fuel"], o["fuel"]):
            continue
        sim = max([name_similarity(site["name"], o["name"] or ""), name_similarity(site["owner"], o["name"] or ""),
                   name_similarity(site["owner"], o["operator"] or "")])
        dist = metres(coords[0], coords[1], o["lon"], o["lat"]) if coords else None
        if sim >= 0.5 and (dist is None or dist <= 25_000):
            out.append((sim, o, "name"))
        elif dist is not None and dist <= MATCH_RADIUS_M:
            out.append((0.85 - dist / 20_000, o, "distance"))
    return out


def conflicts_for(site: dict[str, Any], wri_row: dict[str, Any] | None, osm_mw: float | None) -> list[str]:
    out = []
    inst = site["installed_mw"]
    if wri_row and inst and abs(wri_row["mw"] - inst) / inst > CONFLICT_SHARE:
        out.append(f"WRI lists {wri_row['mw']:g} MW, DOE {inst:g} MW")
    if osm_mw and inst and abs(osm_mw - inst) / inst > CONFLICT_SHARE:
        out.append(f"OSM lists {osm_mw:g} MW, DOE {inst:g} MW")
    return out


def prepare_osm_plants(feats: list[dict[str, Any]], polys: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for f in feats:
        p = f["properties"]
        if p["kind"] != "plant" or p.get("marker_only"):
            continue
        c = _geom_centroid(f["geometry"]) if f["geometry"]["type"] != "Point" else f["geometry"]["coordinates"][:2]
        if not c:
            continue
        out.append({"id": p["id"], "geometry": f["geometry"], "name": p.get("name") or "", "operator": p.get("operator") or "",
                    "fuel": fuel_of(p.get("plant_source")), "mw": parse_mw(p.get("output_mw")), "lon": c[0], "lat": c[1],
                    "lgu": lgu_at(polys, c[0], c[1]), "props": p})
    return out


def _shared_name_token(site: dict[str, Any], o: dict[str, Any]) -> bool:
    """A distinctive (not numeral) token the OSM plant's name or operator shares with the site's names or owner."""
    mine = set()
    for n in [site["name"], site["owner"], *[r["name"] for r in site["rows"]]]:
        mine |= {t for t in name_tokens(n) if not ROMAN.match(t)}
    theirs = {t for t in name_tokens(o["name"]) | name_tokens(o["operator"]) if not ROMAN.match(t)}
    return bool(mine & theirs)


def merge(doe_rows: list[dict[str, str]], wri: list[dict[str, Any]], osm: list[dict[str, Any]], placements: dict[str, tuple[float, float]],
          polys: dict[str, Any], doe_url: str = "") -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Plants as GeoJSON features (OSM id and geometry kept when matched) and the report."""
    sites = sorted(group_sites(doe_rows), key=lambda s: -s["installed_mw"])
    used: set[str] = set()
    report: dict[str, Any] = {"matched": [], "new_from_coordinates": [], "needs_placement": [], "outside_study_area": [],
                              "conflicts": [], "osm_not_in_doe": []}
    info: dict[str, dict[str, Any]] = {}
    pool: list[tuple[float, str, dict[str, Any], str]] = []
    for site in sites:
        wri_row = match_wri(site, wri)
        placed = next((placements[r["id"]] for r in site["rows"] if r["id"] in placements), None) or placements.get(site["id"])
        coords = placed or ((wri_row["lon"], wri_row["lat"]) if wri_row else None)
        loc_src = "manual" if placed else ("wri" if wri_row else None)
        doe_lgu = _lgu_from_name(site["municipality"], polys)
        site_lgu = lgu_at(polys, *coords) if coords else doe_lgu
        notes: list[str] = []
        if coords and not placed:
            # WRI coordinates are only used where they agree with DOE's municipality (or, for Negros Oriental, fall on the island).
            where = site_lgu if doe_lgu else ("island" if NEGROS_BBOX[0] <= coords[0] <= NEGROS_BBOX[2] and NEGROS_BBOX[1] <= coords[1] <= NEGROS_BBOX[3] else None)
            if (doe_lgu and site_lgu != doe_lgu) or where is None:
                notes.append(f"WRI places it at {coords[1]:.3f}, {coords[0]:.3f} ({site_lgu or 'outside the study area'}), DOE says "
                             f"{site['municipality']}; WRI location ignored")
                coords, loc_src, site_lgu, wri_row = None, None, doe_lgu, None
        info[site["id"]] = {"wri": wri_row, "coords": coords, "loc_src": loc_src, "lgu": site_lgu, "osm": None, "how": "", "notes": notes}
        for score, o, how in osm_candidates(site, coords, osm):
            pool.append((score, site["id"], o, how))
    # Pass 1: best name or distance matches first, each OSM plant and each site used once.
    by_id = {s_["id"]: s_ for s_ in sites}
    for score, sid, o, how in sorted(pool, key=lambda t: -t[0]):
        if info[sid]["osm"] or o["id"] in used:
            continue
        info[sid]["osm"], info[sid]["how"] = o, how
        used.add(o["id"])
    # Pass 2: sites left over against OSM plants left over, in the same LGU and fuel.
    for site in sites:
        i = info[site["id"]]
        if i["osm"] or not i["lgu"]:
            continue
        mates = [x for x in sites if not info[x["id"]]["osm"] and info[x["id"]]["lgu"] == i["lgu"] and x["fuel"] == site["fuel"]]
        cands = [o for o in osm if o["id"] not in used and o["lgu"] == i["lgu"] and fuels_compatible(site["fuel"], o["fuel"]) and o["fuel"]]
        pick, how = None, ""
        if len(mates) == 1 and len(cands) == 1:
            pick, how = cands[0], "lgu"
        else:
            close = [o for o in cands if o["mw"] and abs(o["mw"] - site["installed_mw"]) <= 0.03 * site["installed_mw"]]
            named = [o for o in cands if _shared_name_token(site, o)]
            if len(close) == 1:
                pick, how = close[0], "lgu+capacity"
            elif len(named) == 1:
                pick, how = named[0], "lgu+name"
        if pick:
            i["osm"], i["how"] = pick, how
            used.add(pick["id"])
    feats: list[dict[str, Any]] = []
    for site in sites:
        i = info[site["id"]]
        o, wri_row, coords = i["osm"], i["wri"], i["coords"]
        sources = [{"name": "DOE List of Existing Power Plants, Visayas grid", "date": site["source_date"], "url": doe_url,
                    "installed_mw": site["installed_mw"], "dependable_mw": site["dependable_mw"],
                    "units": [r["name"] for r in site["rows"]]}]
        if wri_row:
            sources.append({"name": "WRI Global Power Plant Database v1.3", "id": wri_row["id"], "installed_mw": wri_row["mw"]})
        conflicts = conflicts_for(site, wri_row, o["mw"] if o else None) + i["notes"]
        props = {"kind": "plant", "name": site["name"], "plant_source": site["fuel"], "output_mw": f"{site['installed_mw']:g} MW",
                 "installed_mw": site["installed_mw"], "dependable_mw": site["dependable_mw"], "owner": site["owner"],
                 "technology": site["technology"], "municipality": site["municipality"], "province": site["province"],
                 "status": site["status"] or "operational", "source": "doe", "confidence": "verified", "sources": sources,
                 "conflicts": conflicts, "units": [r["name"] for r in site["rows"]] if len(site["rows"]) > 1 else None}
        if o:
            geom = o["geometry"]
            props.update(id=o["id"], location_source="osm", match=i["how"], operator=o["operator"] or None, lgu=o["lgu"] or i["lgu"])
            report["matched"].append({"doe": site["name"], "osm": o["id"], "osm_name": o["name"], "how": i["how"]})
        elif coords:
            geom = {"type": "Point", "coordinates": [round(coords[0], 6), round(coords[1], 6)]}
            props.update(id=f"plant/{site['id']}", location_source=i["loc_src"], lgu=i["lgu"])
            report["new_from_coordinates"].append({"doe": site["name"], "source": i["loc_src"]})
        else:
            entry = {"id": site["id"], "name": site["name"], "owner": site["owner"], "fuel": site["fuel"], "mw": site["installed_mw"],
                     "location": "; ".join(sorted({r["location"] for r in site["rows"]})), "municipality": site["municipality"],
                     "units": [r["id"] for r in site["rows"]], "technology": site["technology"]}
            report["outside_study_area" if site["province"] != "Negros Occidental" else "needs_placement"].append(entry)
            continue
        if conflicts:
            report["conflicts"].append({"plant": site["name"], "conflicts": conflicts})
        feats.append({"type": "Feature", "geometry": geom, "properties": {k: v for k, v in props.items() if v not in (None, "", [])}})
    # OSM plants no DOE row matched: keep them, but drop capacity values that are not numbers ("yes").
    for o in osm:
        if o["id"] in used:
            continue
        p = o["props"]
        clean = {k: v for k, v in p.items() if k in ("name", "operator", "plant_source", "status", "kind")}
        mw = parse_mw(p.get("output_mw"))
        if mw:
            clean["output_mw"] = f"{mw:g} MW"
            clean["installed_mw"] = mw
        clean.update(id=o["id"], source="osm", lgu=o["lgu"])
        feats.append({"type": "Feature", "geometry": o["geometry"], "properties": {k: v for k, v in clean.items() if v not in (None, "")}})
        report["osm_not_in_doe"].append({"id": o["id"], "name": o["name"], "fuel": o["fuel"], "lgu": o["lgu"]})
    return feats, report


def _lgu_from_name(municipality: str, polys: dict[str, Any]) -> str | None:
    slug = re.sub(r"[^a-z0-9]+", "-", municipality.lower()).strip("-")
    return slug if slug in polys else None


def projects_geojson(rows: list[dict[str, str]], placements: dict[str, tuple[float, float]], osm_left: list[dict[str, Any]] | None = None,
                     polys: dict[str, Any] | None = None) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """Projects with a hand placement, or (when OSM already maps the unfinished plant) the unmatched OSM plant of the same LGU and fuel
    whose name or operator resembles the developer."""
    feats, unplaced = [], []
    for r in rows:
        loc, how = placements.get(r["id"]), "manual"
        if not loc and osm_left and polys is not None:
            slug = _lgu_from_name(r["municipality"], polys)
            pr = {"name": r["name"], "owner": r["owner"], "rows": [{"name": r["name"]}], "fuel": fuel_of(r["fuel"])}
            cands = [o for o in osm_left if o["lgu"] == slug and o["fuel"] == pr["fuel"] and
                     max(name_similarity(r["owner"], o["name"]), name_similarity(r["owner"], o["operator"])) >= 0.5]
            if len(cands) == 1:
                loc, how = (cands[0]["lon"], cands[0]["lat"]), "osm"
        if not loc:
            unplaced.append({"id": r["id"], "name": r["name"], "municipality": r["municipality"], "mw": r["capacity_mw"]})
            continue
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(loc[0], 6), round(loc[1], 6)]},
                      "properties": {"id": r["id"], "name": r["name"], "fuel": fuel_of(r["fuel"]), "owner": r["owner"],
                                     "capacity_mw": float(r["capacity_mw"] or 0), "municipality": r["municipality"],
                                     "province": r["province"], "status": r["status"], "target_testing": r["target_testing"],
                                     "target_commercial": r["target_commercial"], "remarks": r["remarks"],
                                     "source_date": r["source_date"], "location_source": how}})
    return {"type": "FeatureCollection", "features": feats}, unplaced


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.parse_args()
    polys = read_lgu_polygons(BOUNDARIES)
    osm = prepare_osm_plants(load_osm_power(OSM_POWER), polys)
    doe = read_csv(PLANT_DIR / "doe_negros.csv")
    wri = read_wri(WRI_ZIP)
    placements = read_placements(PLANT_DIR / "placements.csv")
    feats, report = merge(doe, wri, osm, placements, polys,
                          doe_url="https://doe.gov.ph/sites/default/files/pdf/electric_power/02_Visayas%20Grid_31_may_2024.pdf")
    OUT_PLANTS.parent.mkdir(parents=True, exist_ok=True)
    OUT_PLANTS.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")), encoding="utf-8")
    matched_osm = {m["osm"] for m in report["matched"]}
    proj, unplaced = projects_geojson(read_csv(PLANT_DIR / "doe_projects.csv"), placements,
                                      [o for o in osm if o["id"] not in matched_osm], polys)
    report["projects_need_placement"] = unplaced
    OUT_PROJECTS.write_text(json.dumps(proj, separators=(",", ":")), encoding="utf-8")
    OUT_REPORT.write_text(json.dumps(report, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{len(feats)} plants ({len(report['matched'])} DOE sites matched to OSM, {len(report['new_from_coordinates'])} placed from WRI or by hand), "
          f"{len(report['needs_placement'])} DOE sites need a placement, {len(report['outside_study_area'])} outside Negros Occidental, "
          f"{len(report['conflicts'])} capacity conflicts, {len(proj['features'])}/{len(proj['features']) + len(unplaced)} projects placed -> {OUT_PLANTS}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
