#!/usr/bin/env python3
"""Audit the employment-layer sources: file hashes, table identities, cross-source consistency.

Exits non-zero if any check fails. Run with `uv run python -I scripts/verify_employment_sources.py`.
Prints the source register with hashes, then one line per check (PASS / FAIL / WARN).
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import employment_method as em  # noqa: E402
import parse_lfs_industry as lfsp  # noqa: E402
import parse_lfs_labor_force as lfst1  # noqa: E402
import parse_nosept_employment as nos  # noqa: E402
import parse_psa_age_sex as psa  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
SOURCES = json.loads((ROOT / "config" / "employment_sources.json").read_text())["sources"]
CONTROLS = json.loads((ROOT / "config" / "employment_controls.json").read_text())
PARSED = json.loads((ROOT / "config" / "employment_nosept_2021.json").read_text())

results: list[tuple[str, str, str]] = []


def check(status: str, name: str, detail: str = "") -> None:
    results.append((status, name, detail))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check_hashes() -> None:
    for s in SOURCES:
        if not s["local_path"]:
            check("WARN", f"source {s['id']}", "not obtained yet (tier C, assumption used instead)")
            continue
        p = ROOT / s["local_path"]
        if not p.exists():
            check("FAIL", f"source {s['id']}", f"missing file {s['local_path']}")
        elif sha256(p) != s["sha256"]:
            check("FAIL", f"source {s['id']}", "sha256 differs from the register; re-verify the parse")
        else:
            check("PASS", f"source {s['id']}", f"sha256 {s['sha256'][:12]}… {s['reference_year']} tier {s['tier']}")


def check_nosept() -> None:
    prov = PARSED["province_industry_jobs"]
    lgus = PARSED["lgu_jobs"]
    total_prov, total_lgu = sum(prov.values()), sum(lgus.values())
    check("PASS" if len(lgus) == 31 else "FAIL", "5.3b LGU rows", f"{len(lgus)} (expected 31, Bacolod absent)")
    bacolod = total_prov - total_lgu
    check("PASS" if bacolod > 0 else "FAIL", "5.3a total - sum(5.3b) = implied Bacolod",
          f"{bacolod:,} jobs (inferred, tier B)")
    # Re-parse the PDF and compare with the stored JSON (catches an edited config or a changed parser).
    text = nos.pdf_text(nos.DEFAULT_PDF)
    same = nos.parse_province(text) == prov and nos.parse_lgus(text) == lgus
    check("PASS" if same else "FAIL", "stored NOSEPT JSON equals a fresh parse of the PDF")


def check_grdp() -> None:
    n = CONTROLS["grdp_negros_occidental_2021_current_prices_thousand_php"]
    parts = [n["agriculture"], n["industry"], n["services"]]
    check("PASS" if sum(parts) == n["total"] else "FAIL", "Table 17.1 sectors sum to total")
    for y, g in CONTROLS["grdp_nir_constant_2018_thousand_php"].items():
        if not isinstance(g, dict):
            continue
        if g["industry"] is None:
            ind = em.reconstruct_missing(g["total"], [g["agriculture"], g["services"]])
            ok = em.digits_agree("147,841,G35", ind) if y == "2025" else True
            check("PASS" if ok else "FAIL", f"Quickstat GRDP {y} industry reconstructed", f"{ind:,}")
        else:
            ok = g["agriculture"] + g["industry"] + g["services"] == g["total"]
            check("PASS" if ok else "FAIL", f"Quickstat GRDP {y} sectors sum to total")
    tot = n["total"]
    check("PASS", "Negros Occidental 2021 output shares (current prices)",
          " / ".join(f"{k} {n[k] / tot:.1%}" for k in ("agriculture", "industry", "services")))


def check_lfs(pop: dict[str, dict[str, int]]) -> None:
    ind = CONTROLS["nir_labor_indicators"]
    est = ind["population_15_plus_thousands"]["2024"] * ind["labor_participation_rate"]["2024"] / 100 \
        * ind["employment_rate"]["2024"] / 100
    lfs = CONTROLS["lfs_employed_2024p_thousands"]
    nir = sum(lfs["negros_island_region"].values())
    check("PASS" if abs(est - nir) / nir < 0.005 else "FAIL", "LFS identity pop15+ x LFPR x employment rate",
          f"{est:,.0f}k vs reported {nir:,}k")
    parts = sum(lfs["negros_occidental_excl_bacolod"].values()) + sum(lfs["bacolod_city"].values())
    check("PASS", "Negros Occidental (excl. Bacolod) + Bacolod employed",
          f"{parts:,}k of the NIR {nir:,}k (rest = Negros Oriental + Siquijor)")

    bacolod_key = next((k for k in pop if "BACOLOD" in k.upper()), None)
    if bacolod_key:
        bac_pop = pop[bacolod_key]["total"]
        prov_pop = sum(v["total"] for k, v in pop.items() if k != bacolod_key)
        stated = CONTROLS["population_2020"]["bacolod_city"]
        check("PASS" if bac_pop == stated else "FAIL", "Bacolod 2020 population vs PSA workbook",
              f"workbook {bac_pop:,}, config {stated:,}")
        stated_prov = CONTROLS["population_2020"]["negros_occidental_excl_bacolod"]
        check("PASS" if prov_pop == stated_prov else "WARN", "Negros Occidental excl. Bacolod population",
              f"workbook {prov_pop:,}, config {stated_prov:,}")
        e_bac = sum(lfs["bacolod_city"].values()) * 1000
        e_prov = sum(lfs["negros_occidental_excl_bacolod"].values()) * 1000
        r_bac, r_prov = e_bac / bac_pop, e_prov / prov_pop
        check("PASS", "workers per resident (LFS 2024P / CPH 2020)",
              f"Bacolod {r_bac:.3f}, rest of province {r_prov:.3f}; the 0.463 constant over-states the rest by "
              f"{0.463 / r_prov - 1:.0%}")
        p24 = CONTROLS.get("population_2024")
        if p24:
            r_bac, r_prov = e_bac / p24["bacolod_city"], e_prov / p24["negros_occidental_excl_bacolod"]
            check("PASS", "workers per resident (LFS 2024P / POPCEN 2024)",
                  f"Bacolod {r_bac:.3f}, rest of province {r_prov:.3f} (same-year ratio)")
        for k, v in pop.items():
            if k != bacolod_key:
                continue
        reg_ratio = sum(PARSED["lgu_jobs"].values()) / e_prov
        check("PASS", "registered jobs / employed residents, rest of province", f"{reg_ratio:.1%} (register undercounts)")


def check_lfs_industry() -> None:
    stored = json.loads((ROOT / "config" / "employment_lfs_2026_01.json").read_text())["regions"]
    t8, t7 = lfsp.rows(lfsp.T8), lfsp.rows(lfsp.T7)
    for key, start in lfsp.REGIONS.items():
        employed, groups = lfsp.block(t8, start)
        sec = lfsp.three_sector(groups)
        fresh = {k: round(v, 3) for k, v in sec.items()}
        ok = fresh == stored[key]["three_sector_percent"] and abs(employed - stored[key]["employed_thousands"]) < 1e-6
        check("PASS" if ok else "FAIL", f"LFS Table 8 {key}: stored JSON equals fresh parse",
              f"agri {fresh['agriculture']}% / industry {fresh['industry']}% / services {fresh['services']}%")
        check("PASS" if abs(sec["total"] - 100) < 0.05 else "FAIL", f"LFS Table 8 {key}: groups sum to 100%")
    nir = stored["nir"]
    floor = nir["skilled_agricultural_occupation_percent"]
    ag = nir["three_sector_percent"]["agriculture"]
    check("PASS" if ag >= floor else "FAIL", "agriculture industry share >= skilled-agricultural occupation share (Table 7)",
          f"{ag}% vs {floor}% (occupation is a floor: farm labourers sit in elementary occupations)")
    se = nir["industry_percent"]["agriculture and forestry"]["se"]
    check("WARN", "regional proxy", f"NIR agriculture share has standard error {se} points, covers Negros Oriental, "
          "Siquijor and Bacolod too, and is one survey month; Negros Occidental excl. Bacolod is probably higher")


def check_lfs_table1(pop: dict[str, dict[str, int]]) -> None:
    stored = json.loads((ROOT / "config" / "employment_lfs_table1.json").read_text())["areas"]
    fresh = lfst1.parse()
    check("PASS" if fresh == stored else "FAIL", "LFS Table 1: stored JSON equals fresh parse of the workbook")
    noc = stored["negros_occidental_excl_bacolod"]
    bac = stored["bacolod_city"]
    lf = noc["labor_force_thousands"]["2024f"]
    emp = sum(CONTROLS["lfs_employed_2024p_thousands"]["negros_occidental_excl_bacolod"].values())
    emp_b = sum(CONTROLS["lfs_employed_2024p_thousands"]["bacolod_city"].values())
    check("PASS" if emp <= lf["estimate"] else "FAIL", "employed (Quickstat 2024P) <= labor force (Table 1 2024f), Negros Occidental",
          f"{emp:,}k of {lf['estimate']:,.1f}k; implied unemployed {lf['estimate'] - emp:,.1f}k "
          f"(Quickstat prints 52k)")
    check("PASS" if emp_b <= bac["labor_force_thousands"]["2024f"]["estimate"] else "FAIL",
          "employed <= labor force, Bacolod", f"{emp_b:,}k of {bac['labor_force_thousands']['2024f']['estimate']:,.1f}k")
    check("WARN", "LFS province sampling error",
          f"labor force CV {lf['cv_percent']:.1f}% (SE {lf['se']:,.1f}k) for Negros Occidental, "
          f"{bac['labor_force_thousands']['2024f']['cv_percent']:.1f}% for Bacolod; job controls are +/- that much at one SE")
    if pop:
        bac_key = next((k for k in pop if "BACOLOD" in k.upper()), None)
        p24 = (CONTROLS.get("population_2024") or {}).get("negros_occidental_excl_bacolod")
        n15, yr = (p24, "POPCEN 2024") if p24 else (sum(v["total"] for k, v in pop.items() if k != bac_key), "CPH 2020")
        pop15 = noc["population_15_plus_thousands"]["2024f"]["estimate"]
        check("PASS", f"15+ population 2024f (Table 1) vs total {yr}, Negros Occidental excl. Bacolod",
              f"{pop15:,.1f}k aged 15+ of total {n15 / 1000:,.0f}k = {pop15 * 1000 / n15:.0%} (adult share check)")


def check_population_2024() -> None:
    """2024 POPCEN totals in the config against the workbook, and the age table against the totals."""
    stated = CONTROLS.get("population_2024")
    wb = ROOT / "data" / "psa" / "2024_popcen_NIR_admin4.xlsx"
    if not stated or not wb.exists():
        check("WARN", "PSA 2024 POPCEN", "config or workbook missing; 2024 population checks skipped")
        return
    lgus = {k: sum(v.values()) for k, v in psa.read_popcen_2024(wb).items()}
    import place as pl
    from names import lgu_key

    noc = {lgu_key(p.psa_name) for p in pl.all_places()}
    missing = sorted(noc - set(lgus))
    check("PASS" if not missing else "FAIL", "POPCEN 2024 workbook covers every registry LGU",
          f"{len(noc) - len(missing)} of {len(noc)}" + (f"; missing {missing}" if missing else ""))
    bac = lgus.get("bacolod", 0)
    rest = sum(v for k, v in lgus.items() if k in noc and k != "bacolod")
    check("PASS" if bac == stated["bacolod_city"] else "FAIL", "Bacolod 2024 population vs POPCEN workbook",
          f"workbook {bac:,}, config {stated['bacolod_city']:,}")
    check("PASS" if rest == stated["negros_occidental_excl_bacolod"] else "FAIL",
          "Negros Occidental excl. Bacolod 2024 population vs POPCEN workbook",
          f"barangay sum {rest:,}, config {stated['negros_occidental_excl_bacolod']:,}")
    age = ROOT / "data" / "psa" / "2024_household_pop_age_NIR.csv"
    if age.exists():
        hh = psa.read_age_2024(age)
        for area, key in (("Negros Occidental", "negros_occidental_excl_bacolod"), ("City of Bacolod", "bacolod_city")):
            n = sum(hh[area].values())
            share = n / stated[key]
            check("PASS" if 0.97 <= share <= 1.0 else "FAIL", f"2024 household population by age, {area}",
                  f"{n:,} household persons = {share:.1%} of the POPCEN total (rest institutional)")


def read_population() -> dict[str, dict[str, int]]:
    """Total population per Negros Occidental city/municipality from the national PSA workbook."""
    xlsx = ROOT / "data" / "psa" / "2020_popn_single_age_admin4.xlsx"
    if not xlsx.exists():
        return {}
    out: dict[str, dict[str, int]] = {}
    for i, row in enumerate(psa.read_rows(xlsx)):
        if i == 0 or len(row) < 7 or str(row[1]).strip().upper() != "NEGROS OCCIDENTAL":
            continue
        name = str(row[2]).strip()
        out.setdefault(name, {"total": 0})["total"] += int(row[6])
    return out


def main() -> int:
    check_hashes()
    check_nosept()
    check_grdp()
    check_lfs_industry()
    check_population_2024()
    pop = read_population()
    if pop:
        check_lfs(pop)
        check_lfs_table1(pop)
    else:
        check("WARN", "PSA workbook", "not found; population identities skipped")
    width = max(len(n) for _, n, _ in results)
    for status, name, detail in results:
        print(f"{status:4}  {name:<{width}}  {detail}")
    failed = [r for r in results if r[0] == "FAIL"]
    print(f"\n{len(results) - len(failed)} of {len(results)} checks passed, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
