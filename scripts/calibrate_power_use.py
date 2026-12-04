#!/usr/bin/env python3
"""Apply each utility's reported sales to the per-building demand weights -> public/data/_region/power_use.json.

Reads building_power.json of every LGU (scripts/estimate_building_power.py), the utility tables in
overrides/_region/power_use/ (NOSEPT 2022 Table 13.2 and the NONECO PSPP), and writes the kWh-per-weight factors per utility
and class, MWh per LGU, class and barangay, and checks against what the utilities report (customers, NONECO substations).
kWh of a building = its weight (building_power.bin) x factors[class] of the utility serving its LGU.
Run: uv run scripts/calibrate_power_use.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import power_use as pu  # noqa: E402
from names import match_key  # noqa: E402

DATA = pu.REPO / "public" / "data"
OUT = DATA / "_region" / "power_use.json"


def load_places(data: Path = DATA) -> dict[str, dict]:
    return {p.parent.name: json.loads(p.read_text(encoding="utf-8")) for p in sorted(data.glob("*/building_power.json"))}


def build(places: dict[str, dict], lgu_utility: dict[str, str], sales: dict[str, dict], substations: list[dict[str, str]]) -> dict:
    cal = pu.calibrate({k: v["weightSum"] for k, v in places.items()}, lgu_utility, sales)
    lgus: dict[str, dict] = {}
    for slug, meta in places.items():
        u = lgu_utility.get(slug)
        if u not in cal:
            lgus[slug] = {"utility": None, "mwh": [0.0] * 4, "note": "no utility totals: weights only"}
            continue
        f = cal[u]["factors"]
        per_b = {b: [round(w[c] * f[c] / 1000.0, 2) for c in range(4)] for b, w in meta["perBarangay"].items()}
        mwh = [round(meta["weightSum"][c] * f[c] / 1000.0, 1) for c in range(4)]
        lgus[slug] = {"utility": u, "mwh": mwh, "totalMwh": round(sum(mwh), 1), "perBarangayMwh": per_b}
    # checks: allocated MWh per building and customer of each class, against the utility's reported MWh per customer
    checks: dict[str, dict] = {"perCustomer": {}, "substations": {}}
    for u, s in sales.items():
        n_b = [0] * 4
        for slug, meta in places.items():
            if lgu_utility.get(slug) == u:
                for c in range(4):
                    n_b[pu.effective_class(s["hasPublic"], c)] += meta["buildings"][c]
        row = {}
        for c in range(3):
            cust = s["customers"][c]
            row[pu.CLASSES[c]] = {"reportedKwhPerCustomer": round(s["mwh"][c] * 1000 / cust) if cust else None, "customers": cust, "buildingsOfClass": n_b[c]}
        checks["perCustomer"][u] = row
    peaks = [r for r in substations if r["utility"] == "NONECO"]
    if peaks:
        total_peak = sum(float(r["peak_mw"]) for r in peaks)
        keyed = {match_key(slug.replace("-", " ")): slug for slug in places}
        rows, matched_mwh, matched_peak = [], 0.0, 0.0
        for r in peaks:
            slug = keyed.get(match_key(r["substation"]))
            if slug and lgus.get(slug, {}).get("totalMwh"):
                rows.append((r["substation"], slug, float(r["peak_mw"]), lgus[slug]["totalMwh"]))
                matched_mwh += lgus[slug]["totalMwh"]
                matched_peak += float(r["peak_mw"])
        checks["substations"] = {
            "note": ("Indicative only: each substation compared with the LGU of the same name, which also draws on neighbouring "
                     "substations (Lopez has no matching LGU; E.B. Magalona and Calatrava have no substation of their own)."),
            "rows": [{"substation": a, "lgu": b, "peakMw": p, "allocatedMwh": m, "shareOfPeak": round(p / matched_peak, 3),
                      "shareOfMwh": round(m / matched_mwh, 3)} for a, b, p, m in rows],
            "totalPeakMw": round(total_peak, 2),
        }
    return {
        "referenceYear": max((s["year"] for s in sales.values()), default=None),
        "classes": pu.CLASSES,
        "utilities": {u: {**cal[u], "unallocatedMwh": sales[u]["unallocated"], "assumedShares": sales[u]["assumedShares"],
                          "lgus": sorted(k for k, v in lgu_utility.items() if v == u)} for u in cal},
        "lgus": lgus,
        "checks": checks,
        "notes": ["kWh of a building = weight (building_power.bin) x factors[class] of its LGU's utility",
                  "Street lights, water systems and other lines that are not buildings are in unallocatedMwh",
                  "Per-utility basis year: NEPC (CENECO) 2024 from its 2025-2034 PSPP Annex A (output x 2024 class shares); NOCECO 2021 actuals; NONECO 2021 sales with assumed 2024 class shares",
                  "NEPC substation peaks (2024) are in substation_peaks.csv; the substation check currently covers NONECO only"],
    }


def main() -> int:
    places = load_places()
    if not places:
        raise SystemExit("No building_power.json found; run estimate_building_power.py for the LGUs")
    lgu_utility = {r["lgu"]: r["utility"] for r in pu.read_csv("utility_lgus.csv")}
    out = build(places, lgu_utility, pu.utility_sales(), pu.read_csv("substation_peaks.csv"))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    for u, v in out["utilities"].items():
        print(f"{u}: factors kWh/unit {[round(x, 2) for x in v['factors']]}, MWh {[round(x) for x in v['mwh']]}, empty {v['empty']}")
    print(f"{len(places)} LGUs -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
