#!/usr/bin/env python3
"""Barangay population and age bands: PSA 2024 POPCEN totals, with the PSA 2020 CPH single-year ages as the age shape.

The 2020 age bands are shifted to PSA's 2024 household population by age (province level) and scaled to each barangay's
2024 total; `population_2020` keeps the census-2020 count.

Input : data/psa/2020_popn_single_age_admin4.xlsx (HDX "Population by Single-Year Age, Sex and
        Admin4 (Barangay), Census 2020", CC BY; national file, only the place's rows are used)
        data/psa/2024_popcen_NIR_admin4.xlsx (PSA 2024 POPCEN barangay totals, Negros Island Region)
        data/psa/2024_household_pop_age_NIR.csv (PSA 2024 household population by age group, province level)
Output: public/data/<place>/barangay_demographics.json

Bands: 0-4, 5-14, 15-24, 25-59, 60+. Rows are matched to the boundaries file by normalised name.
Run with `uv run python -I scripts/parse_psa_age_sex.py` (the workbook is untrusted data).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Iterable, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent))
import parse_bir_zonal_values as bir  # noqa: E402
from names import lgu_key, match_key  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import add_place_argument, current_place  # noqa: E402

PLACE = current_place()

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_XLSX = REPO_ROOT / "data" / "psa" / "2020_popn_single_age_admin4.xlsx"
DEFAULT_POPCEN_2024 = REPO_ROOT / "data" / "psa" / "2024_popcen_NIR_admin4.xlsx"
DEFAULT_AGE_2024 = REPO_ROOT / "data" / "psa" / "2024_household_pop_age_NIR.csv"
DEFAULT_BOUNDARIES = PLACE.out_dir / "boundaries.geojson"
DEFAULT_OUT = PLACE.out_dir / "barangay_demographics.json"

BANDS: list[tuple[str, int, int]] = [
    ("age_0_4", 0, 4),
    ("age_5_14", 5, 14),
    ("age_15_24", 15, 24),
    ("age_25_59", 25, 59),
    ("age_60_plus", 60, 200),
]
CITY_NAME = PLACE.psa_name  # exact PSA municipality name, e.g. "CITY OF BACOLOD (Capital)"
PROVINCE = PLACE.province


def single_age_columns(header: Sequence[Any]) -> list[tuple[int, int]]:
    """(column index, age) for the both-sexes single-year columns ('Under 1_MF', '5_MF', '80 and Over_MF')."""
    out: list[tuple[int, int]] = []
    for i, h in enumerate(header):
        m = re.fullmatch(r"(Under 1|\d+|\d+ and Over)_MF", str(h).strip())
        if not m:
            continue
        label = m.group(1)
        age = 0 if label == "Under 1" else int(label.split()[0])
        out.append((i, age))
    return out


def band_counts(row: Sequence[Any], cols: list[tuple[int, int]]) -> dict[str, int]:
    counts = {name: 0 for name, _, _ in BANDS}
    for i, age in cols:
        v = row[i]
        if not isinstance(v, (int, float)):
            continue
        for name, lo, hi in BANDS:
            if lo <= age <= hi:
                counts[name] += int(v)
                break
    return counts


def parse_rows(rows: Iterable[Sequence[Any]]) -> dict[str, dict[str, Any]]:
    """Return {normalised barangay key: {name, total, bands...}} for the place's rows."""
    it = iter(rows)
    header = next(it)
    cols = single_age_columns(header)
    if not cols:
        raise SystemExit("No single-age columns found; the file layout changed")
    out: dict[str, dict[str, Any]] = {}
    for row in it:
        if len(row) < 7 or str(row[1]).strip().upper() != PROVINCE:
            continue
        if str(row[2]).strip() != CITY_NAME:
            continue
        name = str(row[3]).strip()
        counts = band_counts(row, cols)
        out[match_key(name)] = {"psa_name": name, "total": int(row[6]), **counts}
    return out


def parse_popcen_2024(sheets: Iterable[Iterable[Sequence[Any]]]) -> dict[str, dict[str, int]]:
    """{lgu_key: {barangay match_key: total}} from the 2024 POPCEN tables (name in column B, total in column D).

    LGU rows are upper case ("CITY OF BAGO", "NEGROS OCCIDENTAL 1*"); the province row has no barangays and is dropped.
    """
    out: dict[str, dict[str, int]] = {}
    for rows in sheets:
        cur: str | None = None
        for r in rows:
            if len(r) < 4 or r[1] is None or not isinstance(r[3], (int, float)):
                continue
            s = str(r[1]).strip()
            if s.upper() == s and re.search("[A-Z]", s):
                cur = lgu_key(re.sub(r"[\d*\s]+$", "", s))
                out[cur] = {}
            elif cur is not None:
                out[cur][match_key(s)] = int(r[3])
    return {k: v for k, v in out.items() if v}


def read_popcen_2024(path: Path) -> dict[str, dict[str, int]]:
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    return parse_popcen_2024(ws.iter_rows(values_only=True) for ws in wb.worksheets)


def province_bands_2020(rows: Iterable[Sequence[Any]], bacolod_only: bool) -> dict[str, int]:
    """2020 age bands: City of Bacolod alone, or the rest of Negros Occidental (the reference for the 2024 shift)."""
    it = iter(rows)
    cols = single_age_columns(next(it))
    tot = {b: 0 for b, _, _ in BANDS}
    for row in it:
        if len(row) < 7 or str(row[1]).strip().upper() != PROVINCE:
            continue
        if ("BACOLOD" in str(row[2]).upper()) != bacolod_only:
            continue
        for b, v in band_counts(row, cols).items():
            tot[b] += v
    return tot


def read_age_2024(path: Path) -> dict[str, dict[str, int]]:
    """{area: {band: persons}} from the PSA 2024 household-population table; areas 'Negros Occidental' and 'City of Bacolod'."""
    import csv

    out: dict[str, dict[str, int]] = {}
    with path.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.reader(f, delimiter=";"):
            if len(row) < 3 or not row[2].strip().isdigit():
                continue
            m = re.match(r"Under 5|(\d+) - \d+|(\d+) and over", row[0].strip())
            area = re.sub(r"[\s\d/*]+$", "", row[1].lstrip("."))
            if not m or area not in ("Negros Occidental", "City of Bacolod"):
                continue
            lo = int(m.group(1) or m.group(2) or 0)
            for name, a, b in BANDS:
                if a <= lo <= b:
                    out.setdefault(area, {n: 0 for n, _, _ in BANDS})[name] += int(row[2])
                    break
    return out


def age_shift(old: dict[str, int], new: dict[str, int]) -> dict[str, float]:
    """Per-band factor (2024 share / 2020 share) that carries the 2020 age structure to 2024."""
    so, sn = sum(old.values()), sum(new.values())
    return {b: (new[b] / sn) / (old[b] / so) if old[b] else 1.0 for b in old}


def scale_bands(rec: dict[str, int], total: int, shift: dict[str, float] | None = None) -> dict[str, int]:
    """2020 age bands scaled to a 2024 total by largest remainder, so the bands add up to the total exactly."""
    old = sum(rec[b] for b, _, _ in BANDS)
    if old <= 0:
        return {b: 0 for b, _, _ in BANDS}
    w = {b: rec[b] * (shift or {}).get(b, 1.0) for b, _, _ in BANDS}
    raw = {b: w[b] * total / sum(w.values()) for b in w}
    out = {b: int(v) for b, v in raw.items()}
    for b in sorted(raw, key=lambda k: raw[k] - out[k], reverse=True)[: total - sum(out.values())]:
        out[b] += 1
    return out


def build_payload(parsed: dict[str, dict[str, Any]], boundary_names: list[str],
                  members: dict[str, list[str]] | None = None,
                  pop2024: dict[str, int] | None = None,
                  shift: dict[str, float] | None = None) -> dict[str, Any]:
    """members: boundary name -> PSA barangay names it combines (zones built from several barangays)."""
    members = members or {}
    barangays: dict[str, Any] = {}
    missing: list[str] = []
    used: set[str] = set()
    missing_2024: list[str] = []
    for name in boundary_names:
        keys = [match_key(m) for m in members.get(name, [name])]
        recs = [parsed[k] for k in keys if k in parsed]
        if not recs:
            missing.append(name)
            continue
        used.update(k for k in keys if k in parsed)
        rec = {"total": sum(r["total"] for r in recs), **{b: sum(r[b] for r in recs) for b, _, _ in BANDS}}
        entry: dict[str, Any] = {"population": rec["total"], **{b: rec[b] for b, _, _ in BANDS}}
        if pop2024 is not None:
            p24 = [pop2024.get(k) for k in keys]
            if all(v is not None for v in p24):
                entry["population_2020"] = rec["total"]
                entry["population"] = int(sum(p24))
                entry.update(scale_bands(rec, entry["population"], shift))
            else:
                missing_2024.append(name)
        entry["banded_total"] = sum(entry[b] for b, _, _ in BANDS)
        barangays[name] = entry
    unmatched = sorted(r["psa_name"] for k, r in parsed.items() if k not in used)
    return {
        "source": ("PSA 2024 Census of Population (POPCEN, as of 1 July 2024) barangay totals; age bands are the 2020 CPH shares "
                   "(HDX, CC BY) scaled to them" + (" and shifted to the PSA 2024 province age distribution" if shift else "") if pop2024 is not None else "PSA 2020 Census of Population and Housing, via HDX (CC BY)"),
        "age_shift_2020_2024": {k: round(v, 4) for k, v in (shift or {}).items()} or None,
        "population_year": 2024 if pop2024 is not None else 2020,
        "missing_2024": missing_2024,
        "bands": {b: [lo, hi if hi < 200 else None] for b, lo, hi in BANDS},
        "barangays": barangays,
        "unmatched_psa": unmatched,
        "missing": missing,
    }


def read_rows(path: Path) -> Iterable[Sequence[Any]]:
    import openpyxl  # imported lazily so unit tests do not need the workbook

    wb = openpyxl.load_workbook(path, read_only=True)
    ws = wb[wb.sheetnames[0]]
    return ws.iter_rows(values_only=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    add_place_argument(ap)
    ap.add_argument("--xlsx", type=Path, default=DEFAULT_XLSX)
    ap.add_argument("--popcen2024", type=Path, default=DEFAULT_POPCEN_2024, help="2024 POPCEN workbook; skipped when absent")
    ap.add_argument("--age2024", type=Path, default=DEFAULT_AGE_2024, help="2024 household population by age CSV; skipped when absent")
    ap.add_argument("--boundaries", type=Path, default=DEFAULT_BOUNDARIES)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    rows = list(read_rows(args.xlsx))
    parsed = parse_rows(rows)
    feats = json.loads(args.boundaries.read_text(encoding="utf-8"))["features"]
    members = {f["properties"]["name"]: f["properties"]["members"] for f in feats if f["properties"].get("members")}
    pop2024 = None
    if args.popcen2024.exists():
        pop2024 = read_popcen_2024(args.popcen2024).get(lgu_key(CITY_NAME))
        if pop2024 is None:
            raise SystemExit(f"{CITY_NAME} not found in {args.popcen2024.name}")
    shift = None
    if args.age2024.exists():
        bacolod = CITY_NAME.upper().startswith("CITY OF BACOLOD")
        new = read_age_2024(args.age2024)["City of Bacolod" if bacolod else "Negros Occidental"]
        shift = age_shift(province_bands_2020(rows, bacolod), new)
    payload = build_payload(parsed, bir.load_boundary_names(args.boundaries), members, pop2024, shift)
    args.out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    pop = sum(b["population"] for b in payload["barangays"].values())
    print(
        f"{len(payload['barangays'])} barangays matched (population {pop:,}); "
        f"missing {payload['missing']}; unmatched PSA {payload['unmatched_psa']}; no 2024 figure {payload['missing_2024']}"
    )


if __name__ == "__main__":
    sys.exit(main())
