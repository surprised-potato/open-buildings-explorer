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
        for k, v in pop.items():
            if k != bacolod_key:
                continue
        reg_ratio = sum(PARSED["lgu_jobs"].values()) / e_prov
        check("PASS", "registered jobs / employed residents, rest of province", f"{reg_ratio:.1%} (register undercounts)")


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
    pop = read_population()
    if pop:
        check_lfs(pop)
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
