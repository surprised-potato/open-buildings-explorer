#!/usr/bin/env python3
"""2025 election results per barangay for Negros Occidental, from COMELEC's precinct election returns.

Inputs:
  data/sources/comelec-2025-er/extract/NEGROS_OCCIDENTAL/{LGU}/{BARANGAY}/{precinct}.csv
      COMELEC 2025 election returns as CSV (github.com/klescosia/ph-elections2025, data/NIR.tar.gz): one row per
      candidate per clustered precinct, every race on the ballot.
  data/sources/comelec-2025-er/er_info.jsonl (optional)
      The returns' header per precinct (registered voters, voters, turnout), fetched by fetch_comelec_2025_er.py.
  scripts/curated/alliances_2025.json (optional)
      Candidates reported as part of a local alliance that COMELEC does not record (Love Negros), with sources.

Outputs:
  public/data/_region/elections_2025_barangays.json   light: per barangay turnout and each race's leader (the map)
  public/data/{lgu}/election_2025.json                 full: per barangay candidate tallies, per precinct turnout

Native unit: the clustered precinct. Precinct folders sit under their barangay, so a barangay is the exact sum of its
precincts and an LGU the sum of its barangays; build() checks every LGU race against the canvass in
_region/elections.json. Nothing is spread below the barangay.

Run: uv run python -I scripts/build_elections_2025_barangays.py
"""
from __future__ import annotations

import csv
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_elections import party_of  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
SRC = REPO / "data" / "sources" / "comelec-2025-er"
TREE = SRC / "extract" / "NEGROS_OCCIDENTAL"
ER_INFO = SRC / "er_info.jsonl"
ALLIANCES = REPO / "scripts" / "curated" / "alliances_2025.json"
CANVASS = REPO / "public" / "data" / "_region" / "elections.json"
PLACES = REPO / "public" / "data" / "places.json"
DATA = REPO / "public" / "data"
OUT_LIGHT = DATA / "_region" / "elections_2025_barangays.json"
OUT_NAME = "election_2025.json"
SENATOR_TOP = 15
PARTY_LIST_TOP = 10
SINGLE_SEAT = ("governor", "vice-governor", "house", "mayor", "vice-mayor")
MULTI_SEAT = ("board-member", "councilor", "senator", "party-list")


def race_of(contest: str) -> str | None:
    c = contest.upper()
    if c.startswith("SENATOR"):
        return "senator"
    if c.startswith("PARTY LIST"):
        return "party-list"
    if c.startswith("PROVINCIAL VICE-GOVERNOR"):
        return "vice-governor"
    if c.startswith("PROVINCIAL GOVERNOR"):
        return "governor"
    if c.startswith("MEMBER, SANGGUNIANG PANLALAWIGAN"):
        return "board-member"
    if c.startswith("MEMBER, HOUSE OF REPRESENTATIVES"):
        return "house"
    if c.startswith("VICE-MAYOR"):
        return "vice-mayor"
    if c.startswith("MAYOR"):
        return "mayor"
    if c.startswith("MEMBER, SANGGUNIANG BAYAN") or c.startswith("MEMBER, SANGGUNIANG PANLUNGSOD"):
        return "councilor"
    return None


def candidate_of(raw: str, race: str) -> tuple[str, str]:
    """'2. LACSON, BONG (NPC)' -> ('LACSON, BONG', 'NPC'); party-list '3 FPJ PANDAY BAYANIHAN' -> (name, '')."""
    s = re.sub(r"^\s*\d+\.?\s+", "", raw.strip())
    if race == "party-list":
        return s, ""
    m = re.match(r"^(.*?)\s*\(([^()]*)\)\s*$", s)
    if not m:
        return s, "IND"
    party, _ = party_of(m.group(2))
    return m.group(1).strip(), party


def norm(s: str) -> str:
    s = s.lower().replace("ñ", "n").replace("city_of_", "").replace("city of", "")
    s = s.replace("poblacion", "pob").replace("barangay", "").replace("brgy", "")
    return re.sub(r"[^a-z0-9]", "", s)


def lgu_slugs() -> dict[str, str]:
    places = [p["slug"] for p in json.loads(PLACES.read_text(encoding="utf-8"))["places"]]
    out = {}
    for d in sorted(p.name for p in TREE.iterdir() if p.is_dir()):
        out[d] = next(s for s in places if norm(s) == norm(d))
    return out


def barangay_names(slug: str) -> dict[str, str]:
    data = json.loads((DATA / slug / "barangay_analytics.json").read_text(encoding="utf-8"))
    return {norm(b["name"]): b["name"] for b in data["barangays"]}


def load_info() -> dict[str, dict[str, Any]]:
    if not ER_INFO.exists():
        return {}
    out = {}
    for line in ER_INFO.read_text(encoding="utf-8").splitlines():
        if line.strip():
            d = json.loads(line)
            out[str(d["precinctId"])] = d
    return out


def load_alliances() -> dict[tuple[str, str, str], str]:
    """(race, lgu slug or '*', candidate) -> alliance."""
    if not ALLIANCES.exists():
        return {}
    rows = json.loads(ALLIANCES.read_text(encoding="utf-8"))["candidates"]
    return {(r["race"], r.get("lgu") or "*", r["candidate"]): r["alliance"] for r in rows}


def alliance_for(al: dict[tuple[str, str, str], str], race: str, slug: str, name: str) -> str | None:
    return al.get((race, slug, name)) or al.get((race, "*", name))


def build() -> dict[str, Any]:
    slugs = lgu_slugs()
    info = load_info()
    alliances = load_alliances()
    # votes[slug][barangay][race][(name, party)] ; contest totals for winners
    votes: dict = defaultdict(lambda: defaultdict(lambda: defaultdict(Counter)))
    contest_of: dict = defaultdict(dict)  # slug -> race -> contest name (single-seat)
    contest_votes: dict = defaultdict(Counter)  # contest -> (name, party) -> votes
    precincts: dict = defaultdict(list)
    checks: dict[str, Any] = {"unmatched_barangays": [], "location_mismatch": 0, "precincts": 0, "unknown_contests": Counter()}
    for d, slug in slugs.items():
        names = barangay_names(slug)
        for bdir in sorted(p for p in (TREE / d).iterdir() if p.is_dir()):
            brgy = names.get(norm(bdir.name))
            if not brgy:
                checks["unmatched_barangays"].append(f"{slug}/{bdir.name}")
                continue
            for f in sorted(bdir.glob("*.csv")):
                checks["precincts"] += 1
                center = ""
                prec_votes: dict = defaultdict(Counter)  # single-seat race -> (name, party) -> votes, this precinct
                with f.open(encoding="utf-8") as fh:
                    for r in csv.DictReader(fh):
                        center = r["voting_center"]
                        if norm(r["location"].split(",")[-1]) != norm(bdir.name):
                            checks["location_mismatch"] += 1
                        race = race_of(r["contest_name"])
                        if not race:
                            checks["unknown_contests"][r["contest_name"]] += 1
                            continue
                        name, party = candidate_of(r["candidate_name"], race)
                        v = int(float(r["votes"] or 0))
                        votes[slug][brgy][race][(name, party)] += v
                        contest_votes[r["contest_name"]][(name, party)] += v
                        if race in SINGLE_SEAT:
                            contest_of[slug][race] = r["contest_name"]
                            prec_votes[race][(name, party)] += v
                i = info.get(f.stem, {})
                precincts[slug].append({
                    "id": f.stem, "barangay": brgy, "center": center,
                    "cluster": i.get("precinctInCluster"),
                    "registered": i.get("numberOfRegisteredVoters"), "voted": i.get("numberOfActuallyVoters"),
                    # Single-seat races in this clustered precinct: [name, party, votes], most votes first.
                    "r": {race: [[n, p, v] for (n, p), v in cnt.most_common()] for race, cnt in prec_votes.items()},
                })
    checks["unknown_contests"] = dict(checks["unknown_contests"])
    winners = {c: max(cv.items(), key=lambda kv: kv[1])[0] for c, cv in contest_votes.items()}

    # Province-wide top senators and party-list groups (the rest fold into "Others").
    prov = defaultdict(Counter)
    for slug in votes:
        for b in votes[slug].values():
            for race in ("senator", "party-list"):
                prov[race].update(b[race])
    keep = {
        "senator": {k for k, _ in prov["senator"].most_common(SENATOR_TOP)},
        "party-list": {k for k, _ in prov["party-list"].most_common(PARTY_LIST_TOP)},
    }

    def cand_list(slug: str, race: str, cnt: Counter) -> list[list[Any]]:
        out, other = [], 0
        for (name, party), v in sorted(cnt.items(), key=lambda kv: -kv[1]):
            if race in keep and (name, party) not in keep[race]:
                other += v
                continue
            out.append([name, party, alliance_for(alliances, race, slug, name), v])
        if other:
            out.append(["Others", "", None, other])
        return out

    light: dict[str, Any] = {}
    full: dict[str, Any] = {}
    for slug, brgys in votes.items():
        pinfo = defaultdict(lambda: [0, 0, 0, 0])  # registered, voted, precincts, precincts with info
        for p in precincts[slug]:
            t = pinfo[p["barangay"]]
            t[2] += 1
            if p["registered"] is not None:
                t[0] += int(p["registered"])
                t[1] += int(p["voted"])
                t[3] += 1
        fb: dict[str, Any] = {}
        for brgy, races in brgys.items():
            reg, voted, n, n_info = pinfo[brgy]
            complete = n_info == n and n > 0
            entry: dict[str, Any] = {"precincts": n, "registered": reg if complete else None, "voted": voted if complete else None, "r": {}}
            fentry: dict[str, Any] = {"precincts": n, "registered": entry["registered"], "voted": entry["voted"], "races": {}}
            for race, cnt in races.items():
                total = sum(cnt.values())
                cands = cand_list(slug, race, cnt)
                fentry["races"][race] = {"total": total, "c": cands}
                if race in ("senator", "party-list"):
                    continue
                if race in SINGLE_SEAT:
                    top = cands[0]
                    w = winners[contest_of[slug][race]]
                    entry["r"][race] = {"t": total, "l": top, "w": [w[0], w[1], alliance_for(alliances, race, slug, w[0]), cnt.get(w, 0)]}
                else:
                    pv = Counter()
                    for c in cands:
                        pv[c[1]] += c[3]
                    entry["r"][race] = {"t": total, "p": dict(pv.most_common())}
            light[f"{slug}/{brgy}"] = entry
            fb[brgy] = fentry
        full[slug] = {"barangays": fb, "precincts": precincts[slug]}
    checks["precincts_with_turnout"] = sum(1 for ps in precincts.values() for p in ps if p["registered"] is not None)
    checks["alliance_rows"] = len(alliances)
    return {"light": light, "full": full, "checks": checks, "votes": votes}


def canvass_check(votes: dict, canvass: dict) -> list[str]:
    """LGU sums of the barangays vs the canvass, every race with an LGU canvass in 2025."""
    bad = []
    for slug, brgys in votes.items():
        races = canvass["lgus"].get(slug, {}).get("2025", {})
        for race, rec in races.items():
            got = sum(sum(b[race].values()) for b in brgys.values())
            if got != rec["total"]:
                bad.append(f"{slug} {race}: barangays {got} vs canvass {rec['total']}")
    return bad


def main() -> int:
    out = build()
    canvass = json.loads(CANVASS.read_text(encoding="utf-8"))
    bad = canvass_check(out["votes"], canvass)
    out["checks"]["canvass_mismatches"] = bad
    meta = {
        "source": "COMELEC 2025 election returns per clustered precinct (2025electionresults.comelec.gov.ph), as CSV via "
        "github.com/klescosia/ph-elections2025; turnout from each return's header.",
        "note": "Barangay = sum of its clustered precincts. Leaders and winners by votes; 'w' is the race winner "
        "(LGU for mayor and vice mayor, district for the House, province for governor). Alliances other than "
        "COMELEC-filed parties come from news reports (scripts/curated/alliances_2025.json).",
    }
    OUT_LIGHT.write_text(json.dumps({**meta, "checks": out["checks"], "barangays": out["light"]}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    for slug, data in out["full"].items():
        (DATA / slug / OUT_NAME).write_text(json.dumps({**meta, **data}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    c = out["checks"]
    print(f"{len(out['light'])} barangays, {c['precincts']} precincts ({c['precincts_with_turnout']} with turnout); "
          f"unmatched {len(c['unmatched_barangays'])}; location mismatches {c['location_mismatch']}; "
          f"canvass mismatches {len(bad)}; light {OUT_LIGHT.stat().st_size / 1e6:.2f} MB")
    for b in bad[:20]:
        print("  ", b)
    return 0


if __name__ == "__main__":
    sys.exit(main())
