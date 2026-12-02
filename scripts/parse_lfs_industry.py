#!/usr/bin/env python3
"""Parse PSA LFS January 2026 Table 8 (employed by region and major industry group) and Table 7 (by occupation).

Input : data/sources/psa-lfs-2026-01/Table-8-industry-Jan-2026.xls, Table-7-occupation-Jan-2026.xls
        (untrusted workbooks; read with xlrd only)
Output: config/employment_lfs_2026_01.json with, for Negros Island Region, Western Visayas and the Philippines:
        employed (thousands), percent by industry group as printed, standard errors, a three-sector aggregation
        (agriculture = agriculture and forestry + fishing and aquaculture; industry = mining, manufacturing, utilities,
        water, construction; services = the rest), and the Table 7 share of skilled agricultural workers.

Run with `uv run python -I scripts/parse_lfs_industry.py`.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "data" / "sources" / "psa-lfs-2026-01"
T8 = SRC / "Table-8-industry-Jan-2026.xls"
T7 = SRC / "Table-7-occupation-Jan-2026.xls"
OUT = ROOT / "config" / "employment_lfs_2026_01.json"

REGIONS = {"philippines": "Philippines", "western_visayas": "Region VI (Western Visayas)",
           "nir": "Negros Island Region"}
INDUSTRY_PREFIXES = ("mining", "manufacturing", "electricity", "water supply", "construction")


def rows(path: Path) -> list[list[Any]]:
    import xlrd

    ws = xlrd.open_workbook(str(path)).sheet_by_index(0)
    return [[c.value for c in ws.row(r)] for r in range(ws.nrows)]


def label(row: list[Any]) -> str:
    for v in row:
        s = str(v).strip()
        if s and not s.replace(".", "").replace("-", "").isdigit():
            return " ".join(s.split())
    return ""


def numbers(row: list[Any]) -> list[float]:
    out = []
    for v in row:
        if isinstance(v, (int, float)):
            out.append(float(v))
    return out


def block(data: list[list[Any]], start_label: str) -> tuple[float, dict[str, tuple[float, float]]]:
    """(employed in thousands, {group: (percent total, standard error total)}) for the region starting at start_label."""
    i = next(k for k, r in enumerate(data) if label(r).startswith(start_label))
    employed = numbers(data[i])[0]
    out: dict[str, tuple[float, float]] = {}
    for r in data[i + 1:]:
        lab = label(r)
        if lab.startswith(("Continued", "TABLE")):
            continue
        if lab and lab[0].isupper() and numbers(r) and "(" in lab and "Number" not in lab and lab != "Total" \
                and any(lab.startswith(k) for k in ("National", "Cordillera", "Region", "MIMAROPA", "Negros", "BARMM")):
            break
        nums = numbers(r)
        if lab and lab not in ("Number (in thousands)", "Total") and len(nums) >= 6:
            out[lab.lower()] = (nums[0], nums[3])
        if lab.lower().startswith("activities of extraterritorial"):
            break
    return employed, out


def three_sector(groups: dict[str, tuple[float, float]]) -> dict[str, float]:
    ag = sum(v[0] for k, v in groups.items() if k.startswith(("agriculture and forestry", "fishing")))
    ind = sum(v[0] for k, v in groups.items() if k.startswith(INDUSTRY_PREFIXES))
    total = sum(v[0] for v in groups.values())
    return {"agriculture": ag, "industry": ind, "services": total - ag - ind, "total": total}


def main() -> int:
    t8, t7 = rows(T8), rows(T7)
    payload: dict[str, Any] = {
        "source": "PSA Labor Force Survey, January 2026: Table 8 (by industry) and Table 7 (by occupation)",
        "note": "Regional, one survey month (January, sugar milling season). Percent as printed; standard errors for totals.",
        "regions": {},
    }
    for key, start in REGIONS.items():
        employed, groups = block(t8, start)
        sec = three_sector(groups)
        if abs(sec["total"] - 100.0) > 0.05:
            print(f"{key}: industry groups sum to {sec['total']:.3f}, expected 100", file=sys.stderr)
            return 1
        occ_start = {"philippines": "Philippines", "western_visayas": "Region VI", "nir": "Negros Island"}[key]
        i = next(k for k, r in enumerate(t7) if label(r).startswith(occ_start))
        occ_employed = numbers(t7[i])[0]
        skilled = next(numbers(r)[0] for r in t7[i + 1:i + 20] if label(r).startswith("Skilled agricultural"))
        if abs(occ_employed - employed) > 0.01:
            print(f"{key}: Table 7 employed {occ_employed} differs from Table 8 {employed}", file=sys.stderr)
            return 1
        payload["regions"][key] = {
            "employed_thousands": employed,
            "industry_percent": {k: {"percent": v[0], "se": v[1]} for k, v in groups.items()},
            "three_sector_percent": {k: round(v, 3) for k, v in sec.items()},
            "skilled_agricultural_occupation_percent": skilled,
        }
    OUT.write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    n = payload["regions"]["nir"]
    print(f"wrote {OUT}; NIR employed {n['employed_thousands']:,}k, three-sector {n['three_sector_percent']}, "
          f"skilled agri occupation {n['skilled_agricultural_occupation_percent']}%")
    return 0


if __name__ == "__main__":
    sys.exit(main())
