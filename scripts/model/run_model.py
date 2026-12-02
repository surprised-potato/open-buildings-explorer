#!/usr/bin/env python3
"""Run the province travel model: four-step demand with congested-skim feedback, then per-LGU outputs.

  uv run python -m scripts.model.run_model            (or: npm run model)
  uv run python -m scripts.model.run_model --loops 3 --workers 8

Steps
  1. Province network from every LGU's simulation state (network.py), signals, intrazonal distances.
  2. Generation (generation.py): productions and attractions per barangay and purpose.
  3. Feedback loop, at most --loops times (default 6), until the daily OD changes by < 1% (RMSE):
       skims on the current times -> nested logit logsums -> gravity distribution (calibrated) ->
       ASC calibration to the target mode shares -> AM peak-hour assignment (PCU, Frank-Wolfe) ->
       MSA-averaged congested times.
  4. Final period assignments (average hour of AM, midday, PM, night) for background volumes.
  5. Subarea matrices and background flows for every LGU (subarea.py); province report.
Outputs: public/data/<slug>/demand_od.bin, demand_od.json, background_flows.bin;
         public/data/_region/travel_model_report.json, travel_model_lgu_flows.json; build/_region/model/skims.npz.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

SCRIPTS = Path(__file__).resolve().parents[1]
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from model import assign as AS  # noqa: E402
from model import distribution as D  # noqa: E402
from model import generation as G  # noqa: E402
from model import household as H  # noqa: E402
from model import mode_choice as MC  # noqa: E402
from model import network as N  # noqa: E402
from model import skims as S  # noqa: E402
from model import subarea as SA  # noqa: E402
from model import time_of_day as TD  # noqa: E402
from model.network import MODES, REPO_ROOT  # noqa: E402

REGION_OUT = REPO_ROOT / "public" / "data" / "_region"
BUILD_OUT = REPO_ROOT / "build" / "_region" / "model"
MODEL_VERSION = "1"
METRO_BACOLOD = ("bacolod", "talisay", "silay", "bago", "murcia")
JICA_2003 = {"car": 88_985, "jeepney": 59_237, "bus": 3_580, "truck": 22_729, "total": 174_531,
             "forecast_2022": {"car": 232_094, "jeepney": 99_393, "bus": 6_879, "truck": 35_597, "total": 373_873},
             "note": "Vehicle trips per day in the Metro Bacolod study area, 2003 (JICA-DPWH Regional Growth Centers "
                     "study, Part C, Table C5); 2022 forecast 373,873. Trucks and buses are not in this model."}


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def by_mode_daily(T: dict[str, np.ndarray], P: dict[str, np.ndarray]) -> dict[str, dict[str, np.ndarray]]:
    return {p: {m: T[p] * P[m] for m in MODES} for p in T}


def person_od(T: dict[str, np.ndarray]) -> np.ndarray:
    """Daily person trips (both directions of home-based pairs)."""
    return sum((T[p] + T[p].T) if p in G.HOME_BASED else T[p] for p in T)


def vehicles_for_hours(daily: dict[str, dict[str, np.ndarray]], hours: list[int], f, cfg) -> dict[str, np.ndarray]:
    per_hour = 1.0 / len(hours)
    out = {}
    for m in MODES:
        if m == "walk":
            continue
        od = TD.od_for_hours({p: daily[p][m] for p in daily}, hours, f) * per_hour
        out[m] = od / float(cfg[m].get("occupancy", 1.0))
    return out


def distance_check(net, sk) -> dict:
    """Road km from Bacolod to each LGU's busiest zone on the model network vs DPWH (NOSEPT Table 12.6)."""
    p = REPO_ROOT / "config" / "demographics" / "nosept_2022.json"
    if not p.exists():
        return {}
    ref = json.loads(p.read_text(encoding="utf-8"))["lgus"]
    best: dict[str, int] = {}
    for z in net.zones:
        if z.lgu not in best or z.commerce > net.zones[best[z.lgu]].commerce:
            best[z.lgu] = z.idx
    if "bacolod" not in best:
        return {}
    o = best["bacolod"]
    rows, off = [], []
    for slug, zi in best.items():
        km_ref = ref.get(slug, {}).get("road_km_from_bacolod")
        if not km_ref or slug == "bacolod":
            continue
        km = float(sk.dist["car"][o, zi])
        ratio = km / km_ref
        rows.append({"lgu": slug, "model_km": round(km, 1), "dpwh_km": km_ref, "ratio": round(ratio, 2)})
        if abs(ratio - 1) > 0.15:
            off.append(slug)
    return {"from": f"bacolod:{net.zones[o].name}", "rows": rows, "off_by_more_than_15pct": off,
            "note": "Model car path from Bacolod's busiest zone to each LGU's busiest zone; DPWH measures town centre to town centre"}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--loops", type=int, default=6)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--fw-iters", type=int, default=12)
    args = ap.parse_args()
    t_start = time.time()
    BUILD_OUT.mkdir(parents=True, exist_ok=True)

    net = N.build()
    log(f"network: {net.n_nodes} nodes, {net.n_edges} edges, {len(net.zones)} zones in {len(net.places)} LGUs")
    sig = AS.signal_edges(net)
    iz = S.intrazonal_km(net)
    gen = G.build(net)
    log(f"generation: {gen.trips_per_person:.2f} trips/person, {gen.totals}")
    seg, seg_cov = H.segment_shares(net)
    cal_rows = np.array([1.0 if z.lgu == "bacolod" else 0.0 for z in net.zones])
    if cal_rows.sum() == 0:
        cal_rows[:] = 1.0
    log(f"ownership segments: {seg_cov['zones_matched']}/{seg_cov['zones']} zones from building_socio.json; "
        f"province households none/moto/car {np.round(seg.mean(0), 3).tolist()}")
    cfg = {c["id"]: c for c in net.mode_cfg}
    asc = {m: float(cfg[m].get("asc", 0.0)) for m in MODES}
    targets = {m: float(cfg[m]["target"]) for m in MODES}
    pcu = {m: float(cfg[m].get("pcu", 1.0)) for m in MODES if m != "walk"}
    slugs = net.places
    lgu_idx = np.array([slugs.index(z.lgu) for z in net.zones])
    f = TD.factors()
    ph = TD.peak_hour()

    weights = {m: net.t0[m].copy() for m in MODES}
    params = None
    prev_od = None
    loops = []
    a = None
    for k in range(1, args.loops + 1):
        t0 = time.time()
        sk = S.build(net, weights, iz, workers=args.workers)
        P, ls = MC.choice(sk, asc, net.b_cost, net.b_dur, seg)
        cost = MC.composite_minutes(ls, net.b_dur)
        exp_time = sum(P[m] * sk.time[m] for m in MODES)
        dist = D.run(gen.P, gen.A, cost, lgu_idx, slugs, params=params, calibrate=True, time=exp_time)
        params = dist.params
        od = person_od(dist.T)
        # The target shares are Bacolod's (its calibrated state), so they are matched on trips from Bacolod homes;
        # other LGUs follow from their own household ownership and skims.
        asc, asc_rep = MC.calibrate_asc(sk, od * cal_rows[:, None], asc, targets, net.b_cost, net.b_dur, seg=seg)
        P, ls = MC.choice(sk, asc, net.b_cost, net.b_dur, seg)
        daily = by_mode_daily(dist.T, P)
        veh = vehicles_for_hours(daily, [ph], f, cfg)
        a = AS.assign(net, veh, pcu, iters=args.fw_iters, workers=args.workers, sig=sig)
        cong = AS.congested_t0(net, a.mult)
        weights = {m: (1 - 1 / (k + 1)) * weights[m] + (1 / (k + 1)) * cong[m] for m in MODES}  # MSA on times
        # relative change of the daily OD (L2 norm), robust to the many empty zone pairs
        rmse = float(np.linalg.norm(od - prev_od) / max(np.linalg.norm(od), 1e-9)) if prev_od is not None else None
        prev_od = od
        loops.append({"loop": k, "od_rmse_rel": None if rmse is None else round(rmse, 4), "fw_gap": a.gap[-1] if a.gap else None,
                      "asc_error": asc_rep["max_share_error"], "seconds": round(time.time() - t0, 1)})
        log(f"loop {k}: OD RMSE {rmse}, FW gap {a.gap[-1] if a.gap else '-'}, mode error {asc_rep['max_share_error']}")
        if rmse is not None and rmse < 0.01:
            break

    # Final skims and choices on the equilibrium times
    sk = S.build(net, weights, iz, workers=args.workers)
    S.save(sk, BUILD_OUT / "skims.npz")
    P, ls = MC.choice(sk, asc, net.b_cost, net.b_dur, seg)
    daily = by_mode_daily(dist.T, P)
    od = person_od(dist.T)

    # Period assignments (average hour of each period) for background volumes
    link_pcu = {}
    period_gaps = {}
    for per in TD.PERIODS:
        hrs = TD.hours_of(per)
        ap_ = AS.assign(net, vehicles_for_hours(daily, hrs, f, cfg), pcu, iters=8, workers=args.workers, sig=sig)
        link_pcu[per] = ap_.pcu.astype(np.float32)
        period_gaps[per] = ap_.gap[-1] if ap_.gap else None
        if per == "am":
            am_mult = ap_.mult
    log(f"period assignments: gaps {period_gaps}")

    car_times = np.where(net.t0["car"] >= 1e5, np.inf, net.t0["car"] * am_mult)
    segs = SA.path_segments(net, car_times, workers=args.workers)
    log(f"path segments: {len(segs)}")
    sub = SA.write_subareas(net, segs, daily, G.PURPOSES, MODES, f, link_pcu, MODEL_VERSION)

    # ---------------- report
    shares_all = MC.shares(P, od)
    lgu_rows = []
    for li, s in enumerate(slugs):
        r = lgu_idx == li
        tot = float(od[r].sum())
        lgu_rows.append({
            "lgu": s, "zones": int(r.sum()), "population": round(float(sum(z.pop for z in net.zones if z.lgu == s))),
            "trips_produced": round(tot),
            "self_containment_all": round(float(od[np.ix_(r, r)].sum() / tot), 3) if tot else None,
            "self_containment_hbw": dist.report["hbw_self_containment"].get(s),
            "intrazonal_share": round(float(np.trace(od[np.ix_(r, r)]) / tot), 3) if tot else None,
            "mode_shares": {m: round(float((P[m] * od)[r].sum() / tot), 3) for m in MODES} if tot else {},
            "household_segments": {sname: round(float(np.average(seg[r, k], weights=np.maximum([z.pop for z in net.zones if z.lgu == s], 1e-9))), 3)
                                   for k, sname in enumerate(MC.SEGMENTS)},
            "mean_trip_min": round(float((sum(P[m] * sk.time[m] for m in MODES) * od)[r].sum() / tot), 1) if tot else None,
            "subarea": sub.get(s),
        })
    L = len(slugs)
    flows = np.zeros((L, L))
    np.add.at(flows, (lgu_idx[:, None].repeat(len(lgu_idx), 1), lgu_idx[None, :].repeat(len(lgu_idx), 0)), od)
    top = sorted(((float(flows[i, j]), slugs[i], slugs[j]) for i in range(L) for j in range(L) if i != j), reverse=True)[:25]
    purpose_stats = {}
    for p in G.PURPOSES:
        Tp = dist.T[p]
        tt = sum(P[m] * sk.time[m] for m in MODES)
        km = sum(P[m] * sk.dist[m] for m in MODES)
        purpose_stats[p] = {"trips": round(float(Tp.sum() * (2 if p in G.HOME_BASED else 1))),
                            "mean_min": round(float((Tp * tt).sum() / Tp.sum()), 1),
                            "mean_km": round(float((Tp * km).sum() / Tp.sum()), 2),
                            "target_mean_min": D.TARGET_MEAN_MIN[p], "params": {k: round(v, 4) for k, v in dist.params[p].items()}}
    shares_bacolod = MC.shares(P, od * cal_rows[:, None])
    mode_stats = {m: {"share": round(shares_all[m], 4), "bacolod_share": round(shares_bacolod[m], 4),
                      "target": targets[m], "target_applies_to": "trips produced in Bacolod", "asc": round(asc[m], 4),
                      "mean_km": round(float((P[m] * od * sk.dist[m]).sum() / max((P[m] * od).sum(), 1e-9)), 2),
                      "mean_min": round(float((P[m] * od * sk.time[m]).sum() / max((P[m] * od).sum(), 1e-9)), 1)} for m in MODES}
    metro = np.isin(lgu_idx, [slugs.index(s) for s in METRO_BACOLOD if s in slugs])
    mb = od[np.ix_(metro, metro)]
    veh_day = {m: round(float((P[m][np.ix_(metro, metro)] * mb).sum() / float(cfg[m].get("occupancy", 1)))) for m in MODES if m != "walk"}
    road = ~net.is_connector
    am = link_pcu["am"]
    vc = am[road] / np.maximum(net.capacity[road], 1)
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "model_version": MODEL_VERSION,
        "method": "Four-step model: cross-classified generation (age), doubly / singly constrained gravity with tier "
                  "K-factors on the nested-logit logsum, nested logit mode choice, hourly time of day, PCU Frank-Wolfe "
                  "assignment (BPR + Akcelik), congested-skim feedback with MSA.",
        "network": {"nodes": net.n_nodes, "edges": net.n_edges, "zones": len(net.zones), "lgus": len(slugs),
                    "signalised_approaches": int(sig.sum())},
        "generation": {"trips_per_person": round(gen.trips_per_person, 3), "daily_person_trips": round(float(od.sum())),
                       "pa_totals": gen.totals, **gen.report},
        "network_check": distance_check(net, sk),
        "distribution": {"purposes": purpose_stats, "k_between_lgus": round(dist.params["hbw"]["k3"], 4),
                         "k_metro_bacolod": round(dist.params["hbw"]["km"], 4),
                         "hbw_calibration": dist.report["hbw_calibration"][-1],
                         "self_containment_check": dist.report["hbw_self_containment_check"]},
        "mode_choice": {"modes": mode_stats, "nests": MC.NESTS, "mu": MC.MU, "b_cost": net.b_cost, "b_time": net.b_dur},
        "time_of_day": {"peak_hour": ph, "peak_hour_share": round(float(TD.od_for_hours(dist.T, [ph], f).sum() / od.sum()), 4)},
        "assignment": {"am_peak_links_over_capacity": int((vc > 1).sum()), "am_peak_v_c_p95": round(float(np.percentile(vc, 95)), 3),
                       "period_gaps": period_gaps},
        "feedback": loops,
        "lgus": lgu_rows,
        "top_flows_between_lgus": [{"from": a_, "to": b_, "daily_trips": round(v)} for v, a_, b_ in top],
        "validation": {"metro_bacolod_vehicle_trips_per_day_model": veh_day,
                       "metro_bacolod_vehicle_trips_jica_2003": JICA_2003},
        "assumptions": {"skims": S.ASSUMPTIONS, "generation": G.ASSUMPTIONS, "distribution": D.ASSUMPTIONS,
                        "time_of_day": TD.ASSUMPTIONS, "assignment": AS.ASSUMPTIONS,
                        "mode_choice": [H.ASSUMPTIONS[0],
                                        f"Ownership segment penalties (utility units, assumed): {MC.SEG_DELTA}",
                                        "Nest scale 0.6 assumed; b_cost -0.04 /peso, b_time -0.05 /min from the calibrated Bacolod state",
                                        "Target shares: the calibrated Bacolod state's (from Metro Cebu HIS 2014), matched on trips produced in Bacolod; other LGUs' shares follow from their ownership segments"],
                        "scope": ["Closed province: no trips to Negros Oriental; the airport and passenger ports draw access trips only (special generators)",
                                  "Trucks (21,472 registered in 2021, NOSEPT Table 12.2) and intercity buses are not modelled: no freight O-D data"]},
        "data_sources": ["PSA 2024 POPCEN barangay totals with 2020 CPH age bands shifted to 2024", "JICA Metro Cebu HIS 2014 (Supporting Report 1)",
                         "JICA-DPWH Regional Growth Centers study 2003-04 (Metro Bacolod, validation only)",
                         "MMUTIS 1996 / MUCEP manual (trip-time ceiling)", "OpenStreetMap snapshot 2026-11-26",
                         "MKJI 1997 / PKJI 2014 capacity method",
                         "NOSEPT 2022 (Negros Occidental PPDO): LTO 2021 registrations, PSA 2018 poverty, DepEd enrolment, PPA port and airport passengers, DPWH distances"],
        "seconds": round(time.time() - t_start, 1),
    }
    REGION_OUT.mkdir(parents=True, exist_ok=True)
    (REGION_OUT / "travel_model_report.json").write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    (REGION_OUT / "travel_model_lgu_flows.json").write_text(json.dumps(
        {"lgus": slugs, "daily_person_trips": np.round(flows).astype(int).tolist()}, separators=(",", ":")) + "\n", encoding="utf-8")
    log(f"done in {report['seconds']} s -> {REGION_OUT / 'travel_model_report.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
