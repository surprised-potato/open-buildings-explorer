#!/usr/bin/env python3
"""Estimate enrolment per school and beds per hospital, from NOSEPT 2022 LGU tables and the building POIs.

Schools: every building with an education POI (building_pois.json) is grouped into schools by POI name. A school's
levels come from its name ("Elementary" -> kinder + elementary, "National High School" -> junior + senior high,
"Integrated" -> all, "Senior High" -> senior high, "Kindergarten / Day Care / Child Development" -> kinder; an
unnamed or unclear "School" -> elementary + junior high at 40% weight; colleges, universities, tutoring, review,
language and vocational centres are left out, NOSEPT has no tertiary or non-DepEd enrolment by LGU). Each LGU's DepEd enrolment for a level (NOSEPT Tables 9.3E, 9.3A, 9.3B, 9.3B.1) is
split over its schools that teach that level, weighted by the square root of the school's building floor area
(capped at 4,000 m2).
Where NOSEPT has no usable enrolment for an LGU and level (and for Bacolod, a separate schools division), the
school-age population (PSA 2024 POPCEN age bands) times the median enrolment ratio of the LGUs that do is used, flagged.

Hospitals: the NOSEPT hospital list (Table 8.14, with beds from Table 8.10A for the provincial hospitals) is matched
to hospital POIs by name within the LGU. Beds for matched hospitals without a figure, and for hospital POIs not on
the list, come from typical beds per level (assumed, flagged).

Only buildings inside the LGU count (barangay from the building table, else the barangay polygon containing the
building's centre): the POI file overlaps neighbouring LGUs, and those schools and hospitals belong to their own LGU.

Output: public/data/<lgu>/facility_capacity.json  {schools: {building_id: ...}, hospitals: {...}, barangays: {...}}
        public/data/_region/facility_capacity_summary.json
Run: uv run python -I scripts/estimate_facility_capacity.py
"""
from __future__ import annotations

import json
import math
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from building_tables import MAGIC_BPOP  # noqa: E402
from place import REPO_ROOT  # noqa: E402
from estimate_building_socio import merge_barangay_fields  # noqa: E402

DATA = REPO_ROOT / "public" / "data"
NOSEPT = REPO_ROOT / "config" / "demographics" / "nosept_2022.json"

LEVELS = ("kinder", "elementary", "jhs", "shs")
# Share of PSA age bands that is the official age for each level (single years assumed even within a band).
SCHOOL_AGE = {
    "kinder": lambda a: 0.2 * a["age_0_4"] + 0.1 * a["age_5_14"],
    "elementary": lambda a: 0.6 * a["age_5_14"],
    "jhs": lambda a: 0.3 * a["age_5_14"] + 0.1 * a["age_15_24"],
    "shs": lambda a: 0.2 * a["age_15_24"],
}
TYPICAL_BEDS = {"level 3": 300, "level 2": 100, "level 1": 50, "infirmary/despensary": 15, None: 25}
# Not basic-education schools (DepEd enrolment): tutoring, review and vocational centres, arts and language schools.
NOT_BASIC_ED = re.compile(r"tutor|review|training|vocational|technical|tesda|language|english|51talk|driving|computer|"
                          r"music|dance|swim|arts and learning|skills|call ?center|culinary|beauty|maritime|aviation|nursing|"
                          r"seminar|bible|caregiv|flight|dive|martial|taekwondo|karate", re.I)
UNCLEAR_WEIGHT = 0.4  # a school whose name doesn't say its level counts this much of a named one
MAX_AREA_M2 = 4000.0
NON_HOSPITAL = re.compile(r"pharmac|drug|dental|optic|vision|laborator|diagnostic|imaging|aide|worker|vet|spa|massage|derma", re.I)


def levels_for(name: str, value: str) -> tuple[str, ...]:
    n = f"{name} {value}".lower()
    if NOT_BASIC_ED.search(n):
        return ()
    if re.search(r"college|universit|institute of technology|academy of|seminary", n) and not re.search(r"high|elementary|integrated", n):
        return ()
    if re.search(r"senior high|\bshs\b", n):
        return ("shs",)
    if re.search(r"kinder|preschool|pre-school|day ?care|child development|nursery|learning center for kids", n):
        return ("kinder",)
    if "integrated" in n:
        return LEVELS
    if re.search(r"high school|\bnhs\b|secondary|high_school", n):
        return ("jhs", "shs")
    if re.search(r"elementary|primary|\bes\b|elementary_school|central school", n):
        return ("kinder", "elementary")
    return ("elementary", "jhs", "_unclear")


def read_bpop(path: Path) -> dict[str, int]:
    b = path.read_bytes()
    _m, _v, n, _s = struct.unpack_from("<4I", b, 0)
    ids = np.frombuffer(b, dtype="u1", count=16 * n, offset=16).reshape(n, 16)
    bidx = np.frombuffer(b, dtype="<u2", count=n, offset=16 + 16 * n + 2 * n)
    out = {}
    for i in range(n):
        h = ids[i].tobytes().hex()
        out[f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"] = int(bidx[i])
    return out


def norm_tokens(s: str) -> set[str]:
    s = s.lower().replace("’", "'")
    s = re.sub(r"\b(inc|the|of|and|hospital|district|memorial|medical|center|centre|city|municipal|sr|jr)\b", " ", s)
    return {t for t in re.findall(r"[a-z]{2,}", s)}


def match_score(a: str, b: str) -> float:
    ta, tb = norm_tokens(a), norm_tokens(b)
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def barangay_locator(slug: str, names: list[str], brgy_of: dict[str, int], pois: dict) -> "callable":
    """Return bid -> barangay name, or None for a building outside this LGU.

    building_pois.json covers the LGU's bounding box plus a margin, so it also lists buildings in neighbouring LGUs.
    A building is in the LGU when the building table assigns it a barangay; otherwise its centre is tested against
    this LGU's barangay polygons (buildings left out of the table, such as some school blocks)."""
    from shapely.geometry import Point, shape
    from shapely.strtree import STRtree

    wanted = set(names)
    feats = json.loads((DATA / slug / "boundaries.geojson").read_text())["features"]
    polys = [(f["properties"].get("name"), shape(f["geometry"])) for f in feats if f["properties"].get("name") in wanted]
    tree = STRtree([g for _, g in polys])

    def locate(bid: str) -> str | None:
        bi = brgy_of.get(bid)
        if bi is not None and bi < len(names):
            return names[bi]
        c = (pois.get(bid) or {}).get("center")
        if not c:
            return None
        pt = Point(c[0], c[1])
        for i in tree.query(pt):
            if polys[int(i)][1].covers(pt):
                return polys[int(i)][0]
        return None

    return locate


def school_age(slug: str) -> dict[str, float]:
    p = DATA / slug / "barangay_demographics.json"
    d = json.loads(p.read_text())["barangays"]
    rows = d.values() if isinstance(d, dict) else [r for _, r in d] if d and isinstance(d[0], list) else d
    tot = defaultdict(float)
    for r in rows:
        for k in ("age_0_4", "age_5_14", "age_15_24"):
            tot[k] += r.get(k) or 0
    return {lv: SCHOOL_AGE[lv](tot) for lv in LEVELS}


def facility_barangay_fields(brgys: dict[str, dict], all_names=()) -> dict[str, dict]:
    """Choropleth fields per barangay: school pupils and hospital beds (0 for barangays with neither)."""
    out = {b: {"pupils": 0, "hospital_beds": 0} for b in all_names}
    out.update({b: {"pupils": int(v.get("students", 0)), "hospital_beds": int(v.get("beds", 0))} for b, v in brgys.items()})
    return out


def main() -> int:
    src = json.loads(NOSEPT.read_text())
    lgus = src["lgus"]

    ages = {s: school_age(s) for s in lgus if (DATA / s / "barangay_demographics.json").exists()}
    ratios = {lv: [lgus[s][f"{lv}_enrolment"] / ages[s][lv] for s in ages if lgus[s].get(f"{lv}_enrolment") and ages[s][lv] > 0] for lv in LEVELS}
    median_ratio = {lv: float(np.median(v)) if v else 1.0 for lv, v in ratios.items()}
    print("median enrolment / school-age ratio:", {k: round(v, 2) for k, v in median_ratio.items()})

    summary = {"median_enrolment_ratio": median_ratio, "lgus": {}, "unmatched_hospitals": []}
    for slug in lgus:
        pois_path = DATA / slug / "building_pois.json"
        bpop_path = DATA / slug / "building_population.bin"
        if not pois_path.exists() or not bpop_path.exists():
            continue
        pois = json.loads(pois_path.read_text())
        brgy_of = read_bpop(bpop_path)
        names = json.loads((DATA / slug / "building_population.json").read_text())["barangays"]
        locate = barangay_locator(slug, names, brgy_of, pois)
        where = {bid: locate(bid) for bid in pois}  # None = outside this LGU (POI file overlaps neighbours)

        # ---- schools: group POI buildings by school name
        schools: dict[str, dict] = {}
        for bid, b in pois.items():
            if where[bid] is None:
                continue
            for p in b.get("pois", []):
                if p.get("category") != "education":
                    continue
                v = (p.get("poi_value") or "").lower()
                if v in ("library", "driving_school", "music_school", "language_school", "tutoring", "specialty_school"):
                    continue
                nm = (p.get("name") or b.get("name") or "").strip()
                lv = levels_for(nm, v)
                if not lv:
                    continue
                key = nm.lower() if nm else f"_unnamed_{bid}"
                s = schools.setdefault(key, {"name": nm or "School (unnamed)", "levels": set(), "buildings": set(), "area": 0.0, "unclear": True})
                s["levels"].update(x for x in lv if x != "_unclear")
                if "_unclear" not in lv:
                    s["unclear"] = False
                if bid not in s["buildings"]:
                    s["buildings"].add(bid)
                    s["area"] += float(b.get("area_m2") or 100.0)
        enrol_src = {}
        for lv in LEVELS:
            total = lgus[slug].get(f"{lv}_enrolment")
            if total:
                enrol_src[lv] = ("nosept", float(total), lgus[slug].get(f"{lv}_school_year"))
            elif slug in ages:
                enrol_src[lv] = ("age-based estimate", ages[slug][lv] * median_ratio[lv], None)
        out_schools = {}
        for lv in LEVELS:
            if lv not in enrol_src:
                continue
            teach = [s for s in schools.values() if lv in s["levels"]]
            if not teach and lv == "kinder":
                teach = [s for s in schools.values() if "elementary" in s["levels"]]
            w = np.array([math.sqrt(min(MAX_AREA_M2, max(50.0, s["area"]))) * (UNCLEAR_WEIGHT if s["unclear"] else 1.0) for s in teach])
            if not len(teach):
                continue
            share = enrol_src[lv][1] * w / w.sum()
            for s, e in zip(teach, share):
                s.setdefault("enrolment", {})[lv] = round(float(e))
        brgy_students: dict[str, float] = defaultdict(float)
        for s in schools.values():
            if not s.get("enrolment"):
                continue
            # put the school on its largest building
            main = max(s["buildings"], key=lambda b: float(pois[b].get("area_m2") or 0))
            tot = sum(s["enrolment"].values())
            brgy = where[main]
            brgy_students[brgy] += tot
            prev = out_schools.get(main)
            if prev:  # two schools on one main building (e.g. elementary and high school sharing a campus): merge
                for lv, e in s["enrolment"].items():
                    prev["enrolment"][lv] = prev["enrolment"].get(lv, 0) + e
                    prev["source"].setdefault(lv, enrol_src[lv][0] + (f" {enrol_src[lv][2]}" if enrol_src[lv][2] else ""))
                prev["total"] += tot
                prev["name"] = f"{prev['name']} / {s['name']}"
                prev["buildings"] = sorted(set(prev["buildings"]) | s["buildings"])
                continue
            out_schools[main] = {
                "name": s["name"],
                "enrolment": s["enrolment"],
                "total": tot,
                "buildings": sorted(s["buildings"]),
                "barangay": brgy,
                "source": {lv: enrol_src[lv][0] + (f" {enrol_src[lv][2]}" if enrol_src[lv][2] else "") for lv in s["enrolment"]},
            }

        # ---- hospitals
        hosp_pois = []
        for bid, b in pois.items():
            if where[bid] is None:
                continue
            for p in b.get("pois", []):
                v = (p.get("poi_value") or "").lower()
                nm = p.get("name") or b.get("name") or ""
                if p.get("category") == "healthcare" and ("hospital" in v or "hospital" in nm.lower() or b.get("bclass") == "hospital") and not NON_HOSPITAL.search(v + " " + nm):
                    hosp_pois.append((bid, nm, float(b.get("area_m2") or 0)))
        listed = [h for h in src["hospitals"] if h["lgu"] == slug]
        out_hosp = {}
        used = set()
        for h in listed:
            best = max(hosp_pois, key=lambda t: match_score(h["name"], t[1]), default=None)
            sc = match_score(h["name"], best[1]) if best else 0.0
            if not best or sc < 0.34:
                summary["unmatched_hospitals"].append({"lgu": slug, "name": h["name"]})
                continue
            used.add(best[0])
            lvl = (h.get("level") or "").lower() or None
            beds = h.get("beds_2021")
            out_hosp[best[0]] = {
                "name": h["name"], "poi_name": best[1], "level": h.get("level"), "ownership": h.get("ownership"),
                "beds": beds if beds else TYPICAL_BEDS.get(lvl, 25),
                "beds_source": "NOSEPT Table 8.10A (2021)" if beds else f"typical for {h.get('level') or 'unclassified'} (assumed)",
                "match_score": round(sc, 2),
            }
        for bid, nm, _a in hosp_pois:
            if bid in used or bid in out_hosp:
                continue
            out_hosp[bid] = {"name": nm or "Hospital", "level": None, "ownership": None, "beds": TYPICAL_BEDS[None],
                             "beds_source": "not in the NOSEPT list; typical beds (assumed)"}
        brgy_beds: dict[str, float] = defaultdict(float)
        for bid, h in out_hosp.items():
            h["barangay"] = where[bid]
            brgy_beds[where[bid]] += h["beds"]

        doc = {
            "source": "NOSEPT 2022 Tables 9.3A/B/B.1/E (DepEd enrolment by LGU), 8.14 and 8.10A (hospitals); OSM / Overture POIs",
            "note": "Enrolment per school and unlisted hospital beds are estimates; LGU enrolment totals follow DepEd where NOSEPT has them.",
            "enrolment_source": {lv: {"kind": k, "total": round(t), "school_year": y} for lv, (k, t, y) in enrol_src.items()},
            "schools": out_schools,
            "hospitals": out_hosp,
            "barangays": {b: {"students": round(brgy_students.get(b, 0)), "beds": round(brgy_beds.get(b, 0))} for b in set(brgy_students) | set(brgy_beds)},
        }
        (DATA / slug / "facility_capacity.json").write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        merge_barangay_fields(DATA / slug, lambda pops: facility_barangay_fields(doc["barangays"], pops))
        summary["lgus"][slug] = {
            "schools": len(out_schools), "students": round(sum(s["total"] for s in out_schools.values())),
            "hospitals_listed": len(listed), "hospitals_matched": sum(1 for h in out_hosp.values() if h.get("match_score")),
            "hospital_buildings": len(out_hosp), "beds": round(sum(h["beds"] for h in out_hosp.values())),
            "enrolment_source": {lv: k for lv, (k, _t, _y) in enrol_src.items()},
        }
    (DATA / "_region" / "facility_capacity_summary.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    tot_s = sum(v["students"] for v in summary["lgus"].values())
    tot_b = sum(v["beds"] for v in summary["lgus"].values())
    matched = sum(v["hospitals_matched"] for v in summary["lgus"].values())
    listed = sum(v["hospitals_listed"] for v in summary["lgus"].values())
    print(f"{tot_s:,} students in {sum(v['schools'] for v in summary['lgus'].values()):,} schools; "
          f"{matched}/{listed} listed hospitals matched; {tot_b:,} beds in {sum(v['hospital_buildings'] for v in summary['lgus'].values())} hospital buildings")
    for u in summary["unmatched_hospitals"]:
        print("  unmatched:", u["lgu"], "|", u["name"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
