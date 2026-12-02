#!/usr/bin/env python3
"""Province-wide jobs per LGU: totals from LFS controls, sector split by raking (docs/employment-methodology.md).

Inputs : config/employment_controls.json, config/employment_nosept_2021.json, the PSA 2020 age workbook,
         public/data/<place>/cropland_cells.json for every place (scripts/build_cropland.py)
Output : public/data/_region/employment.json

Totals always run (tier A/B). The sector split needs province employment shares: from the LFS industry table
(controls.sector_employment_shares) or the RLP bridge (controls.rlp_by_sector + provincial output shares). If neither is
in the controls the sector part is left null and says why. `--shares ag,industry,services` runs a labelled scenario
(path "scenario") for sensitivity checks; it never replaces real controls.

Run with `uv run python -I scripts/build_employment.py`.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import employment_method as em  # noqa: E402
import parse_psa_age_sex as psa  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
CONTROLS = ROOT / "config" / "employment_controls.json"
NOSEPT = ROOT / "config" / "employment_nosept_2021.json"
XLSX = ROOT / "data" / "psa" / "2020_popn_single_age_admin4.xlsx"
REGION = ROOT / "regions" / "negros-occidental.json"
OUT = ROOT / "public" / "data" / "_region" / "employment.json"

SECTORS = ("agriculture", "industry", "services")
INDUSTRY_SECTIONS = ("mining", "manufacturing", "utilities", "water_waste", "construction")
NON_AG_SECTIONS_REGISTER = [k for k in (
    "mining", "manufacturing", "utilities", "water_waste", "construction", "trade", "transport", "food_lodging",
    "information", "finance", "real_estate", "professional", "admin_support", "education", "health", "arts",
    "other_services")]
BACOLOD = "bacolod"


def norm_name(name: str) -> str:
    s = re.sub(r"\(.*?\)", "", name).lower()
    s = re.sub(r"\bcity of\b|\bcity\b", "", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def read_population_15plus() -> dict[str, dict[str, int]]:
    """{normalised LGU name: {'total', 'age15plus'}} for Negros Occidental from the national workbook."""
    out: dict[str, dict[str, int]] = {}
    cols: list[tuple[int, int]] = []
    for i, row in enumerate(psa.read_rows(XLSX)):
        if i == 0:
            cols = psa.single_age_columns(row)
            continue
        if len(row) < 7 or str(row[1]).strip().upper() != "NEGROS OCCIDENTAL":
            continue
        rec = out.setdefault(norm_name(str(row[2])), {"total": 0, "age15plus": 0})
        rec["total"] += int(row[6])
        rec["age15plus"] += sum(int(row[c]) for c, age in cols if age >= 15 and isinstance(row[c], (int, float)))
    return out


def industry_share_of_registered(province: dict[str, int]) -> float:
    non_ag = sum(province[k] for k in NON_AG_SECTIONS_REGISTER)
    return sum(province[k] for k in INDUSTRY_SECTIONS) / non_ag


def province_shares(ctrl: dict[str, Any], scenario: list[float] | None) -> tuple[dict[str, float] | None, str]:
    if scenario is not None:
        s = em.shares(dict(zip(SECTORS, scenario)))
        return s, "scenario"
    if ctrl.get("sector_employment_shares"):
        ref = ctrl["sector_employment_shares"]
        lfs = json.loads((ROOT / ref["file"]).read_text())["regions"][ref["region"]]["three_sector_percent"]
        return em.shares({k: lfs[k] for k in SECTORS}), "lfs-regional"
    if ctrl.get("rlp_by_sector"):
        g = ctrl["grdp_negros_occidental_2021_current_prices_thousand_php"]
        gs = em.shares({k: g[k] for k in SECTORS})
        return em.employment_shares_from_gdp(gs, ctrl["rlp_by_sector"]["rlp"]), "rlp-bridge"
    return None, "none"


def cropland_ha_by_lgu(region: dict[str, Any]) -> dict[str, float]:
    out: dict[str, float] = {}
    for p in region["places"]:
        f = ROOT / "public" / "data" / p["slug"] / "cropland_cells.json"
        if not f.exists():
            raise SystemExit(f"missing {f}; run scripts/build_cropland.py for every place first")
        out[norm_name(p["psa_name"])] = sum(json.loads(f.read_text())["barangay_ha"].values())
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--shares", help="scenario employment shares agriculture,industry,services (e.g. 0.30,0.18,0.52)")
    ap.add_argument("--out", type=Path, default=OUT)
    args = ap.parse_args()
    scenario = [float(x) for x in args.shares.split(",")] if args.shares else None

    ctrl = json.loads(CONTROLS.read_text())
    nos = json.loads(NOSEPT.read_text())
    region = json.loads(REGION.read_text())
    pop = read_population_15plus()
    crop = cropland_ha_by_lgu(region)

    lfs = ctrl["lfs_employed_2024p_thousands"]
    e_rest = sum(lfs["negros_occidental_excl_bacolod"].values()) * 1000
    e_bac = sum(lfs["bacolod_city"].values()) * 1000
    registered = {norm_name(k): v for k, v in nos["lgu_jobs"].items()}
    bac_key = norm_name("CITY OF BACOLOD (Capital)")
    registered[bac_key] = sum(nos["province_industry_jobs"].values()) - sum(nos["lgu_jobs"].values())

    keys = [k for k in pop if k != bac_key]
    missing = [k for k in keys if k not in registered]
    if missing or len(keys) != 31:
        raise SystemExit(f"LGU matching failed: {len(keys)} workbook LGUs, unmatched {missing}")
    names = {norm_name(p["psa_name"]): p for p in region["places"]}

    pop15_rest = sum(pop[k]["age15plus"] for k in keys)
    reg_rest = sum(registered[k] for k in keys)
    unreg_rest = e_rest - reg_rest
    lgus: dict[str, dict[str, Any]] = {}
    for k in keys:
        share = pop[k]["age15plus"] / pop15_rest
        unreg = unreg_rest * share
        lgus[k] = {"employed_residents": e_rest * share, "registered_jobs": registered[k], "unregistered_jobs": unreg,
                   "jobs": registered[k] + unreg}
    unreg_bac = e_bac - registered[bac_key]
    lgus[bac_key] = {"employed_residents": float(e_bac), "registered_jobs": registered[bac_key],
                     "unregistered_jobs": unreg_bac, "jobs": float(e_bac)}
    if min(v["unregistered_jobs"] for v in lgus.values()) < 0:
        raise SystemExit("registered jobs exceed controlled employment somewhere; check the sources")

    order = keys + [bac_key]
    shares_p, path = province_shares(ctrl, scenario)
    sectors_out: dict[str, Any] | None = None
    notes: list[str] = []
    if shares_p is None:
        notes.append("Sector split not run: no LFS industry shares or RLP factors in config/employment_controls.json.")
    else:
        e_total = e_rest + e_bac
        ind_frac = industry_share_of_registered(nos["province_industry_jobs"])
        ag_reg = nos["province_industry_jobs"]["agriculture"]
        seed = []
        for k in order:
            reg_non_ag = max(registered[k] - (ag_reg * registered[k] / sum(registered.values())), 0.0)
            unreg_non_ag = lgus[k]["unregistered_jobs"]
            seed.append([
                max(crop[k], 1e-6),                                   # agriculture follows cropland
                (reg_non_ag + 0.1 * unreg_non_ag) * ind_frac,         # industry follows registered industry mix
                (reg_non_ag + 0.1 * unreg_non_ag) * (1 - ind_frac),   # services likewise
            ])
        rows = [lgus[k]["jobs"] for k in order]
        cols = [e_total * shares_p[s] for s in SECTORS]
        fitted = em.rake(seed, rows, cols)
        sectors_out = {}
        for k, row in zip(order, fitted):
            lgus[k]["sector_jobs"] = dict(zip(SECTORS, row))
            ha = crop[k]
            lgus[k]["agriculture_jobs_per_cropland_ha"] = (row[0] / ha) if ha > 0 else None
        sectors_out = {"employment_shares": shares_p, "path": path}
        if path == "scenario":
            notes.append("SCENARIO shares supplied on the command line; not an estimate. Do not use as a source.")
        ag_per_ha = lgus_ag = sum(lgus[k]["sector_jobs"]["agriculture"] for k in order) / max(sum(crop.values()), 1e-6)
        notes.append(f"Province agriculture jobs per cropland hectare: {ag_per_ha:.2f} (plausibility check).")

    t1 = json.loads((ROOT / "config" / "employment_lfs_table1.json").read_text())["areas"]
    unc = {k: t1[k]["labor_force_thousands"]["2024f"]["cv_percent"] for k in ("negros_occidental_excl_bacolod", "bacolod_city")}
    payload = {
        "method": "docs/employment-methodology.md",
        "control_uncertainty_cv_percent": {**unc, "note": "LFS sampling CV of the labor force (Table 1, 2024f); the employed "
                                           "totals carry about the same relative error at one standard error"},
        "path": path,
        "controls": {"employed_rest_of_province": e_rest, "employed_bacolod": e_bac,
                     "source": "PSA NIR Quickstat Oct 2026, LFS 2024P (nir-quickstat-2026-10)"},
        "notes": notes,
        "sectors": sectors_out,
        "lgus": {names[k]["slug"]: {kk: (round(vv, 1) if isinstance(vv, float) else vv) for kk, vv in v.items()
                                    if kk != "sector_jobs"} | (
            {"sector_jobs": {s: round(x, 1) for s, x in v["sector_jobs"].items()}} if "sector_jobs" in v else {})
            | {"cropland_ha": round(crop[k], 1)} for k, v in lgus.items()},
        "tier": "B (modelled from tier A sources)",
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, indent=1, ensure_ascii=False), encoding="utf-8")
    tot = sum(v["jobs"] for v in lgus.values())
    print(f"{len(lgus)} LGUs; jobs total {tot:,.0f} (controls {e_rest + e_bac:,}); path {path}; wrote {args.out}")
    for n in notes:
        print(" -", n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
