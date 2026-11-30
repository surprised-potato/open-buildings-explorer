#!/usr/bin/env python3
"""Estimate households, vehicles, poverty likelihood, piped water and sanitation per building.

NOSEPT 2022 (config/demographics/nosept_2022.json, from scripts/extract_nosept.py) gives these per LGU or for
the province only. They are spread over buildings the way estimate_building_population.py spreads the census:
LGU (or province) totals x building weights, so every LGU total matches its table and the split inside an LGU
is a modelled estimate.

Per building (residents from building_population.bin; BIR zonal value from building_zonal.bin):
  households   residents / LGU average household size (Table 1.6A; 2020, else 2015)
  income rank  household-weighted percentile of the building's zonal value (PHP/m2) within its LGU
  poverty      P(household below the poverty line) = logistic(a_LGU + POV_SLOPE x (0.5 - rank)); a_LGU solved so
               the LGU's household-weighted mean equals its 2018 small-area poverty incidence (Table 2.3C)
  vehicles     province private registrations 2021 (Tables 12.1-12.3; for-hire tricycles / jeepneys removed)
               go to LGUs by households x income^CAR_INCOME_ELASTICITY, where each LGU's relative mean income
               comes from its poverty incidence under a lognormal income distribution; inside an LGU by households x
               exp(slope x (rank - 0.5)). Household segments (no vehicle / motorcycle only / car) follow a
               Poisson split of the expected vehicles per household.
  water        P(level 3 piped connection) = logistic(b_LGU + WATER_SLOPE x (density rank - 0.5)), b_LGU solved to
               the LGU's level-3 share (Table 13.6); density rank = the barangay's population density rank
  sanitation   P(basic sanitation facility), the same way (Table 8.13A)

Output per place (public/data/<lgu>/):
  building_socio.bin   magic 'BSOC', version, n, 0; sorted 16-byte ids (same order as building_population.bin);
                       u16 households x10, u16 cars x100, u16 motorcycles x100;
                       u8 x250: poverty, no-vehicle share, motorcycle-only share, car share, piped water, sanitation
  building_socio.json  per-barangay sums, LGU totals, parameters and every assumption
Run: uv run python -I scripts/estimate_building_socio.py
"""
from __future__ import annotations

import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT  # noqa: E402

NOSEPT = REPO_ROOT / "config" / "demographics" / "nosept_2022.json"
DATA = REPO_ROOT / "public" / "data"
MAGIC_BPOP = 0x504F5042
MAGIC_ZONAL = 0x4C565A42
MAGIC_BSOC = 0x434F5342  # 'BSOC'
ZONAL_UNIT = 5.0

POV_SLOPE = 3.0  # logit change across the LGU's income range
WATER_SLOPE = 3.0
SAN_SLOPE = 2.0
CAR_SLOPE = 2.0  # within-LGU tilt of car ownership by income rank
MOTO_SLOPE = 0.7
CAR_INCOME_ELASTICITY = 2.0  # vehicles per household ~ income^2 (international cross-section, low-income range)
INCOME_SIGMA = 0.7  # log-sd of household income (Gini about 0.38)
MOTO_K_FRACTION = 1.0 / 3.0  # motorcycle ownership is less income-elastic than car ownership
# For-hire registrations (Table 12.1: 32,617) split by assumption: 60% tricycles, 35% jeepneys / UV express,
# 5% taxis, buses and trucks for hire.
FOR_HIRE_TRICYCLE = 0.60
FOR_HIRE_UV = 0.35
U8 = 250.0

ASSUMPTIONS = [
    "Per-building values are estimates: LGU or province totals spread by building weights; only the LGU totals come from tables",
    f"Poverty: logistic tilt by zonal-value rank (slope {POV_SLOPE}), LGU mean = PSA 2018 small-area incidence (NOSEPT Table 2.3C)",
    "Vehicles: LTO 2021 registrations for Negros Occidental (NOSEPT Tables 12.1-12.3) assumed to include Bacolod City",
    f"LGU mean income from poverty incidence assuming lognormal household incomes (log-sd {INCOME_SIGMA}); vehicles per household proportional to income^elasticity",
    f"For-hire registrations assumed {FOR_HIRE_TRICYCLE:.0%} tricycles and {FOR_HIRE_UV:.0%} jeepneys / UV express; trucks, buses and trailers excluded",
    f"Car income elasticity {CAR_INCOME_ELASTICITY} (assumed, mid-range of international estimates); the resulting Bacolod/rest cars-per-person ratio is reported against JICA 2002's 7.2 (67.5 vs 9.4 per 1,000)",
    f"Motorcycle ownership income elasticity = {MOTO_K_FRACTION:.2f} x that of cars (assumed)",
    "Household segments from a Poisson split of expected cars and motorcycles per household",
    f"Piped water (level 3) and basic sanitation tilted by barangay population-density rank (slopes {WATER_SLOPE}, {SAN_SLOPE}); LGU means = NOSEPT Tables 13.6 and 8.13A",
    "Bacolod City is not in NOSEPT Tables 1.6A, 2.3C, 13.6 or 8.13A: its values are assumptions in config/demographics/nosept_2022_overrides.json",
]


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def solve_offset(target: float, base: np.ndarray, w: np.ndarray, slope_term: np.ndarray) -> float:
    """Offset a so that sum(w * sigmoid(a + slope_term)) / sum(w) = target (bisection)."""
    if w.sum() <= 0:
        return 0.0
    t = min(max(target, 1e-4), 1 - 1e-4)
    lo, hi = -30.0, 30.0
    for _ in range(80):
        mid = (lo + hi) / 2
        m = float((w * sigmoid(mid + slope_term)).sum() / w.sum())
        if m < t:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def weighted_rank(values: np.ndarray, w: np.ndarray) -> np.ndarray:
    """Household-weighted percentile (0..1) of each value."""
    if len(values) == 0:
        return values
    order = np.argsort(values, kind="stable")
    cw = np.cumsum(w[order])
    tot = cw[-1] if cw[-1] > 0 else 1.0
    mid = (cw - w[order] / 2) / tot
    r = np.empty_like(mid)
    r[order] = mid
    # ties get their mean rank
    vals = values[order]
    _, start, counts = np.unique(vals, return_index=True, return_counts=True)
    for s, c in zip(start, counts):
        if c > 1:
            r[order[s:s + c]] = mid[s:s + c].mean()
    return r


def read_bpop(path: Path):
    b = path.read_bytes()
    magic, _ver, n, scale = struct.unpack_from("<4I", b, 0)
    assert magic == MAGIC_BPOP, path
    o = 16
    ids = np.frombuffer(b, dtype="V16", count=n, offset=o)
    o += 16 * n
    res = np.frombuffer(b, dtype="<u2", count=n, offset=o).astype(np.float64) / scale
    o += 2 * n
    bidx = np.frombuffer(b, dtype="<u2", count=n, offset=o)
    return ids, res, bidx


def read_zonal(path: Path):
    if not path.exists():
        return None, None
    b = path.read_bytes()
    magic, _ver, n, _ns = struct.unpack_from("<4I", b, 0)
    assert magic == MAGIC_ZONAL, path
    ids = np.frombuffer(b, dtype="V16", count=n, offset=16)
    vals = np.frombuffer(b, dtype="<u2", count=n, offset=16 + 16 * n).astype(np.float64) * ZONAL_UNIT
    return ids, vals


def lookup(sorted_ids: np.ndarray | None, values: np.ndarray | None, ids: np.ndarray) -> np.ndarray:
    out = np.zeros(len(ids))
    if sorted_ids is None or len(sorted_ids) == 0:
        return out
    a = sorted_ids.view(np.dtype((np.void, 16)))
    pos = np.searchsorted(a, ids)
    pos = np.clip(pos, 0, len(a) - 1)
    hit = a[pos] == ids
    out[hit] = values[pos[hit]]
    return out


def private_fleet(veh: dict) -> tuple[float, float]:
    """(private 4-wheel passenger vehicles, private motorcycles) from the province registration tables."""
    t = veh["by_type"]
    for_hire = veh["by_classification"].get("for_hire", 0)
    cars4 = t.get("cars", 0) + t.get("utility_vehicles", 0) + t.get("service_utility_vehicle", 0) - FOR_HIRE_UV * for_hire
    motos = t.get("motorcycles_tricycles", 0) - FOR_HIRE_TRICYCLE * for_hire
    return float(cars4), float(motos)


def load_place(slug: str, density: dict[str, float]):
    pdir = DATA / slug
    bp = pdir / "building_population.bin"
    if not bp.exists():
        return None
    ids, res, bidx = read_bpop(bp)
    meta = json.loads((pdir / "building_population.json").read_text())
    names = meta["barangays"]
    zid, zval = read_zonal(pdir / "building_zonal.bin")
    z = lookup(zid, zval, ids)
    dens = np.array([density.get((slug, names[i]) if i < len(names) else None, np.nan) for i in bidx], dtype=float)
    return {"ids": ids, "res": res, "bidx": bidx, "names": names, "zonal": z, "dens": dens}


def main() -> int:
    src = json.loads(NOSEPT.read_text())
    lgus = src["lgus"]
    bnd = json.loads((DATA / "_region" / "boundaries.geojson").read_text())
    density = {}
    for f in bnd["features"]:
        p = f["properties"]
        if p.get("level") == "barangay":
            density[(p["lgu"], p["name"])] = float(p.get("pop_density_per_km2") or np.nan)

    places = {}
    for slug in lgus:
        pl = load_place(slug, density)
        if pl is None:
            print(f"  {slug}: no building_population.bin, skipped")
            continue
        r = lgus[slug]
        size = r.get("hh_size_2020") or r.get("hh_size_2015") or 4.1
        pl["hh"] = pl["res"] / size
        pl["hh_size"] = size
        h = pl["hh"]
        # Income rank from zonal value; buildings with no estimate take their barangay's median, then the LGU's.
        z = pl["zonal"].copy()
        for b in np.unique(pl["bidx"]):
            m = pl["bidx"] == b
            known = z[m & (z > 0)]
            if len(known):
                z[m & (z <= 0)] = np.median(known)
        if (z > 0).any():
            z[z <= 0] = np.median(z[z > 0])
        else:
            z[:] = 1.0
        pl["rank"] = weighted_rank(np.log(z), h)
        d = pl["dens"].copy()
        d[~np.isfinite(d)] = np.nanmedian(d) if np.isfinite(d).any() else 1.0
        pl["drank"] = weighted_rank(d, h)
        pov = (r.get("poverty_pct_2018") or 20.0) / 100.0
        st = POV_SLOPE * (0.5 - pl["rank"])
        pl["poverty"] = sigmoid(solve_offset(pov, None, h, st) + st)
        for key, field, slope, default in (("water", "water_level3_share", WATER_SLOPE, 0.4), ("sanitation", "basic_sanitation_share_2021", SAN_SLOPE, 0.75)):
            share = r.get(field)
            share = default if share is None else share
            stt = slope * (pl["drank"] - 0.5)
            pl[key] = sigmoid(solve_offset(share, None, h, stt) + stt)
        places[slug] = pl

    # Vehicles: LGU split with k solved for the Bacolod/rest car ratio, then within-LGU tilt.
    cars_total, motos_total = private_fleet(src["province"]["vehicles_2021"])
    H = {s: float(p["hh"].sum()) for s, p in places.items()}
    POP = {s: float(p["res"].sum()) for s, p in places.items()}
    POVL = {s: float((p["hh"] * p["poverty"]).sum() / max(1e-9, p["hh"].sum())) for s, p in places.items()}

    # Relative mean income from poverty incidence, assuming lognormal incomes with log-sd INCOME_SIGMA:
    # P(income < line) = Phi((ln line - mu) / sigma)  =>  mu = ln line - sigma * Phi^-1(p).
    from scipy.stats import norm

    MU = {s: -INCOME_SIGMA * float(norm.ppf(min(max(POVL[s], 0.005), 0.95))) for s in places}

    def lgu_alloc(k: float, total: float) -> dict[str, float]:
        w = {s: H[s] * math.exp(k * MU[s]) for s in places}
        tw = sum(w.values())
        return {s: total * w[s] / tw for s in places}

    def ratio(k: float) -> float:
        a = lgu_alloc(k, cars_total)
        if "bacolod" not in a:
            return float("nan")
        rest_pop = sum(POP[s] for s in places if s != "bacolod")
        rest = sum(a[s] for s in places if s != "bacolod") / rest_pop
        return (a["bacolod"] / POP["bacolod"]) / rest

    k_car = CAR_INCOME_ELASTICITY
    bacolod_ratio = ratio(k_car)
    car_lgu = lgu_alloc(k_car, cars_total)
    moto_lgu = lgu_alloc(k_car * MOTO_K_FRACTION, motos_total)

    lgu_out = {}
    for slug, p in places.items():
        h = p["hh"]
        wc = h * np.exp(CAR_SLOPE * (p["rank"] - 0.5))
        wm = h * np.exp(MOTO_SLOPE * (p["rank"] - 0.5))
        p["cars"] = car_lgu[slug] * wc / max(1e-9, wc.sum())
        p["motos"] = moto_lgu[slug] * wm / max(1e-9, wm.sum())
        with np.errstate(divide="ignore", invalid="ignore"):
            c = np.where(h > 0, p["cars"] / h, 0.0)
            m = np.where(h > 0, p["motos"] / h, 0.0)
        p["seg_car"] = 1 - np.exp(-c)
        p["seg_moto"] = (1 - np.exp(-m)) * np.exp(-c)
        p["seg_none"] = np.exp(-c) * np.exp(-m)
        write_place(slug, p)
        hs = float(h.sum())
        lgu_out[slug] = {
            "households": round(hs),
            "household_size": p["hh_size"],
            "cars": round(float(p["cars"].sum())),
            "motorcycles": round(float(p["motos"].sum())),
            "cars_per_1000": round(1000 * float(p["cars"].sum()) / max(1, POP[slug]), 1),
            "motorcycles_per_1000": round(1000 * float(p["motos"].sum()) / max(1, POP[slug]), 1),
            "households_car_share": round(float((h * p["seg_car"]).sum()) / max(1e-9, hs), 4),
            "households_motorcycle_only_share": round(float((h * p["seg_moto"]).sum()) / max(1e-9, hs), 4),
            "households_no_vehicle_share": round(float((h * p["seg_none"]).sum()) / max(1e-9, hs), 4),
            "poverty_share": round(float((h * p["poverty"]).sum()) / max(1e-9, hs), 4),
            "piped_water_share": round(float((h * p["water"]).sum()) / max(1e-9, hs), 4),
            "sanitation_share": round(float((h * p["sanitation"]).sum()) / max(1e-9, hs), 4),
        }
        meta = {
            "source": src["source"]["title"],
            "note": "Estimates. LGU totals follow NOSEPT 2022 tables; individual buildings are modelled, not surveyed.",
            "scales": {"households": 10, "vehicles": 100, "shares": U8},
            "barangays": p["names"],
            "perBarangay": per_barangay(p),
            "lgu": lgu_out[slug],
            "assumptions": ASSUMPTIONS,
        }
        (DATA / slug / "building_socio.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        merge_barangay_fields(DATA / slug, lambda pops: barangay_fields(p["names"], meta["perBarangay"], pops))

    summary = {
        "car_income_elasticity": round(k_car, 3),
        "bacolod_vs_rest_cars_per_person": round(bacolod_ratio, 2),
        "motorcycle_income_elasticity": round(k_car * MOTO_K_FRACTION, 3),
        "private_cars_2021": round(cars_total),
        "private_motorcycles_2021": round(motos_total),
        "lgus": lgu_out,
        "assumptions": ASSUMPTIONS,
    }
    (DATA / "_region" / "building_socio_summary.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    print(f"car income elasticity {k_car:.2f}, Bacolod/rest cars per person {bacolod_ratio:.2f}; {cars_total:,.0f} private cars, {motos_total:,.0f} private motorcycles over {len(places)} LGUs")
    for s in ("bacolod", "talisay", "bago", "kabankalan", "calatrava", "salvador-benedicto"):
        if s in lgu_out:
            o = lgu_out[s]
            print(f"  {s:20s} cars/1000 {o['cars_per_1000']:6.1f}  motos/1000 {o['motorcycles_per_1000']:6.1f}  "
                  f"HH car {o['households_car_share']:.2f} moto {o['households_motorcycle_only_share']:.2f} none {o['households_no_vehicle_share']:.2f}  "
                  f"poverty {o['poverty_share']:.3f}  piped {o['piped_water_share']:.2f}")
    return 0


def per_barangay(p: dict) -> list[dict]:
    out = []
    for i, name in enumerate(p["names"]):
        m = p["bidx"] == i
        h = p["hh"][m]
        hs = float(h.sum())
        if hs <= 0:
            out.append(None)
            continue
        out.append({
            "households": round(hs),
            "cars": round(float(p["cars"][m].sum())),
            "motorcycles": round(float(p["motos"][m].sum())),
            "carShare": round(float((h * p["seg_car"][m]).sum()) / hs, 3),
            "motoShare": round(float((h * p["seg_moto"][m]).sum()) / hs, 3),
            "noVehicleShare": round(float((h * p["seg_none"][m]).sum()) / hs, 3),
            "poverty": round(float((h * p["poverty"][m]).sum()) / hs, 3),
            "pipedWater": round(float((h * p["water"][m]).sum()) / hs, 3),
            "sanitation": round(float((h * p["sanitation"][m]).sum()) / hs, 3),
        })
    return out


def barangay_fields(names: list[str], per_brgy: list[dict | None], population: dict[str, float]) -> dict[str, dict]:
    """Choropleth fields per barangay from building_socio.json's perBarangay rows (shares as percents)."""
    out: dict[str, dict] = {}
    for name, r in zip(names, per_brgy):
        if not r:
            continue
        pop = population.get(name) or 0
        out[name] = {
            "households": int(r["households"]),
            "car_hh_pct": round(100 * r["carShare"], 1),
            "moto_hh_pct": round(100 * r["motoShare"], 1),
            "poverty_pct": round(100 * r["poverty"], 1),
            "piped_water_pct": round(100 * r["pipedWater"], 1),
            "sanitation_pct": round(100 * r["sanitation"], 1),
            "cars_per_1000": round(1000 * r["cars"] / pop, 1) if pop > 0 else None,
        }
    return out


def merge_barangay_fields(lgu_dir: Path, make_fields) -> int:
    """Merge per-barangay fields into boundaries.geojson barangay features and barangay_analytics.json rows, by name.

    make_fields is a dict or a callable taking {barangay name: population} (from boundaries.geojson) and returning one.
    Returns the number of boundary features updated."""
    bpath = lgu_dir / "boundaries.geojson"
    if not bpath.exists():
        return 0
    fc = json.loads(bpath.read_text(encoding="utf-8"))
    brgys = [f for f in fc["features"] if f["properties"].get("level") == "barangay"]
    if callable(make_fields):
        fields = make_fields({f["properties"].get("name"): f["properties"].get("population") or 0 for f in brgys})
    else:
        fields = make_fields
    n = 0
    for f in brgys:
        if f["properties"].get("name") in fields:
            f["properties"].update(fields[f["properties"]["name"]])
            n += 1
    bpath.write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")
    ap_path = lgu_dir / "barangay_analytics.json"
    if ap_path.exists():
        an = json.loads(ap_path.read_text(encoding="utf-8"))
        for row in an.get("barangays", []):
            if row.get("name") in fields:
                row.update(fields[row["name"]])
        ap_path.write_text(json.dumps(an, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return n


def write_place(slug: str, p: dict) -> None:
    def u16(a, s):
        return np.minimum(np.round(a * s), 65535).astype("<u2").tobytes()

    def u8(a):
        return np.clip(np.round(a * U8), 0, 250).astype("u1").tobytes()

    n = len(p["ids"])
    parts = [
        struct.pack("<4I", MAGIC_BSOC, 1, n, 0),
        p["ids"].tobytes(),
        u16(p["hh"], 10), u16(p["cars"], 100), u16(p["motos"], 100),
        u8(p["poverty"]), u8(p["seg_none"]), u8(p["seg_moto"]), u8(p["seg_car"]), u8(p["water"]), u8(p["sanitation"]),
    ]
    (DATA / slug / "building_socio.bin").write_bytes(b"".join(parts))


if __name__ == "__main__":
    sys.exit(main())
