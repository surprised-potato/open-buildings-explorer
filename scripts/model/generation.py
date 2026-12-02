"""Trip generation: productions and attractions per zone and purpose, for every barangay in the province.

Productions (person trips per day), from PSA 2024 POPCEN age bands x JICA Metro Cebu HIS 2014 trip rates by age
(Table 1.5.5, the same rates as scripts/build_barangay_demand.py):
  * NHB (neither end at home) is 9.3% of all trips: Metro Cebu Table 1.5.6 has 4.87 M trips to non-home
    destinations and 4.04 M trips to home; the 0.83 M difference are trips between two non-home places.
  * The rest are home-based and modelled as production-attraction pairs (out and back = 2 trips). Their
    purposes follow the age-to-purpose matrix of build_barangay_demand.py, scaled so the province matches
    Cebu's non-home destinations: work 2.28 M, school 1.72 M, business + private 0.87 M.
  * HBE is split into basic (ages 5-17) and tertiary (18-24, at a 35% tertiary participation rate).
Attractions:
  HBW          jobs (economy model: labour force x work weights of buildings and POIs)
  HBE-basic    students (enrolment spread over schools), minus the tertiary share
  HBE-tertiary colleges and universities (OSM / Overture POIs) in the zone
  HBO          60% commerce index, 25% regional services (hospitals, government, malls, hotels), 15% population
  NHB          jobs + commerce (produced and attracted at non-home ends)
Each purpose's attractions are scaled to its productions over the province (P = A).
"""
from __future__ import annotations

import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from . import household as H
from .network import ProvinceNetwork, REPO_ROOT

SCRIPTS = Path(__file__).resolve().parents[1]
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
from build_barangay_demand import PURPOSE_MATRIX, TRIP_RATES  # noqa: E402

PURPOSES = ("hbw", "hbe_basic", "hbe_tertiary", "hbo", "nhb")
HOME_BASED = ("hbw", "hbe_basic", "hbe_tertiary", "hbo")
NHB_SHARE = 0.093
CEBU_NONHOME = {"hbw": 2_283_965, "hbe": 1_715_121, "hbo": 293_743 + 576_726}  # Metro Cebu HIS 2014, Table 1.5.6
TERTIARY_PARTICIPATION = 0.35
BASIC_SHARE_15_24 = 0.3  # ages 15-17 of the 15-24 band
TERTIARY_CLASSES = ("university", "college")
REGIONAL_CLASSES = ("hospital", "healthcare", "government", "civic", "hotel", "retail", "commercial")
ASSUMPTIONS = [
    "Trip rates by age: JICA Metro Cebu HIS 2014 Table 1.5.5 (transferred; no Negros survey)",
    "NHB = 9.3% of trips, from Metro Cebu trips to non-home destinations minus trips to home (Table 1.5.6)",
    "Home-based purpose split by age assumed (build_barangay_demand.py), scaled to Cebu's 47/35/18 work/school/other",
    "Tertiary participation 35% of ages 18-24; ages 15-17 counted as basic education",
    "HBO attraction = 60% commerce index, 25% regional services (hospitals, government, malls, hotels), 15% population",
    *H.ASSUMPTIONS[1:],
]


@dataclass
class Generation:
    P: dict[str, np.ndarray]  # PA pairs (home-based) or one-way trips (NHB) per zone
    A: dict[str, np.ndarray]
    trips_per_person: float
    totals: dict[str, float] = field(default_factory=dict)
    report: dict[str, Any] = field(default_factory=dict)


def _zone_pois(net: ProvinceNetwork) -> tuple[np.ndarray, np.ndarray]:
    """Counts of tertiary-education and regional-service buildings per zone (by zone outline)."""
    from shapely.geometry import Point, Polygon
    from shapely.strtree import STRtree

    tert = np.zeros(len(net.zones))
    reg = np.zeros(len(net.zones))
    by_lgu: dict[str, list[Any]] = {}
    for z in net.zones:
        by_lgu.setdefault(z.lgu, []).append(z)
    for slug, zs in by_lgu.items():
        sp = REPO_ROOT / "build" / slug / "trafficsim_state" / "state.json"
        pp = REPO_ROOT / "public" / "data" / slug / "building_pois.json"
        if not sp.exists() or not pp.exists():
            continue
        polys, idx = [], []
        by_name = {z.name: z.idx for z in zs}
        # Campus zones own their member buildings; the barangay polygons below only count the rest.
        mp = REPO_ROOT / "public" / "data" / slug / "campus_members.json"
        cm = json.loads(mp.read_text(encoding="utf-8")) if mp.exists() else {}
        member_zone = {b: z.idx for z in zs if z.is_campus for b in cm.get(z.raw.get("campus_id"), [])}
        for zr in json.loads(sp.read_text(encoding="utf-8"))["zones"]:
            if zr.get("kind") != "campus" and zr.get("polygon") and len(zr["polygon"]) >= 3 and zr["name"] in by_name:
                polys.append(Polygon([(p[1], p[0]) for p in zr["polygon"]]).buffer(0))
                idx.append(by_name[zr["name"]])
        if not polys:
            continue
        tree = STRtree(polys)
        for r in json.loads(pp.read_text(encoding="utf-8")).values():
            c, b = r.get("center"), r.get("bclass")
            if not c or b not in TERTIARY_CLASSES + REGIONAL_CLASSES:
                continue
            hit = tree.query(Point(c[0], c[1]), predicate="within")
            zi = member_zone.get(r.get("id"))
            if zi is None and len(hit):
                zi = idx[int(hit[0])]
            if zi is not None:
                if b in TERTIARY_CLASSES:
                    tert[zi] += 1
                else:
                    reg[zi] += 1
    return tert, reg


def _bands(net: ProvinceNetwork) -> list[dict[str, float]]:
    out = []
    cache: dict[str, dict[str, Any]] = {}
    for z in net.zones:
        if z.lgu not in cache:
            p = REPO_ROOT / "public" / "data" / z.lgu / "barangay_demographics.json"
            cache[z.lgu] = json.loads(p.read_text(encoding="utf-8"))["barangays"] if p.exists() else {}
        rec = cache[z.lgu].get(z.name)
        if rec and rec.get("banded_total"):
            k = z.pop / max(float(rec["banded_total"]), 1.0)
            out.append({b: float(rec.get(b, 0)) * k for b in TRIP_RATES})
        else:  # no age bands: provincial average structure
            out.append({"age_0_4": 0.1 * z.pop, "age_5_14": 0.2 * z.pop, "age_15_24": 0.18 * z.pop,
                        "age_25_59": 0.43 * z.pop, "age_60_plus": 0.09 * z.pop})
    return out


def _norm(a: np.ndarray) -> np.ndarray:
    s = float(a.sum())
    return a / s if s > 0 else np.full(len(a), 1.0 / max(len(a), 1))


def build(net: ProvinceNetwork) -> Generation:
    n = len(net.zones)
    bands = _bands(net)
    raw = {p: np.zeros(n) for p in ("hbw", "hbe_basic", "hbe_tertiary", "hbo")}
    total_trips = np.zeros(n)
    for i, b in enumerate(bands):
        for band, rate in TRIP_RATES.items():
            trips = b.get(band, 0.0) * rate
            total_trips[i] += trips
            m = PURPOSE_MATRIX[band]
            raw["hbw"][i] += trips * m["hbw"]
            raw["hbo"][i] += trips * m["hbo"]
            if band == "age_15_24":
                basic = BASIC_SHARE_15_24
                tert = (1 - BASIC_SHARE_15_24) * TERTIARY_PARTICIPATION
                raw["hbe_basic"][i] += trips * m["hbe"] * basic / (basic + tert)
                raw["hbe_tertiary"][i] += trips * m["hbe"] * tert / (basic + tert)
            else:
                raw["hbe_basic"][i] += trips * m["hbe"]
    # Scale home-based purposes to Cebu's non-home destination shares, within the home-based trip total.
    hb_total = float(total_trips.sum()) * (1 - NHB_SHARE)
    cebu = sum(CEBU_NONHOME.values())
    target = {"hbw": CEBU_NONHOME["hbw"] / cebu, "hbe": CEBU_NONHOME["hbe"] / cebu, "hbo": CEBU_NONHOME["hbo"] / cebu}
    hbe_raw = raw["hbe_basic"].sum() + raw["hbe_tertiary"].sum()
    scale = {"hbw": target["hbw"] * hb_total / raw["hbw"].sum(), "hbo": target["hbo"] * hb_total / raw["hbo"].sum(),
             "hbe_basic": target["hbe"] * hb_total / hbe_raw, "hbe_tertiary": target["hbe"] * hb_total / hbe_raw}
    P = {p: raw[p] * scale[p] / 2.0 for p in HOME_BASED}  # trips -> PA pairs
    nhb_trips = float(total_trips.sum()) * NHB_SHARE

    # School trips follow DepEd enrolment (NOSEPT 2022): productions shared across LGUs by enrolment, province
    # total unchanged; attractions at the schools.
    report: dict[str, Any] = {}
    stu_zone, stu_lgu = H.zone_students(net)
    lgu_of = np.array([z.lgu for z in net.zones])
    if stu_lgu:
        tot_p = float(P["hbe_basic"].sum())
        tot_e = sum(stu_lgu.values())
        for slug, e in stu_lgu.items():
            m = lgu_of == slug
            cur = float(P["hbe_basic"][m].sum())
            if cur > 0:
                P["hbe_basic"][m] *= (tot_p * e / tot_e) / cur
        P["hbe_basic"] *= tot_p / float(P["hbe_basic"].sum())
        report["hbe_basic_lgu_enrolment"] = {k: round(v) for k, v in stu_lgu.items()}

    jobs = np.array([z.jobs for z in net.zones])
    students = stu_zone if stu_zone.sum() > 0 else np.array([z.students for z in net.zones])
    commerce = np.array([z.commerce for z in net.zones])
    pop = np.array([z.pop for z in net.zones])
    tert, reg = _zone_pois(net)
    att = {
        "hbw": _norm(jobs),
        "hbe_basic": _norm(np.maximum(students, 0)),
        "hbe_tertiary": _norm(tert) if tert.sum() > 0 else _norm(students),
        "hbo": 0.6 * _norm(commerce) + 0.25 * _norm(reg) + 0.15 * _norm(pop),
        "nhb": 0.5 * _norm(jobs) + 0.5 * _norm(commerce),
    }
    P["nhb"] = att["nhb"] * nhb_trips
    A = {p: att[p] * float(P[p].sum()) for p in PURPOSES}
    # Airport and passenger ports: extra home-based-other attractions (pairs = daily trips / 2); productions grow
    # in proportion everywhere so P = A.
    special, special_rep = H.special_attractions(net)
    if special.sum() > 0:
        pairs = special / 2.0
        A["hbo"] = A["hbo"] + pairs
        P["hbo"] = P["hbo"] * (float(A["hbo"].sum()) / float(P["hbo"].sum()))
        report["special_generators"] = special_rep
    return Generation(P=P, A=A, trips_per_person=float(total_trips.sum() / max(pop.sum(), 1.0)),
                      totals={p: round(float(P[p].sum())) for p in PURPOSES}, report=report)
