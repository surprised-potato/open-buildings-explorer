#!/usr/bin/env python3
"""Parse PSA LFS Table 1 (population 15+, labor force, participation rate, 2024f and 2025f) for the Negros area.

Input : data/sources/psa-lfs-2026-01/Table-1-labor-force-2024f-2025f.xlsx (untrusted workbook; openpyxl, read-only)
Output: config/employment_lfs_table1.json: per area, per year: population 15+, labor force, participation rate, each with
        standard error and coefficient of variation as printed (thousands, percent).

Run with `uv run python -I scripts/parse_lfs_labor_force.py`.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
XLSX = ROOT / "data" / "sources" / "psa-lfs-2026-01" / "Table-1-labor-force-2024f-2025f.xlsx"
OUT = ROOT / "config" / "employment_lfs_table1.json"
AREAS = {"nir": "NEGROS ISLAND REGION (NIR)", "negros_occidental_excl_bacolod": "Negros Occidental",
         "bacolod_city": "City of Bacolod", "negros_oriental": "Negros Oriental", "siquijor": "Siquijor"}
# Column layout per the sheet header: 3 blocks (pop 15+, labor force, LFPR) x 2 years x (estimate, SE, CV).
BLOCKS = ("population_15_plus_thousands", "labor_force_thousands", "labor_force_participation_rate_percent")


def parse(xlsx: Path = XLSX) -> dict:
    import openpyxl

    ws = openpyxl.load_workbook(xlsx, read_only=True, data_only=True).worksheets[0]
    rows = {str(r[1]).strip(): r for r in ws.iter_rows(values_only=True) if len(r) > 18 and isinstance(r[1], str)}
    out: dict = {}
    for key, label in AREAS.items():
        r = rows[label]
        rec: dict = {}
        for b, block in enumerate(BLOCKS):
            for y, year in enumerate(("2024f", "2025f")):
                c = 2 + b * 6 + y * 3
                rec.setdefault(block, {})[year] = {"estimate": float(r[c]), "se": float(r[c + 1]), "cv_percent": float(r[c + 2])}
        out[key] = rec
    return out


def main() -> int:
    areas = parse()
    nir, parts = areas["nir"], [areas[k] for k in ("negros_occidental_excl_bacolod", "bacolod_city", "negros_oriental", "siquijor")]
    for block in BLOCKS[:2]:
        total = sum(p[block]["2024f"]["estimate"] for p in parts)
        if abs(total - nir[block]["2024f"]["estimate"]) > 0.5:
            print(f"{block}: provinces sum to {total:.1f}, NIR prints {nir[block]['2024f']['estimate']:.1f}", file=sys.stderr)
            return 1
    payload = {"source": "PSA LFS Table 1, annual 2024f and 2025f ('000)", "areas": areas}
    OUT.write_text(json.dumps(payload, indent=1) + "\n", encoding="utf-8")
    n = areas["negros_occidental_excl_bacolod"]
    print(f"wrote {OUT}; Negros Occidental excl. Bacolod pop15+ {n[BLOCKS[0]]['2024f']['estimate']:,}k, "
          f"labor force {n[BLOCKS[1]]['2024f']['estimate']:,}k (CV {n[BLOCKS[1]]['2024f']['cv_percent']}%)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
