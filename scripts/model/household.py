"""Inputs from NOSEPT 2022 for the travel model: vehicle-ownership segments, school enrolment, special generators.

  * Ownership segments per zone (barangay): shares of households with no vehicle, a motorcycle only, or a car, from
    building_socio.json (scripts/estimate_building_socio.py: LTO 2021 registrations spread by PSA 2018 poverty and
    BIR zonal values). Zones without a match take their LGU's shares.
  * Students per zone: estimated enrolment of the schools in the barangay (facility_capacity.json, from DepEd
    enrolment by LGU in NOSEPT 2022). HBE-basic productions are redistributed across LGUs in proportion to their
    enrolment (province total unchanged); attractions follow the schools.
  * Special generators (config/demand/special_generators.json): airport and passenger ports add home-based-other
    attractions (passengers / 365 x a meeter-greeter factor) at the zone nearest the facility.
"""
from __future__ import annotations

import json
import math
from typing import Any

import numpy as np

from .network import REPO_ROOT, ProvinceNetwork

SEGMENTS = ("none", "moto", "car")
DATA = REPO_ROOT / "public" / "data"
SPECIAL = REPO_ROOT / "config" / "demand" / "special_generators.json"

ASSUMPTIONS = [
    "Household vehicle-ownership segments (no vehicle / motorcycle only / car) per barangay from building_socio.json: LTO 2021 registrations (NOSEPT Tables 12.1-12.3) spread by PSA 2018 poverty (Table 2.3C) and BIR zonal values",
    "Basic-education school trips: productions shared across LGUs by DepEd enrolment (NOSEPT Tables 9.3A-E, age-based where missing); attractions at the schools (facility_capacity.json)",
    "Airport and passenger ports as home-based-other attractions: annual passengers (NOSEPT Tables 12.9, 12.16A) / 365 x meeter-greeter factor (config/demand/special_generators.json)",
]


def _zone_lookup(net: ProvinceNetwork) -> dict[tuple[str, str], int]:
    return {(z.lgu, z.name): z.idx for z in net.zones}


def segment_shares(net: ProvinceNetwork) -> tuple[np.ndarray, dict[str, Any]]:
    """(zones x 3) household shares (none, moto, car), rows summing to 1, plus a coverage note."""
    n = len(net.zones)
    out = np.full((n, 3), np.nan)
    lgu_default: dict[str, np.ndarray] = {}
    look = _zone_lookup(net)
    matched = 0
    for slug in net.places:
        p = DATA / slug / "building_socio.json"
        if not p.exists():
            continue
        meta = json.loads(p.read_text(encoding="utf-8"))
        lg = meta["lgu"]
        lgu_default[slug] = np.array([lg["households_no_vehicle_share"], lg["households_motorcycle_only_share"], lg["households_car_share"]])
        for name, rec in zip(meta["barangays"], meta["perBarangay"]):
            zi = look.get((slug, name))
            if zi is not None and rec:
                out[zi] = [rec["noVehicleShare"], rec["motoShare"], rec["carShare"]]
                matched += 1
    province = np.nanmean(np.array(list(lgu_default.values())), axis=0) if lgu_default else np.array([0.8, 0.12, 0.08])
    for z in net.zones:
        if not np.isfinite(out[z.idx]).all():
            out[z.idx] = lgu_default.get(z.lgu, province)
    out = np.clip(out, 0, None)
    out /= out.sum(1, keepdims=True)
    return out, {"zones_matched": matched, "zones": n}


def zone_students(net: ProvinceNetwork) -> tuple[np.ndarray, dict[str, float]]:
    """Estimated school enrolment per zone and per LGU (0 where no facility file)."""
    stu = np.zeros(len(net.zones))
    per_lgu: dict[str, float] = {}
    look = _zone_lookup(net)
    for slug in net.places:
        p = DATA / slug / "facility_capacity.json"
        if not p.exists():
            continue
        doc = json.loads(p.read_text(encoding="utf-8"))
        per_lgu[slug] = float(sum(v["total"] for v in doc["enrolment_source"].values()))
        placed = 0.0
        for name, rec in doc.get("barangays", {}).items():
            zi = look.get((slug, name))
            if zi is not None:
                stu[zi] += rec.get("students", 0)
                placed += rec.get("students", 0)
        # Schools in barangays without a zone: spread over the LGU's zones by their existing student weight.
        rest = sum(s["total"] for s in doc["schools"].values()) - placed
        if rest > 1:
            zs = [z.idx for z in net.zones if z.lgu == slug and not z.is_campus]
            w = np.array([max(net.zones[i].students, 1.0) for i in zs])
            stu[zs] += rest * w / w.sum()
        # Campus zones hold the enrolment of their schools; it leaves the barangay that facility_capacity counted it in.
        by_name = {z.name: z.idx for z in net.zones if z.lgu == slug and not z.is_campus}
        for z in net.zones:
            if z.lgu == slug and z.is_campus:
                stu[z.idx] = z.students
                pi = by_name.get(z.raw.get("parent"))
                if pi is not None:
                    stu[pi] = max(0.0, stu[pi] - z.students)
    return stu, per_lgu


def special_attractions(net: ProvinceNetwork) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """Daily person trips drawn by each special generator, placed at the nearest zone (zones,), and a report."""
    add = np.zeros(len(net.zones))
    if not SPECIAL.exists():
        return add, []
    from shapely.geometry import Point, shape

    cfg = json.loads(SPECIAL.read_text(encoding="utf-8"))
    factor = float(cfg["meeter_greeter_factor"]["value"])
    lon = np.array([z.lon for z in net.zones])
    lat = np.array([z.lat for z in net.zones])
    look = _zone_lookup(net)
    polys = []
    bnd = DATA / "_region" / "boundaries.geojson"
    if bnd.exists():
        for ft in json.loads(bnd.read_text(encoding="utf-8"))["features"]:
            pr = ft["properties"]
            if pr.get("level") == "barangay" and (pr["lgu"], pr["name"]) in look:
                polys.append((look[(pr["lgu"], pr["name"])], shape(ft["geometry"])))
    rep = []
    for f in cfg["facilities"]:
        pt = Point(f["lon"], f["lat"])
        zi = next((i for i, pg in polys if pg.contains(pt)), None)
        if zi is None:  # barangay without its own zone: nearest zone node
            k = math.cos(math.radians(f["lat"]))
            zi = int(np.argmin(((lon - f["lon"]) * k) ** 2 + (lat - f["lat"]) ** 2))
        daily = f["annual_passengers"] / 365.0 * factor
        add[zi] += daily
        rep.append({"id": f["id"], "zone": f"{net.zones[zi].lgu}:{net.zones[zi].name}", "daily_person_trips": round(daily)})
    return add, rep
