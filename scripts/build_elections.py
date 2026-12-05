#!/usr/bin/env python3
"""Election results per LGU for Negros Occidental, 2010-2025, from OpenHalalan's national vote counts.

Input : data/sources/openhalalan/NLE_Vote_Counts_2007-2025.csv.gz
        (https://github.com/RobertRLeung/OpenHalalan, release data-latest). One row per candidate per city or
        municipality: year, province, city, district, position, candidate, party, votes, percentage, rank.
Output: public/data/_region/elections.json

Native unit: the city or municipality (each LGU's board of canvassers). The file has no precinct or barangay
figures, so nothing is put below the LGU. Every race's votes add up across LGUs; what differs is where the sum is
the whole race (docs/data-audit.md): nation (president, VP, senators, party-list: partial counts here), province
(governor, vice governor; Bacolod does not vote), board district (board members), congressional district (House),
LGU (mayor, vice mayor, councilors).

Repairs:
- ranks are recomputed from the votes (the file's 2025 ranks are partly wrong or blank);
- city names are matched to our slugs on province + normalised name, with aliases for old spellings;
- party codes are mapped to one canonical code (LAKAS-CMD -> LAKAS, UNITED NEGROS ALLIANCE -> UNEGA, ...); a
  ticket with the local party UNEGA ("LP/UNEGA") counts under the national party and keeps UNEGA as the local
  partner;
- rows without a city (2013 House and board members per district, 2013 governor) are kept at that level;
- 2007 (3 governor rows) and ARMM/BARMM rows filed under the province are left out and counted in `checks`.

Run: uv run python -I scripts/build_elections.py
"""
from __future__ import annotations

import csv
import gzip
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
SRC = REPO / "data" / "sources" / "openhalalan" / "NLE_Vote_Counts_2007-2025.csv.gz"
OUT = REPO / "public" / "data" / "_region" / "elections.json"
PLACES = REPO / "public" / "data" / "places.json"
PROVINCE = "NEGROS OCCIDENTAL"
YEARS = (2010, 2013, 2016, 2019, 2022, 2025)
PARTY_LIST_TOP = 15

RACES: dict[str, dict[str, Any]] = {
    "president": {"position": "PRESIDENT", "label": "President", "jurisdiction": "nation", "seats": 1},
    "vice-president": {"position": "VICE PRESIDENT", "label": "Vice President", "jurisdiction": "nation", "seats": 1},
    "senator": {"position": "SENATOR", "label": "Senators", "jurisdiction": "nation", "seats": 12},
    "party-list": {"position": "PARTY LIST", "label": "Party-list", "jurisdiction": "nation", "seats": None},
    "governor": {"position": "GOVERNOR", "label": "Governor", "jurisdiction": "province", "seats": 1},
    "vice-governor": {"position": "VICE GOVERNOR", "label": "Vice Governor", "jurisdiction": "province", "seats": 1},
    "board-member": {"position": "PROVINCIAL BOARD MEMBER", "label": "Provincial board members", "jurisdiction": "board-district", "seats": None},
    "house": {"position": "MEMBER, HOUSE OF REPRESENTATIVES", "label": "House representative", "jurisdiction": "district", "seats": 1},
    "mayor": {"position": "MAYOR", "label": "Mayor", "jurisdiction": "lgu", "seats": 1},
    "vice-mayor": {"position": "VICE MAYOR", "label": "Vice mayor", "jurisdiction": "lgu", "seats": 1},
    "councilor": {"position": "COUNCILOR", "label": "Councilors", "jurisdiction": "lgu", "seats": None},
}
RACE_OF_POSITION = {v["position"]: k for k, v in RACES.items()}

CITY_ALIASES = {
    "MOISES PADILLA MAGALLON": "MOISES PADILLA",
    "HINOBA AN ASIA": "HINOBA AN",
    "ENRIQUE B MAGALONA SARAVIA": "ENRIQUE B MAGALONA",
}
# The file's district names -> our congressional districts (src/indicators/groupings.ts).
DISTRICT_IDS = {"LONE": "bacolod-lone", "FIRST": "district-1", "SECOND": "district-2", "THIRD": "district-3",
                "FOURTH": "district-4", "FIFTH": "district-5", "SIXTH": "district-6"}

# Same party under several codes. Only clear cases; anything else keeps its own code.
PARTY_ALIASES = {
    "LAKAS-CMD": "LAKAS",
    "UNITED NEGROS ALLIANCE": "UNEGA",
    "PDP": "PDPLBN",
    "ATON TANDON UTOD NEGROSANON": "ATUN",
    "BAGUMBAYAN": "BAGUMBAYAN-VNP",
    "BGMBYN": "BAGUMBAYAN-VNP",
    "BVNP": "BAGUMBAYAN-VNP",
    "WPP/PMM": "WPP",  # one party, named in English and Filipino
    "": "NOT RECORDED",
}
LOCAL_PARTIES = {"UNEGA", "ATUN"}
# Alliances COMELEC does not record (Love Negros): candidates tagged from cited news reports, 2025 only.
CURATED_ALLIANCES = Path(__file__).resolve().parent / "curated" / "alliances_2025.json"
CURATED_YEAR = "2025"
# Elected seats per council and board district, derived from the 2025 certificates of canvass (fetch_council_seats.py).
COUNCIL_SEATS = Path(__file__).resolve().parent / "curated" / "council_seats_2025.json"


def curated_alliances(path: Path = CURATED_ALLIANCES) -> dict[tuple[str, str, str], str]:
    """(race, lgu slug or '*', candidate) -> alliance."""
    if not path.exists():
        return {}
    rows = json.loads(path.read_text(encoding="utf-8"))["candidates"]
    return {(r["race"], r.get("lgu") or "*", r["candidate"]): r["alliance"] for r in rows}
PARTY_NAMES = {
    "IND": "Independent", "NPC": "Nationalist People's Coalition", "LP": "Liberal Party",
    "PDPLBN": "PDP–Laban", "NP": "Nacionalista Party", "NUP": "National Unity Party", "LAKAS": "Lakas–CMD",
    "PFP": "Partido Federal ng Pilipinas", "UNEGA": "United Negros Alliance", "ATUN": "Aton Tandon Utod Negrosanon",
    "UNA": "United Nationalist Alliance", "PMP": "Pwersa ng Masang Pilipino", "PDDS": "PDDS", "NOT RECORDED": "Not recorded",
}


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^A-Z0-9 ]", " ", s.upper())).strip()


def party_of(code: str) -> tuple[str, str | None]:
    """(canonical national party or IND, local partner or None) from the file's party code."""
    raw = code.strip().upper()
    if raw in PARTY_ALIASES:
        raw = PARTY_ALIASES[raw]
    if "/" in raw:
        a, b = (PARTY_ALIASES.get(p.strip(), p.strip()) for p in raw.split("/", 1))
        if b in LOCAL_PARTIES:
            return a, b
        if a in LOCAL_PARTIES:
            return b, a
        return raw, None
    return raw, None


def slug_index() -> dict[str, str]:
    places = json.loads(PLACES.read_text(encoding="utf-8"))["places"]
    return {norm(p["slug"].replace("-", " ")): p["slug"] for p in places}


def read_rows(path: Path = SRC) -> list[dict[str, str]]:
    with gzip.open(path, "rt", encoding="utf-8", newline="") as fh:
        return [r for r in csv.DictReader(fh) if r["province"].strip().upper() == PROVINCE]


def race_record(cands: list[tuple[str, str, str | None, int]], race: str) -> dict[str, Any]:
    """Candidates sorted by votes (rank = position); party-list folds the tail into one 'Others' entry."""
    merged: dict[tuple[str, str, str | None], int] = defaultdict(int)
    for name, party, local, votes in cands:
        merged[(name, party, local)] += votes
    rows = sorted(merged.items(), key=lambda kv: (-kv[1], kv[0][0]))
    if race == "party-list" and len(rows) > PARTY_LIST_TOP:
        rest = sum(v for _, v in rows[PARTY_LIST_TOP:])
        rows = rows[:PARTY_LIST_TOP] + [(("Others", "", None), rest)]
    total = sum(v for _, v in rows)
    return {"total": total, "c": [[n, p, l, v] for (n, p, l), v in rows]}


def build(rows: list[dict[str, str]]) -> dict[str, Any]:
    slugs = slug_index()
    lgus: dict[str, dict[str, dict[str, list]]] = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    districts: dict[str, dict[str, dict[str, list]]] = defaultdict(lambda: defaultdict(lambda: defaultdict(list)))
    province: dict[str, dict[str, list]] = defaultdict(lambda: defaultdict(list))
    house_members: dict[tuple[str, str], set[str]] = defaultdict(set)
    checks: dict[str, Any] = {"dropped": Counter(), "aliases": Counter(), "unmatched_cities": Counter(),
                              "party_codes": Counter(), "file_share_diff_max": 0.0, "curated_hits": Counter()}
    curated = curated_alliances()
    parties: dict[str, str] = {}
    file_pct: dict[tuple, float] = {}
    for r in rows:
        year = int(r["year"])
        race = RACE_OF_POSITION.get(r["position"].strip().upper())
        if year not in YEARS:
            checks["dropped"][f"year {year}"] += 1
            continue
        if race is None:
            checks["dropped"][r["position"]] += 1
            continue
        try:
            votes = int(float(r["votes"] or 0))
        except ValueError:
            checks["dropped"]["bad votes"] += 1
            continue
        name = (r["candidate_name"] or r["reported_name"]).strip()
        party, local = party_of(r["party"])
        checks["party_codes"][f"{r['party']} -> {party}{'/' + local if local else ''}"] += 1
        parties.setdefault(party, PARTY_NAMES.get(party) or (r["reported_party"] or party).strip())
        if local:
            parties.setdefault(local, PARTY_NAMES.get(local, local))
        cand = (name, party, local, votes)
        city = norm(r["city"])
        y = str(year)
        if not city:
            dist = DISTRICT_IDS.get(norm(r["district"]))
            if race in ("house", "board-member") and dist:
                districts[dist][y][race].append(cand)
            elif race in ("governor", "vice-governor"):
                province[y][race].append(cand)
            else:
                checks["dropped"][f"no city: {race}"] += 1
            continue
        if city in CITY_ALIASES:
            checks["aliases"][f"{city} -> {CITY_ALIASES[city]}"] += 1
            city = CITY_ALIASES[city]
        slug = slugs.get(city)
        if not slug:
            checks["unmatched_cities"][city] += 1
            continue
        if y == CURATED_YEAR and not local:
            tag = curated.get((race, slug, name)) or curated.get((race, "*", name))
            if tag:
                cand = (name, party, tag, votes)
                checks["curated_hits"][f"{race} {name} -> {tag}"] += 1
        lgus[slug][y][race].append(cand)
        if race == "house" and r["district"]:
            house_members[(y, DISTRICT_IDS.get(norm(r["district"]), r["district"]))].add(slug)
        if r["percentage"]:
            try:
                file_pct[(slug, y, race, name)] = float(r["percentage"])
            except ValueError:
                pass

    out_lgus: dict[str, Any] = {}
    for slug, years in lgus.items():
        out_lgus[slug] = {y: {race: race_record(c, race) for race, c in races.items()} for y, races in sorted(years.items())}
    # Shares the file printed vs ours (single-seat races only: multi-seat percentages use another base).
    for (slug, y, race, name), pct in file_pct.items():
        if RACES[race]["seats"] != 1:
            continue
        rec = out_lgus[slug][y][race]
        v = next((c[3] for c in rec["c"] if c[0] == name), None)
        if v is not None and rec["total"] > 0:
            checks["file_share_diff_max"] = max(checks["file_share_diff_max"], abs(100 * v / rec["total"] - pct))
    coverage = {y: sorted(s for s, ys in out_lgus.items() if y in ys and "mayor" in ys[y]) for y in map(str, YEARS)}
    checks["lgus_with_mayor_race"] = {y: len(v) for y, v in coverage.items()}
    checks["lgus_missing_mayor_race"] = {y: sorted(set(slugs.values()) - set(v)) for y, v in coverage.items() if len(v) < len(slugs)}
    checks["house_members"] = {f"{y} {d}": sorted(s) for (y, d), s in sorted(house_members.items())}
    for k in ("dropped", "aliases", "unmatched_cities", "party_codes"):
        checks[k] = dict(checks[k].most_common())
    checks["file_share_diff_max"] = round(checks["file_share_diff_max"], 2)
    return {
        "source": "OpenHalalan national and local election vote counts 2007-2025 (github.com/RobertRLeung/OpenHalalan, "
                  "release data-latest), compiled from COMELEC results",
        "note": "Votes per candidate per city or municipality. Ranks recomputed from votes. National races are this "
                "province's partial counts. 2013 has local races only; its House and board results are district "
                "totals. 2010 lacks some LGUs (see checks.lgus_missing_mayor_race).",
        "years": list(YEARS),
        "races": {k: {kk: v[kk] for kk in ("label", "jurisdiction", "seats")} for k, v in RACES.items()},
        "parties": dict(sorted(parties.items())),
        "localParties": sorted(LOCAL_PARTIES | set(curated_alliances().values())),
        "seats": json.loads(COUNCIL_SEATS.read_text(encoding="utf-8")) if COUNCIL_SEATS.exists() else None,
        "lgus": dict(sorted(out_lgus.items())),
        "districts": {d: {y: {race: race_record(c, race) for race, c in rs.items()} for y, rs in sorted(ys.items())}
                      for d, ys in sorted(districts.items())},
        "province": {y: {race: race_record(c, race) for race, c in rs.items()} for y, rs in sorted(province.items())},
        "checks": checks,
    }


def main() -> int:
    if not SRC.exists():
        print(f"Missing {SRC}: download NLE_Vote_Counts_2007-2025.csv.gz from the OpenHalalan releases", file=sys.stderr)
        return 1
    data = build(read_rows())
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    c = data["checks"]
    print(f"Wrote {OUT.relative_to(REPO)} ({OUT.stat().st_size / 1e6:.1f} MB): {len(data['lgus'])} LGUs")
    print(f"  mayor races per year: {c['lgus_with_mayor_race']}")
    print(f"  missing: {c['lgus_missing_mayor_race']}")
    print(f"  dropped: {c['dropped']}; unmatched cities: {c['unmatched_cities']}; aliases: {c['aliases']}")
    print(f"  largest gap between the file's share and ours (single-seat races): {c['file_share_diff_max']} points")
    return 0


if __name__ == "__main__":
    sys.exit(main())
