#!/usr/bin/env python3
"""Province-wide jobs per LGU: totals from LFS controls, sector split by raking (docs/employment-methodology.md).

Inputs : config/employment_controls.json, config/employment_nosept_2021.json, config/employment_lfs_*.json,
         the PSA 2020 age workbook (15+ shares) and the 2024 POPCEN workbook (LGU totals), public/data/<place>/cropland_cells.json for every place (scripts/build_cropland.py)
Output : public/data/_region/employment.json

Sectors: agriculture_forestry (placed on cropland cells), fishing (placed on water-edge cells), industry, services
(placed on buildings). Totals always run. The split uses LFS Table 8 shares (controls.sector_employment_shares); the RLP
bridge (controls.rlp_by_sector) is the fallback. Three runs (low / central / high) use the published sampling errors:
agriculture and fishing shares +/- 1.96 SE (Table 8) and employment totals +/- 1.96 CV (Table 1).
`--shares ag,industry,services` runs a labelled scenario (path "scenario") and never replaces real controls.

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
TABLE1 = ROOT / "config" / "employment_lfs_table1.json"
XLSX = ROOT / "data" / "psa" / "2020_popn_single_age_admin4.xlsx"
POPCEN_2024 = ROOT / "data" / "psa" / "2024_popcen_NIR_admin4.xlsx"
REGION = ROOT / "regions" / "negros-occidental.json"
OUT = ROOT / "public" / "data" / "_region" / "employment.json"

SECTORS = ("agriculture_forestry", "fishing", "industry", "services")
INDUSTRY_SECTIONS = ("mining", "manufacturing", "utilities", "water_waste", "construction")
NON_AG_SECTIONS_REGISTER = (
    "mining", "manufacturing", "utilities", "water_waste", "construction", "trade", "transport", "food_lodging",
    "information", "finance", "real_estate", "professional", "admin_support", "education", "health", "arts",
    "other_services")
Z95 = 1.96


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
    if POPCEN_2024.exists():  # the LFS controls are 2024: scale each LGU's 15+ count by its 2020 -> 2024 growth
        p24 = {k: sum(v.values()) for k, v in psa.read_popcen_2024(POPCEN_2024).items()}
        for k, rec in out.items():
            new = next((t for n, t in p24.items() if norm_name(n) == k), None)
            if new is None:
                raise SystemExit(f"{k} missing from {POPCEN_2024.name}")
            rec["age15plus"] = round(rec["age15plus"] * new / rec["total"])
            rec["total"] = new
    return out


def industry_share_of_registered(province: dict[str, int]) -> float:
    non_ag = sum(province[k] for k in NON_AG_SECTIONS_REGISTER)
    return sum(province[k] for k in INDUSTRY_SECTIONS) / non_ag


def lfs_shares(ctrl: dict[str, Any]) -> tuple[dict[str, float], dict[str, float]]:
    """(shares by SECTORS as fractions, standard errors as fractions) from LFS Table 8."""
    ref = ctrl["sector_employment_shares"]
    reg = json.loads((ROOT / ref["file"]).read_text())["regions"][ref["region"]]
    ind = reg["industry_percent"]
    three = reg["three_sector_percent"]
    pct = {
        "agriculture_forestry": ind["agriculture and forestry"]["percent"],
        "fishing": ind["fishing and aquaculture"]["percent"],
        "industry": three["industry"],
        "services": three["services"],
    }
    se = {"agriculture_forestry": ind["agriculture and forestry"]["se"] / 100,
          "fishing": ind["fishing and aquaculture"]["se"] / 100}
    return em.shares(pct), se


def split_agriculture(three: dict[str, float], fishing_fraction: float) -> dict[str, float]:
    ag = three["agriculture"]
    return {"agriculture_forestry": ag * (1 - fishing_fraction), "fishing": ag * fishing_fraction,
            "industry": three["industry"], "services": three["services"]}


def province_shares(ctrl: dict[str, Any], scenario: list[float] | None
                    ) -> tuple[dict[str, float] | None, dict[str, float], str]:
    """(shares by SECTORS, standard errors, path)."""
    if ctrl.get("sector_employment_shares"):
        lfs, se = lfs_shares(ctrl)
        fish_frac = lfs["fishing"] / (lfs["fishing"] + lfs["agriculture_forestry"])
    else:
        lfs, se, fish_frac = None, {}, 0.0
    if scenario is not None:
        three = em.shares(dict(zip(("agriculture", "industry", "services"), scenario)))
        return split_agriculture(three, fish_frac), {}, "scenario"
    if lfs is not None:
        return lfs, se, "lfs-regional"
    if ctrl.get("rlp_by_sector"):
        g = ctrl["grdp_negros_occidental_2021_current_prices_thousand_php"]
        gs = em.shares({k: g[k] for k in ("agriculture", "industry", "services")})
        return split_agriculture(em.employment_shares_from_gdp(gs, ctrl["rlp_by_sector"]["rlp"]), 0.0), {}, "rlp-bridge"
    return None, {}, "none"


def shift_shares(shares: dict[str, float], se: dict[str, float], z: float) -> dict[str, float]:
    """Move agriculture and fishing by z standard errors; industry and services absorb the change pro rata."""
    out = dict(shares)
    for k, s in se.items():
        out[k] = max(shares[k] + z * s, 0.0)
    rest = 1.0 - out["agriculture_forestry"] - out["fishing"]
    base = shares["industry"] + shares["services"]
    out["industry"] = rest * shares["industry"] / base
    out["services"] = rest * shares["services"] / base
    return out


def place_inputs(region: dict[str, Any]) -> tuple[dict[str, float], dict[str, float]]:
    """(cropland hectares, fishing anchor weight) per LGU key."""
    crop: dict[str, float] = {}
    fish: dict[str, float] = {}
    for p in region["places"]:
        f = ROOT / "public" / "data" / p["slug"] / "cropland_cells.json"
        if not f.exists():
            raise SystemExit(f"missing {f}; run scripts/build_cropland.py for every place first")
        d = json.loads(f.read_text())
        k = norm_name(p["psa_name"])
        crop[k] = sum(d["barangay_ha"].values())
        fish[k] = sum(c[2] for c in d.get("fishing_cells", []))
    return crop, fish


def lgu_totals(e_rest: float, e_bac: float, pop: dict[str, dict[str, int]], registered: dict[str, float],
               keys: list[str], bac_key: str) -> dict[str, dict[str, float]]:
    pop15_rest = sum(pop[k]["age15plus"] for k in keys)
    unreg_rest = e_rest - sum(registered[k] for k in keys)
    out: dict[str, dict[str, float]] = {}
    for k in keys:
        share = pop[k]["age15plus"] / pop15_rest
        out[k] = {"employed_residents": e_rest * share, "registered_jobs": float(registered[k]),
                  "unregistered_jobs": unreg_rest * share, "jobs": registered[k] + unreg_rest * share}
    out[bac_key] = {"employed_residents": e_bac, "registered_jobs": float(registered[bac_key]),
                    "unregistered_jobs": e_bac - registered[bac_key], "jobs": e_bac}
    if min(v["unregistered_jobs"] for v in out.values()) < 0:
        raise SystemExit("registered jobs exceed controlled employment somewhere; check the sources")
    return out


def split_sectors(totals: dict[str, dict[str, float]], order: list[str], shares: dict[str, float],
                  crop: dict[str, float], fish: dict[str, float], registered: dict[str, float],
                  province_register: dict[str, int]) -> dict[str, dict[str, float]]:
    ind_frac = industry_share_of_registered(province_register)
    ag_reg_frac = province_register["agriculture"] / sum(province_register.values())
    seed = []
    for k in order:
        reg_non_ag = registered[k] * (1 - ag_reg_frac)
        base = reg_non_ag + 0.1 * totals[k]["unregistered_jobs"]
        seed.append([max(crop[k], 1e-6), max(fish[k], 1e-6), base * ind_frac, base * (1 - ind_frac)])
    rows = [totals[k]["jobs"] for k in order]
    e_total = sum(rows)
    cols = [e_total * shares[s] for s in SECTORS]
    fitted = em.rake(seed, rows, cols)
    return {k: dict(zip(SECTORS, row)) for k, row in zip(order, fitted)}


def cell_jobs(total: float, weights: list[float]) -> list[float]:
    """Spread an LGU total over cells in proportion to their weights (hectares or shore weight)."""
    w = sum(weights)
    return [total * x / w for x in weights] if w > 0 else [0.0 for _ in weights]


def write_place_slice(slug: str, rec: dict[str, Any], payload: dict[str, Any]) -> None:
    """public/data/<slug>/employment.json: the LGU's figures plus jobs per cropland / fishing cell and per barangay,
    in the same order as cropland_cells.json, for the network and mobility stages and the web layer."""
    d = json.loads((ROOT / "public" / "data" / slug / "cropland_cells.json").read_text())
    names = d["barangays"]
    sj = rec["sector_jobs"]
    crop = cell_jobs(sj["agriculture_forestry"], [c[2] for c in d["cells"]])
    fish = cell_jobs(sj["fishing"], [c[2] for c in d.get("fishing_cells", [])])
    by_brgy: dict[str, dict[str, float]] = {}
    for c, j in zip(d["cells"], crop):
        by_brgy.setdefault(names[c[3]], {"agriculture_forestry": 0.0, "fishing": 0.0})["agriculture_forestry"] += j
    for c, j in zip(d.get("fishing_cells", []), fish):
        by_brgy.setdefault(names[c[3]], {"agriculture_forestry": 0.0, "fishing": 0.0})["fishing"] += j
    ratio = {b: {s: (rec["range"][b][s] / sj[s] if sj[s] > 0 else 1.0) for s in SECTORS} for b in ("low", "high")} \
        if "range" in rec else None
    out = {
        "source": "scripts/build_employment.py (docs/employment-methodology.md); modelled, tier B",
        "path": payload["path"],
        "lgu": rec,
        "range_ratio": ratio,
        "cropland_cell_jobs": [round(j, 2) for j in crop],
        "fishing_cell_jobs": [round(j, 2) for j in fish],
        "barangay_jobs": {k: {kk: round(vv, 1) for kk, vv in v.items()} for k, v in sorted(by_brgy.items())},
    }
    (ROOT / "public" / "data" / slug / "employment.json").write_text(
        json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--shares", help="scenario employment shares agriculture,industry,services (e.g. 0.30,0.18,0.52)")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--place", help="ignored: the estimate is province-wide and writes every place's slice")
    ap.add_argument("--skip-audit", action="store_true", help="do not run verify_employment_sources.py first")
    args = ap.parse_args()
    if not args.skip_audit:
        import verify_employment_sources as audit
        if audit.main() != 0:
            raise SystemExit("source audit failed; fix the sources before estimating (scripts/verify_employment_sources.py)")
    scenario = [float(x) for x in args.shares.split(",")] if args.shares else None

    ctrl = json.loads(CONTROLS.read_text())
    nos = json.loads(NOSEPT.read_text())
    region = json.loads(REGION.read_text())
    t1 = json.loads(TABLE1.read_text())["areas"]
    pop = read_population_15plus()
    crop, fish = place_inputs(region)

    lfs = ctrl["lfs_employed_2024p_thousands"]
    e_rest = sum(lfs["negros_occidental_excl_bacolod"].values()) * 1000.0
    e_bac = sum(lfs["bacolod_city"].values()) * 1000.0
    cv = {k: t1[k]["labor_force_thousands"]["2024f"]["cv_percent"] / 100 for k in ("negros_occidental_excl_bacolod", "bacolod_city")}
    registered = {norm_name(k): float(v) for k, v in nos["lgu_jobs"].items()}
    bac_key = norm_name("CITY OF BACOLOD (Capital)")
    registered[bac_key] = float(sum(nos["province_industry_jobs"].values()) - sum(nos["lgu_jobs"].values()))

    keys = [k for k in pop if k != bac_key]
    missing = [k for k in keys if k not in registered or k not in crop]
    if missing or len(keys) != 31:
        raise SystemExit(f"LGU matching failed: {len(keys)} workbook LGUs, unmatched {missing}")
    order = keys + [bac_key]
    slug = {norm_name(p["psa_name"]): p["slug"] for p in region["places"]}

    shares, se, path = province_shares(ctrl, scenario)
    runs: dict[str, dict[str, Any]] = {}
    for name, z in (("low", -Z95), ("central", 0.0), ("high", Z95)):
        if name != "central" and path != "lfs-regional":
            continue
        totals = lgu_totals(e_rest * (1 + z * cv["negros_occidental_excl_bacolod"]),
                            e_bac * (1 + z * cv["bacolod_city"]), pop, registered, keys, bac_key)
        sectors = None
        if shares is not None:
            sectors = split_sectors(totals, order, shift_shares(shares, se, z) if se else shares, crop, fish,
                                    registered, nos["province_industry_jobs"])
        runs[name] = {"totals": totals, "sectors": sectors}

    notes: list[str] = []
    central = runs["central"]
    if central["sectors"] is None:
        notes.append("Sector split not run: no LFS industry shares or RLP factors in config/employment_controls.json.")
    if path == "scenario":
        notes.append("SCENARIO shares supplied on the command line; not an estimate. Do not use as a source.")
    if central["sectors"] is not None:
        ag = sum(v["agriculture_forestry"] for v in central["sectors"].values())
        per_ha = ag / max(sum(crop.values()), 1e-6)
        notes.append(f"Agriculture and forestry persons per WorldCover cropland hectare: {per_ha:.2f} (central). "
                     "No sourced band yet (needs the PSA Census of Agriculture and Fisheries); reported, not judged.")

    def r1(x: float) -> float:
        return round(x, 1)

    lgus_out: dict[str, Any] = {}
    for k in order:
        t = central["totals"][k]
        rec: dict[str, Any] = {kk: r1(v) for kk, v in t.items()}
        rec["cropland_ha"] = r1(crop[k])
        rec["fishing_anchor_weight"] = r1(fish[k])
        if central["sectors"] is not None:
            rec["sector_jobs"] = {s: r1(v) for s, v in central["sectors"][k].items()}
            rec["agriculture_forestry_per_cropland_ha"] = (
                round(central["sectors"][k]["agriculture_forestry"] / crop[k], 3) if crop[k] > 0 else None)
        if "low" in runs and runs["low"]["sectors"] is not None:
            rec["range"] = {b: {"jobs": r1(runs[b]["totals"][k]["jobs"]),
                                **{s: r1(runs[b]["sectors"][k][s]) for s in SECTORS}} for b in ("low", "high")}
        lgus_out[slug[k]] = rec

    payload = {
        "method": "docs/employment-methodology.md",
        "path": path,
        "sectors": list(SECTORS),
        "employment_shares": shares,
        "share_standard_errors": se,
        "controls": {"employed_rest_of_province": e_rest, "employed_bacolod": e_bac,
                     "cv": cv, "source": "PSA LFS 2024P (nir-quickstat-2026-10), CV from LFS Table 1 2024f"},
        "uncertainty": "low/high = central -/+ 1.96 x published standard errors of the agriculture and fishing shares "
                       "(LFS Table 8) and of the employment totals (LFS Table 1 CV); sampling error only",
        "placement": {"agriculture_forestry": "cropland cells, by hectares", "fishing": "water-edge cells, by weight",
                      "industry": "buildings", "services": "buildings"},
        "notes": notes,
        "lgus": lgus_out,
        "tier": "B (modelled from tier A sources)",
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, indent=1, ensure_ascii=False), encoding="utf-8")
    if central["sectors"] is not None and not scenario:
        for p in region["places"]:
            write_place_slice(p["slug"], lgus_out[p["slug"]], payload)
    tot = sum(v["jobs"] for v in central["totals"].values())
    print(f"{len(order)} LGUs; jobs total {tot:,.0f} (controls {e_rest + e_bac:,.0f}); path {path}; wrote {args.out}")
    for n in notes:
        print(" -", n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
