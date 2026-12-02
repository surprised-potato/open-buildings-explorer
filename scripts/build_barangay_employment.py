#!/usr/bin/env python3
"""Jobs and cropland per barangay for the inspectors and reports.

Inputs : public/data/<place>/employment.json (build_employment.py), cropland_cells.json (build_cropland.py),
         barangay_demographics.json, build/<place>/trafficsim_state/state.json (zone jobs and jobs_fixed)
Output : public/data/<place>/barangay_employment.json
  {"lgu": {...}, "barangays": {name: {cropland_ha, fishing_cells, population, jobs: {agriculture_forestry, fishing,
   industry, services, total}, jobs_low, jobs_high, jobs_per_resident, farm_jobs_per_ha}}}

Agriculture and fishing jobs per barangay come from the cells inside it (employment.json). Industry and services come from
the barangay's building-based zone jobs (campus zones count for their parent), rescaled so the LGU's industry + services
total holds, and split between industry and services at the LGU's own ratio (an assumption: no barangay-level industry
table exists). Run with `uv run python -I scripts/build_barangay_employment.py`.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from names import match_key  # noqa: E402
from place import add_place_argument, current_place  # noqa: E402

PLACE = current_place()
ROOT = Path(__file__).resolve().parents[1]
SECTORS = ("agriculture_forestry", "fishing", "industry", "services")


def building_jobs_by_barangay(zones: list[dict[str, Any]]) -> dict[str, float]:
    """Building-based jobs per barangay zone name (jobs minus jobs_fixed); campus zones add to their parent."""
    out: dict[str, float] = {}
    for z in zones:
        name = str(z.get("parent") if z.get("kind") == "campus" else z.get("name"))
        out[name] = out.get(name, 0.0) + max(float(z.get("jobs") or 0.0) - float(z.get("jobs_fixed") or 0.0), 0.0)
    return out


def build(emp: dict[str, Any], cells: dict[str, Any], demo: dict[str, Any], zones: list[dict[str, Any]]) -> dict[str, Any]:
    lgu = emp["lgu"]
    sj = lgu["sector_jobs"]
    bld_total = sj["industry"] + sj["services"]
    ind_frac = sj["industry"] / bld_total if bld_total > 0 else 0.0
    zone_jobs = building_jobs_by_barangay(zones)
    by_key = {match_key(n): v for n, v in zone_jobs.items()}
    zsum = sum(by_key.values())
    ratio = emp.get("range_ratio") or {}
    fixed = {match_key(n): v for n, v in emp["barangay_jobs"].items()}
    fish_cells: dict[str, int] = {}
    for c in cells.get("fishing_cells", []):
        n = cells["barangays"][c[3]]
        fish_cells[n] = fish_cells.get(n, 0) + 1
    names = sorted(set(cells["barangays"]) | set(demo["barangays"]))
    out: dict[str, Any] = {}
    for name in names:
        k = match_key(name)
        share = by_key.get(k, 0.0) / zsum if zsum > 0 else 0.0
        b = share * bld_total
        f = fixed.get(k, {})
        jobs = {"agriculture_forestry": float(f.get("agriculture_forestry", 0.0)), "fishing": float(f.get("fishing", 0.0)),
                "industry": b * ind_frac, "services": b * (1 - ind_frac)}
        jobs["total"] = sum(jobs.values())
        pop = float((demo["barangays"].get(name) or {}).get("population") or 0.0)
        ha = float(cells["barangay_ha"].get(name, 0.0))
        rec: dict[str, Any] = {
            "cropland_ha": round(ha, 1), "fishing_cells": fish_cells.get(name, 0), "population": int(pop),
            "jobs": {s: round(v, 1) for s, v in jobs.items()},
            "jobs_per_resident": round(jobs["total"] / pop, 3) if pop > 0 else None,
            "farm_jobs_per_ha": round(jobs["agriculture_forestry"] / ha, 2) if ha > 0 else None,
        }
        if ratio:
            for tag in ("low", "high"):
                r = ratio[tag]
                rec[f"jobs_{tag}"] = {s: round(jobs[s] * r.get(s, 1.0), 1) for s in SECTORS}
                rec[f"jobs_{tag}"]["total"] = round(sum(rec[f"jobs_{tag}"].values()), 1)
        out[name] = rec
    return {
        "source": "scripts/build_barangay_employment.py; docs/employment-methodology.md (modelled, tier B)",
        "path": emp["path"],
        "industry_services_split": "barangay building jobs split at the LGU's industry:services ratio (assumption)",
        "lgu": lgu,
        "barangays": out,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    add_place_argument(ap)
    args = ap.parse_args()
    d = PLACE.out_dir
    emp = json.loads((d / "employment.json").read_text(encoding="utf-8"))
    cells = json.loads((d / "cropland_cells.json").read_text(encoding="utf-8"))
    demo = json.loads((d / "barangay_demographics.json").read_text(encoding="utf-8"))
    state = json.loads((ROOT / "build" / PLACE.slug / "trafficsim_state" / "state.json").read_text(encoding="utf-8"))
    payload = build(emp, cells, demo, state["zones"])
    (d / "barangay_employment.json").write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    tot = sum(b["jobs"]["total"] for b in payload["barangays"].values())
    print(f"{len(payload['barangays'])} barangays; jobs {tot:,.0f} of LGU {emp['lgu']['jobs']:,.0f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
