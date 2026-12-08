#!/usr/bin/env python3
"""Parse the BIR RDO 77 (Bacolod City) zonal value workbook into per-barangay land-value stats.

Input : data/bir_zonal/RDO77_Bacolod_DO058-2023.xls (BIR, Department Order 058-2023, eff. 2023-11-01)
Output: public/data/bacolod/bir_zonal_values.json

The workbook holds one block per barangay: a "BARANGAY : <name>" header followed by rows of
(street, vicinity, classification, value PHP/sqm). Continuation rows leave the street blank.
Run with `uv run python -I scripts/parse_bir_zonal_values.py` (the input file is untrusted data).
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import add_place_argument, current_place  # noqa: E402

PLACE = current_place()

REPO_ROOT = Path(__file__).resolve().parents[1]
BIR = PLACE.setting("bir") or {}
DEFAULT_XLS = REPO_ROOT / BIR.get("xls", f"data/bir_zonal/{PLACE.slug}.xls")
DEFAULT_BOUNDARIES = PLACE.out_dir / "boundaries.geojson"
DEFAULT_OUT = PLACE.out_dir / "bir_zonal_values.json"
DEFAULT_ANALYTICS = PLACE.out_dir / "barangay_analytics.json"
SHEET_MARKER = BIR.get("sheet_marker", "")  # sheet name contains the Department Order number
TARGET_CITY = BIR.get("target_city", PLACE.display_name.lower())

# Classification code -> land-use group
GROUPS: dict[str, str] = {
    "RR": "residential",
    "RC": "residential",
    "CR": "commercial",
    "CC": "commercial",
    "I": "industrial",
    "GP": "general_purpose",
    "X": "institutional",
    "GL": "government",
    "APD": "other",
    "PS": "other",
    "CL": "other",
}


def classification_group(code: str) -> str | None:
    c = re.sub(r"[^A-Za-z0-9]", "", code).upper()
    if not c:
        return None
    if c in GROUPS:
        return GROUPS[c]
    if re.fullmatch(r"A\d{1,2}", c) or c == "A":
        return "agricultural"
    return None


def normalize_barangay(name: str) -> str:
    """'Barangay 1 Zone 1' -> 'barangay 1'; punctuation/case-insensitive key."""
    s = name.strip().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    s = re.sub(r"\bzone\s*\d+\b", " ", s)
    s = re.sub(r"\bbrgy\.?\b", "barangay", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    # 'barangay alangilan' -> 'alangilan' (numbered barangays keep the prefix: 'barangay 1')
    return re.sub(r"^barangay\s+(?=[a-z])", "", s)


def zone_aware_key(name: str) -> str:
    """Barangay key for LGUs other than Bacolod: keeps zone numbers and evens out BIR spellings.
    'Barangay V Zone 4-A' -> 'zone 4 a'; 'STA CRUZ' -> 'santa cruz'; 'Barangay Capitan Ramon' -> 'kapitan ramon'."""
    from names import match_key

    s = match_key(name)
    m = re.search(r"\bzone (\d+(?: [a-z])?)\b", s)
    if m:
        return f"zone {m.group(1)}"
    s = re.sub(r"^bo\s+", "", s)  # 'BO. MA-AO' (barrio)
    # Town-centre numbering: 'Poblacion I', 'I (POBLACION)', 'BARANGAY 1 - POBLACION' -> 'barangay 1'
    s = re.sub(r"^barangay (\d+(?: [a-z])?) poblacion$", r"barangay \1", s)
    s = re.sub(r"^poblacion (\d+(?: [a-z])?)$", r"barangay \1", s)
    s = re.sub(r"^(\d+(?: [a-z])?)$", r"barangay \1", roman_bare(s))
    s = re.sub(r"\bsta\b", "santa", s)
    s = re.sub(r"\bsto\b", "santo", s)
    s = re.sub(r"\bcapitan\b", "kapitan", s)
    return s


def roman_bare(s: str) -> str:
    """'xv a' -> '15 a' when the whole name is a roman numeral (Victorias lists 'BARANGAY XV, XV-A, XVI')."""
    from names import roman_to_int

    m = re.fullmatch(r"([ivx]+)( [a-z])?", s)
    if not m:
        return s
    n = roman_to_int(f"barangay {m.group(1)}").removeprefix("barangay ")
    return f"{n}{m.group(2) or ''}" if n.isdigit() else s


def barangay_key(name: str) -> str:
    """Bacolod keeps its original matching ("name_matching": "legacy"), so its values do not change."""
    return normalize_barangay(name) if BIR.get("name_matching") == "legacy" else zone_aware_key(name)


def to_float(v: Any) -> float | None:
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        t = v.replace(",", "").strip()
        try:
            return float(t)
        except ValueError:
            return None
    return None


def parse_rows(rows: Iterable[Sequence[Any]]) -> list[dict[str, Any]]:
    """Walk sheet rows and return flat entries for Bacolod City only.

    Each entry: {barangay, street, vicinity, code, group, value}.
    """
    entries: list[dict[str, Any]] = []
    city = ""
    barangay = ""
    street = ""
    vicinity = ""
    legacy = BIR.get("name_matching") == "legacy"
    in_header = False  # between a BARANGAY row and its STREET NAME header (names may wrap onto more rows)
    for row in rows:
        c0 = str(row[0]).strip() if len(row) > 0 and row[0] is not None else ""
        c1 = str(row[1]).strip() if len(row) > 1 and row[1] is not None else ""
        c2 = str(row[2]).strip() if len(row) > 2 and row[2] is not None else ""
        c3 = row[3] if len(row) > 3 else None
        if not legacy:
            c1 = c1.lstrip(":").strip()  # ':  BAGO' (RDO 78 writes the colon into the value cell)

        up = c0.upper()
        if up.startswith("CITY/MUNICIPALITY"):
            city = c1.strip().lower()
            continue
        # A street can be called 'BARANGAY ROAD'; a header row has no land-use code (its value cell may hold
        # the effectivity date as an Excel serial, e.g. Calatrava's 'Poblacion').
        if up.startswith("BARANGAY") and (legacy or classification_group(c2) is None):
            barangay = c1.strip()
            street = ""
            vicinity = ""
            in_header = not legacy
            continue
        if up.startswith(("STREET NAME", "(LIST OF", "PROVINCE", "REVENUE")):
            in_header = False
            continue
        if in_header and to_float(c3) is None:
            # 'BANOGBANOG, CABCAB, LIMALIMA, MAKILIGNIT,' then 'RIVERSIDE, SEBUCAWAN, SIKATUNA' on the next row
            if not c0 and c1:
                barangay = f"{barangay.rstrip(', ')}, {c1}"
            continue
        in_header = False

        value = to_float(c3)
        group = classification_group(c2)
        if value is None or group is None or value <= 0:
            continue
        if c0:
            street = c0
        if c1:
            vicinity = c1
        if city != TARGET_CITY or not barangay:
            continue
        entries.append(
            {
                "barangay": barangay,
                "street": street,
                "vicinity": vicinity,
                "code": re.sub(r"[^A-Za-z0-9]", "", c2).upper(),
                "group": group,
                "value": value,
            }
        )
    return entries


def summarize(values: list[float]) -> dict[str, float | int]:
    return {
        "n": len(values),
        "min": round(min(values)),
        "median": round(statistics.median(values)),
        "mean": round(statistics.fmean(values)),
        "max": round(max(values)),
    }


def aggregate(entries: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Per-barangay (normalized key) stats per land-use group, plus top commercial streets."""
    by_brgy: dict[str, list[dict[str, Any]]] = defaultdict(list)
    names: dict[str, set[str]] = defaultdict(set)
    for e in entries:
        key = barangay_key(e["barangay"])
        by_brgy[key].append(e)
        names[key].add(e.get("bir_name", e["barangay"]))

    out: dict[str, dict[str, Any]] = {}
    for key, items in by_brgy.items():
        groups: dict[str, list[float]] = defaultdict(list)
        for e in items:
            groups[e["group"]].append(e["value"])
        stats = {g: summarize(v) for g, v in groups.items()}
        commercial = sorted(
            (e for e in items if e["group"] == "commercial"),
            key=lambda e: -e["value"],
        )
        seen: set[tuple[str, str]] = set()
        top: list[dict[str, Any]] = []
        for e in commercial:
            k = (e["street"], e["vicinity"])
            if k in seen:
                continue
            seen.add(k)
            top.append({"street": e["street"], "vicinity": e["vicinity"], "value": round(e["value"])})
            if len(top) >= 5:
                break
        out[key] = {
            "bir_names": sorted(names[key]),
            "entries": len(items),
            "groups": stats,
            "top_commercial": top,
        }
    return out


def read_xls_rows(path: Path) -> list[list[Any]]:
    import xlrd  # imported lazily so unit tests do not need the dependency

    wb = xlrd.open_workbook(str(path))
    sheet = next(
        (wb.sheet_by_index(i) for i, n in enumerate(wb.sheet_names()) if SHEET_MARKER in n),
        None,
    )
    if sheet is None:
        raise SystemExit(f"No sheet containing '{SHEET_MARKER}' in {path}: {wb.sheet_names()}")
    return [[c.value for c in sheet.row(r)] for r in range(sheet.nrows)]


def load_boundary_names(path: Path) -> list[str]:
    data = json.loads(path.read_text(encoding="utf-8"))
    return [
        f["properties"]["name"]
        for f in data["features"]
        if f["properties"].get("level") != "city"
    ]


def retarget(entries: list[dict[str, Any]], boundaries_path: Path) -> list[dict[str, Any]]:
    """Point BIR rows at the boundary that holds their barangay (non-legacy places only).

    Registry 'bir.aliases' maps BIR spellings to census names ('E.Lopez' -> 'Eustaquio Lopez'); a barangay
    folded into a combined town-centre zone (its 'members') takes the zone's name. The BIR spelling is kept
    in 'bir_name'.
    """
    if BIR.get("name_matching") == "legacy":
        return entries
    aliases: dict[str, list[str]] = {}
    for k, v in (BIR.get("aliases") or {}).items():
        aliases[barangay_key(k)] = [v] if isinstance(v, str) else list(v)
    to_zone: dict[str, str] = {}
    known: dict[str, str] = {}  # key -> boundary or member name
    if boundaries_path.exists():
        for f in json.loads(boundaries_path.read_text(encoding="utf-8"))["features"]:
            p = f["properties"]
            if p.get("level") == "city":
                continue
            known[barangay_key(p["name"])] = p["name"]
            for m in p.get("members") or []:
                to_zone[barangay_key(m)] = p["name"]
                known[barangay_key(m)] = m
    numbered = [n for k, n in known.items() if re.match(r"(barangay|zone) \d", k)]
    town_zone = next(iter(to_zone.values()), None)

    def pick(part: str) -> list[str]:
        """BIR name -> census names. Tries the alias table, then each alternative spelling: 'GALICIA/GUSI',
        and a bracketed real name ('POBLACION IX (BI-AO)' is barangay Bi-ao in Binalbagan)."""
        if barangay_key(part) in aliases:
            return aliases[barangay_key(part)]
        alts = [part, *re.split(r"\s*/\s*", part), *re.findall(r"\(([^()]*)\)", part)]
        for alt in alts:
            if barangay_key(alt) in known:
                return [known[barangay_key(alt)]]
        if barangay_key(part) == "poblacion" and numbered:
            return numbered  # one 'POBLACION' schedule for the numbered town-centre barangays
        if barangay_key(part) == "poblacion" and town_zone:
            return [town_zone]  # no barangay named Poblacion: the combined town-centre zone holds the town proper
        return [part]

    out: list[dict[str, Any]] = []
    for e in entries:
        bir_name = e.get("bir_name", e["barangay"])
        targets: list[str] = []
        for part in split_barangay_list(e["barangay"]):
            if re.match(r"(?i)(all other\b|barangays \(outside)", part):
                targets.append(CATCH_ALL)
                continue
            for name in pick(part):
                name = to_zone.get(barangay_key(name), name)
                if name not in targets:
                    targets.append(name)
        for i, name in enumerate(targets or [e["barangay"]]):
            rec = dict(e)
            if name != e["barangay"]:
                rec["bir_name"] = bir_name
                rec["barangay"] = name
            if i:
                rec["shared"] = True  # the same BIR row listed under several barangays: count it once city-wide
            out.append(rec)
    entries[:] = out
    return entries


CATCH_ALL = "All other barangays"


def split_barangay_list(name: str) -> list[str]:
    """'Bulad, Bungahin, Guintubhan' -> three names; commas inside brackets stay ('Poblacion (Barangay 1, 2)')."""
    parts, depth, cur = [], 0, ""
    for ch in name:
        depth += ch == "("
        depth -= ch == ")"
        if ch in ",&" and depth <= 0:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    return [p.strip() for p in parts if p.strip()]


def build_payload(
    rows: list[Sequence[Any]],
    boundary_names: list[str],
    boundaries_path: Path | None = None,
    entries_out: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    entries = parse_rows(rows)
    if boundaries_path is not None:
        retarget(entries, boundaries_path)
    if entries_out is not None:
        entries_out.extend(entries)  # the retargeted rows, for bir_zonal_entries.json
    agg = aggregate(entries)
    wanted = {barangay_key(n): n for n in boundary_names}
    agg.pop("", None)  # rows whose barangay name reduces to nothing (e.g. 'REGULAR LOTS/BARANGAY PROPER')
    if BIR.get("name_matching") != "legacy":
        # Close spellings for what is left ('efegenio lizares' -> 'efigenio lizares'), one-to-one.
        from names import best_match

        free_bir = {k for k in agg if k not in wanted}
        by_tokens = {" ".join(sorted(k.split())): k for k in free_bir}
        for key in [k for k in wanted if k not in agg]:
            # same words in another order ('tabao central' / 'central tabao'), else a close spelling
            hit = by_tokens.get(" ".join(sorted(key.split()))) or best_match(key, free_bir)
            if hit not in free_bir:
                hit = None
            if hit:
                agg[key] = {**agg.pop(hit)}
                free_bir.discard(hit)
                agg[key]["bir_key"] = hit

    barangays: dict[str, Any] = {}
    catch_key = barangay_key(CATCH_ALL)
    for key, name in wanted.items():
        if key in agg:
            barangays[name] = {**agg[key], "bir_key": agg[key].get("bir_key", key)}
        elif catch_key in agg and BIR.get("name_matching") != "legacy":
            # 'All Other Barangays': the schedule's values for every barangay it does not list by name
            barangays[name] = {**agg[catch_key], "bir_key": catch_key, "catch_all": True}
    used = {catch_key} if any(r.get("catch_all") for r in barangays.values()) else set()
    unmatched_bir = sorted(
        {n for key, rec in agg.items() if key not in wanted and key not in used for n in rec["bir_names"]}
    )
    missing = sorted(name for key, name in wanted.items() if name not in barangays)

    all_res = [e["value"] for e in entries if e["group"] == "residential" and not e.get("shared")]
    all_com = [e["value"] for e in entries if e["group"] == "commercial" and not e.get("shared")]
    return {
        "source": BIR.get("source", f"BIR zonal values, {PLACE.display_name}"),
        "source_url": BIR.get("source_url", "https://www.bir.gov.ph/zonal-values"),
        "department_order": BIR.get("department_order"),
        "revision": BIR.get("revision"),
        "effectivity": BIR.get("effectivity"),
        "unit": "PHP per square metre",
        "note": (
            "Zonal values are BIR tax floors per street/vicinity, not market prices. Group "
            "stats summarise street entries; they are not area-weighted."
        ),
        "city": {
            "entries": sum(1 for e in entries if not e.get("shared")),
            "residential": summarize(all_res) if all_res else None,
            "commercial": summarize(all_com) if all_com else None,
        },
        "barangays": barangays,
        "unmatched_bir_barangays": unmatched_bir,
        "barangays_without_values": missing,
    }


def entries_payload(entries: list[dict[str, Any]], payload: dict[str, Any], street_names: list[str] | None) -> dict[str, Any]:
    """Every schedule row per barangay, for the inspector's street table.

    `mapped` is true when the street's name is also a named road in the OSM road network (None when the
    network's street names are not built yet), so the inspector can say how many streets are drawn.
    """
    from estimate_building_zonal_values import normalize_street

    drawn: set[str] | None = None
    if street_names is not None:
        drawn = {normalize_street(n) for n in street_names}
    by_key: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in entries:
        by_key[barangay_key(e["barangay"])].append(e)
    out: dict[str, list[dict[str, Any]]] = {}
    for name, rec in payload["barangays"].items():
        rows = []
        seen: set[tuple[Any, ...]] = set()
        for e in by_key.get(rec.get("bir_key", ""), []):
            row = {
                "street": e["street"],
                "vicinity": e["vicinity"],
                "code": e["code"],
                "group": e["group"],
                "value": round(e["value"]),
            }
            if drawn is not None:
                row["mapped"] = normalize_street(e["street"]) in drawn
            k = tuple(row.values())
            if k not in seen:
                seen.add(k)
                rows.append(row)
        out[name] = rows
    return {
        "source": payload["source"],
        "department_order": payload["department_order"],
        "revision": payload["revision"],
        "effectivity": payload["effectivity"],
        "unit": payload["unit"],
        "barangays": out,
    }


def zonal_fields(rec: dict[str, Any]) -> dict[str, Any]:
    """Flat per-barangay fields shared by the analytics rows and boundaries properties."""
    res = rec["groups"].get("residential")
    com = rec["groups"].get("commercial")
    return {
        "zonal_res_median": res["median"] if res else None,
        "zonal_res_max": res["max"] if res else None,
        "zonal_com_median": com["median"] if com else None,
        "zonal_com_max": com["max"] if com else None,
        "zonal_entries": rec["entries"],
    }


def enrich_outputs(payload: dict[str, Any], analytics_path: Path, boundaries_path: Path) -> None:
    """Write zonal fields into barangay_analytics.json rows and boundaries.geojson properties
    (idempotent; rerun after compute_barangay_analytics.py, which rewrites those files)."""
    brgys = payload["barangays"]
    if analytics_path.exists():
        analytics = json.loads(analytics_path.read_text(encoding="utf-8"))
        for row in analytics.get("barangays", []):
            rec = brgys.get(row.get("name"))
            if not rec:
                continue
            row.update(zonal_fields(rec))
            row["zonal_top_commercial"] = rec["top_commercial"][:3]
        analytics["zonal"] = {
            "source": payload["source"],
            "department_order": payload["department_order"],
            "effectivity": payload["effectivity"],
            "unit": payload["unit"],
            "note": payload["note"],
            "city": payload["city"],
        }
        analytics_path.write_text(json.dumps(analytics, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    if boundaries_path.exists():
        fc = json.loads(boundaries_path.read_text(encoding="utf-8"))
        for feat in fc.get("features", []):
            props = feat.get("properties") or {}
            rec = brgys.get(str(props.get("name")))
            if props.get("level") == "barangay" and rec:
                props.update({k: v for k, v in zonal_fields(rec).items() if k != "zonal_entries"})
        boundaries_path.write_text(json.dumps(fc, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    add_place_argument(ap)
    ap.add_argument("--xls", type=Path, default=DEFAULT_XLS)
    ap.add_argument("--boundaries", type=Path, default=DEFAULT_BOUNDARIES)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--analytics", type=Path, default=DEFAULT_ANALYTICS)
    ap.add_argument("--no-enrich", action="store_true", help="only write bir_zonal_values.json")
    args = ap.parse_args()

    if not args.xls.exists():
        names = load_boundary_names(args.boundaries)
        payload = {
            "source": f"No BIR zonal value workbook loaded for {PLACE.display_name}",
            "available": False,
            "note": "Add the RDO workbook under data/bir_zonal/ and its settings under 'bir' in the registry.",
            "city": {"entries": 0, "residential": None, "commercial": None},
            "barangays": {},
            "unmatched_bir_barangays": [],
            "barangays_without_values": sorted(names.values()) if isinstance(names, dict) else sorted(names),
        }
        args.out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        print(f"No BIR workbook for {PLACE.slug} ({args.xls}); wrote an empty bir_zonal_values.json.")
        return
    rows = read_xls_rows(args.xls)
    all_entries: list[dict[str, Any]] = []
    payload = build_payload(rows, load_boundary_names(args.boundaries), args.boundaries, all_entries)
    args.out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    # The full schedule rows per barangay (retargeted entries, so they match the payload's barangay names).
    streets_path = args.out.with_name("mobility_edge_streets.json")
    street_names = json.loads(streets_path.read_text(encoding="utf-8"))["names"] if streets_path.exists() else None
    entries_path = args.out.with_name("bir_zonal_entries.json")
    entries_path.write_text(
        json.dumps(entries_payload(all_entries, payload, street_names), separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    if not args.no_enrich:
        enrich_outputs(payload, args.analytics, args.boundaries)
    print(
        f"Parsed {payload['city']['entries']} {PLACE.name} entries; "
        f"matched {len(payload['barangays'])} barangays; "
        f"unmatched BIR names: {payload['unmatched_bir_barangays']}; "
        f"barangays without values: {payload['barangays_without_values']}"
    )


if __name__ == "__main__":
    sys.exit(main())
