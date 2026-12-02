"""Create or refresh regions/negros-occidental.json from the PSA census files.

PSGC codes and barangay counts come from the 2020 CPH barangay file; populations from it (population_2020) and from the
PSA 2024 Census of Population (POPCEN, 1 July 2024; population_2024, the figure the pipeline uses).

Adds every city and municipality of the province with its PSGC code, barangay count and
population. Hand-maintained settings on existing entries (bbox, BIR workbook, barangay names,
status, ...) are kept; only the census fields are refreshed.

Run: uv run python -I scripts/init_region_registry.py
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_XLSX = REPO_ROOT / "data" / "psa" / "2020_popn_single_age_admin4.xlsx"
DEFAULT_POPCEN_2024 = REPO_ROOT / "data" / "psa" / "2024_popcen_NIR_admin4.xlsx"
DEFAULT_OUT = REPO_ROOT / "regions" / "negros-occidental.json"
PROVINCE = "NEGROS OCCIDENTAL"


def clean_name(psa_name: str) -> tuple[str, str]:
    """'CITY OF BACOLOD (Capital)' -> ('Bacolod', 'city'); 'HINOBA-AN (ASIA)' -> ('Hinoba-an', 'municipality')."""
    s = re.sub(r"\s*\(.*?\)\s*", " ", psa_name).strip()
    kind = "municipality"
    if s.upper().startswith("CITY OF "):
        kind = "city"
        s = s[8:]
    words = []
    for w in s.split():
        if re.fullmatch(r"[A-Z]\.", w):
            words.append(w)
        else:
            words.append(w.lower().capitalize())
    return " ".join(words), kind


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace(".", "")).strip("-")


def municipality_psgc(barangay_code: str) -> str:
    """PH0604502001 (barangay) -> PH0604502000 (its city or municipality)."""
    return barangay_code[:-3] + "000"


def summarise(rows: list[tuple[Any, ...]]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for row in rows:
        if len(row) < 7 or str(row[1]).strip().upper() != PROVINCE:
            continue
        psa_name = str(row[2]).strip()
        rec = out.setdefault(psa_name, {"psgc": municipality_psgc(str(row[4]).strip()), "barangays": 0, "pop": 0})
        rec["barangays"] += 1
        rec["pop"] += int(row[6] or 0)
    return out


def merge(existing: dict[str, Any], summary: dict[str, dict[str, Any]], pop2024: dict[str, int] | None = None) -> dict[str, Any]:
    """pop2024: {lgu_key: 2024 total} (names.lgu_key); LGUs missing from it keep no population_2024."""
    from names import lgu_key

    pop2024 = pop2024 or {}
    by_psa = {p["psa_name"]: p for p in existing.get("places", [])}
    places = []
    for psa_name, rec in sorted(summary.items(), key=lambda kv: -kv[1]["pop"]):
        name, kind = clean_name(psa_name)
        entry = dict(by_psa.get(psa_name, {}))
        entry.setdefault("slug", slugify(name))
        entry.setdefault("name", name)
        entry.setdefault("display_name", f"{name} City" if kind == "city" else name)
        entry["psa_name"] = psa_name
        entry["psgc"] = rec["psgc"]
        entry["kind"] = kind
        entry.setdefault("status", "planned")
        entry["population_2020"] = rec["pop"]
        if lgu_key(psa_name) in pop2024:
            entry["population_2024"] = pop2024[lgu_key(psa_name)]
        entry["barangay_count"] = rec["barangays"]
        places.append(entry)
    return {
        **existing,
        "region": existing.get("region", "negros-occidental"),
        "province": PROVINCE,
        "province_display": existing.get("province_display", "Negros Occidental"),
        "default_place": existing.get("default_place", "bacolod"),
        "census_source": ("PSA 2024 Census of Population (POPCEN, 1 July 2024) for population_2024; PSA 2020 Census of Population "
                          "and Housing, via HDX (CC BY), for PSGC codes, barangay counts and population_2020"),
        "places": places,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--xlsx", type=Path, default=DEFAULT_XLSX)
    ap.add_argument("--popcen2024", type=Path, default=DEFAULT_POPCEN_2024)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    import openpyxl

    wb = openpyxl.load_workbook(args.xlsx, read_only=True)
    rows = list(wb[wb.sheetnames[0]].iter_rows(values_only=True))[1:]
    existing = json.loads(args.out.read_text(encoding="utf-8")) if args.out.exists() else {}
    pop2024 = None
    if args.popcen2024.exists():
        import parse_psa_age_sex as psa

        pop2024 = {k: sum(v.values()) for k, v in psa.read_popcen_2024(args.popcen2024).items()}
    reg = merge(existing, summarise(rows), pop2024)
    if pop2024 is not None:
        missing = [p["psa_name"] for p in reg["places"] if "population_2024" not in p]
        if missing:
            raise SystemExit(f"no 2024 population for {missing}")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(reg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{len(reg['places'])} places, {sum(p['barangay_count'] for p in reg['places'])} barangays -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
