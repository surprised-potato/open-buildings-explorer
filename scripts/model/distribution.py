"""Trip distribution: one province-wide gravity model per purpose, with tier K-factors.

  T_ij = a_i b_j P_i A_j f(c_ij) K_tier(i,j),   f(c) = c^-b x exp(-c / lambda)
  c    = composite cost in minutes from the mode-choice logsum (mode_choice.composite_minutes)
  tier = same barangay / same LGU / different LGU
HBW and both HBE purposes are doubly constrained (Furness until rows and columns are within 0.1%); HBO and
NHB are constrained on productions only (destinations compete for trips).

Calibration (no local survey, so every target is flagged as assumed in the report):
  * lambda per purpose (b fixed) by Hyman's method to a target mean door-to-door travel time (the trip's
    expected time over its mode-choice probabilities, `time`);
  * K for trips between LGUs, fitted on HBW to LGU self-containment bands: towns far from Bacolod keep
    85-95% of their workers, the metro neighbours (Talisay, Silay, Bago, Murcia) 60-75% (consistent with
    Metro Cebu HIS 2014, where neighbour LGUs produce up to 75% more work trips than they attract);
    the other home-based purposes reuse it, basic education at 30% of it (pupils study near home).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np

B_EXP = {"hbw": 0.5, "hbe_basic": 0.8, "hbe_tertiary": 0.5, "hbo": 0.7, "nhb": 0.7}
# Mean door-to-door travel time (expected over modes, incl. access and waiting), minutes. Assumed for a
# medium-size Philippine city, below Metro Manila's MMUTIS 1996 averages (jeepney 43 min, tricycle 17 min,
# MUCEP Manual vol. 3 s. 2.10), and above the ~14 min a trip inside one barangay already takes here.
TARGET_MEAN_MIN = {"hbw": 30.0, "hbe_basic": 18.0, "hbe_tertiary": 45.0, "hbo": 22.0, "nhb": 20.0}
DOUBLY = ("hbw", "hbe_basic", "hbe_tertiary")
METRO_NEIGHBOURS = ("talisay", "silay", "bago", "murcia")
SC_BAND_DISTANT = (0.85, 0.95)
SC_BAND_METRO = (0.60, 0.75)
K_T3_BASIC_FACTOR = 0.3
ASSUMPTIONS = [
    "Target mean door-to-door trip times (min): HBW 30, HBE basic 18, HBE tertiary 45 (colleges are concentrated in a few towns), HBO 22, NHB 20 (assumed, below MMUTIS 1996 Metro Manila averages; replace with survey data)",
    "Deterrence f(c) = c^-b exp(-c/lambda); b fixed per purpose (0.5-0.8), lambda calibrated",
    "HBW self-containment bands: distant LGUs 85-95%, metro neighbours (Talisay, Silay, Bago, Murcia) 60-75% (assumed)",
    "Two K-factors for trips between LGUs, fitted on HBW: one inside metro Bacolod (Bacolod, Talisay, Silay, Bago, Murcia), one for all other pairs; basic education uses 30% of them",
]


@dataclass
class Distribution:
    T: dict[str, np.ndarray]
    params: dict[str, dict[str, float]] = field(default_factory=dict)
    report: dict[str, Any] = field(default_factory=dict)


METRO = ("bacolod", *METRO_NEIGHBOURS)


def tiers(lgu_of_zone: np.ndarray, metro_lgus: np.ndarray | None = None) -> np.ndarray:
    """0 same zone, 1 same LGU, 2 different LGU, 3 different LGUs both inside metro Bacolod."""
    n = len(lgu_of_zone)
    t = np.where(lgu_of_zone[:, None] == lgu_of_zone[None, :], 1, 2).astype(np.int8)
    if metro_lgus is not None:
        m = metro_lgus[lgu_of_zone]
        t[(t == 2) & m[:, None] & m[None, :]] = 3
    t[np.arange(n), np.arange(n)] = 0
    return t


def gravity(P: np.ndarray, A: np.ndarray, f: np.ndarray, doubly: bool, tol: float = 1e-3, max_iter: int = 200) -> tuple[np.ndarray, int]:
    W = f * A[None, :]
    if not doubly:
        rs = W.sum(1)
        return W * np.where(rs > 0, P / np.maximum(rs, 1e-300), 0.0)[:, None], 1
    b = np.ones(len(A))
    for it in range(1, max_iter + 1):
        Wb = W * b[None, :]
        rs = Wb.sum(1)
        a = np.where(rs > 0, P / np.maximum(rs, 1e-300), 0.0)
        T = Wb * a[:, None]
        cs = T.sum(0)
        b = b * np.where(cs > 0, A / np.maximum(cs, 1e-300), 1.0)
        err = np.abs(cs - A).sum() / max(A.sum(), 1e-9)
        if err < tol:
            return T, it  # rows exact, columns within tol
    return T, max_iter


def deterrence(c: np.ndarray, b: float, lam: float) -> np.ndarray:
    c = np.maximum(c, 0.5)
    return c ** (-b) * np.exp(-c / lam)


def self_containment(T: np.ndarray, lgu_idx: np.ndarray, slugs: list[str]) -> dict[str, float]:
    out = {}
    for li, s in enumerate(slugs):
        rows = lgu_idx == li
        tot = T[rows].sum()
        out[s] = float(T[np.ix_(rows, rows)].sum() / tot) if tot > 0 else 1.0
    return out


def run(P: dict[str, np.ndarray], A: dict[str, np.ndarray], cost: np.ndarray, lgu_idx: np.ndarray, slugs: list[str],
        params: dict[str, dict[str, float]] | None = None, calibrate: bool = True,
        time: np.ndarray | None = None) -> Distribution:
    """`cost` drives the deterrence (composite logsum minutes); `time` (expected minutes) is what the mean
    trip-time targets are measured on (defaults to `cost`)."""
    time = cost if time is None else time
    tier = tiers(lgu_idx, np.array([s in METRO for s in slugs]))
    params = {p: dict(v) for p, v in (params or {}).items()}
    metro = np.array([s in METRO_NEIGHBOURS for s in slugs])
    distant = np.array([s not in METRO_NEIGHBOURS and s != "bacolod" for s in slugs])
    out = Distribution(T={})

    def solve(p: str, prm: dict[str, float]) -> tuple[np.ndarray, int]:
        K = np.where(tier == 2, prm["k3"], np.where(tier == 3, prm["km"], 1.0))
        return gravity(P[p], A[p], deterrence(cost, prm["b"], prm["lam"]) * K, p in DOUBLY)

    # HBW first: lambda and the between-LGU K together.
    hbw = params.get("hbw", {"b": B_EXP["hbw"], "lam": 25.0, "k3": 0.3, "km": 0.5})
    hist = []
    for _ in range(25 if calibrate else 1):
        T, it = solve("hbw", hbw)
        mean = float((T * time).sum() / max(T.sum(), 1e-9))
        sc = self_containment(T, lgu_idx, slugs)
        sc_dist = float(np.mean([sc[s] for s, d in zip(slugs, distant) if d])) if distant.any() else 0.9
        sc_metro = float(np.mean([sc[s] for s in slugs if s in METRO_NEIGHBOURS])) if metro.any() else 0.7
        hist.append({"mean_min": round(mean, 2), "sc_distant": round(sc_dist, 3), "sc_metro": round(sc_metro, 3),
                     "lam": round(hbw["lam"], 2), "k3": round(hbw["k3"], 4), "km": round(hbw["km"], 4)})
        if not calibrate:
            break
        ok_mean = abs(mean / TARGET_MEAN_MIN["hbw"] - 1) < 0.02
        target_sc = sum(SC_BAND_DISTANT) / 2
        target_metro = sum(SC_BAND_METRO) / 2
        ok_sc = abs(sc_dist - target_sc) < 0.01 and (not metro.any() or abs(sc_metro - target_metro) < 0.015)
        if ok_mean and ok_sc:
            break
        if metro.any():
            hbw["km"] = float(np.clip(hbw["km"] * ((1 - target_metro) / max(1 - sc_metro, 1e-4)) ** 0.8, 1e-4, 20.0))
        hbw["lam"] = float(np.clip(hbw["lam"] * (TARGET_MEAN_MIN["hbw"] / mean) ** 1.5, 1.0, 5000.0))
        hbw["k3"] = float(np.clip(hbw["k3"] * ((1 - target_sc) / max(1 - sc_dist, 1e-4)) ** 0.8, 1e-4, 5.0))
    out.T["hbw"] = T
    params["hbw"] = hbw
    out.report["hbw_calibration"] = hist

    for p in ("hbe_basic", "hbe_tertiary", "hbo", "nhb"):
        prm = params.get(p, {"b": B_EXP[p], "lam": 15.0})
        f = K_T3_BASIC_FACTOR if p == "hbe_basic" else 1.0
        prm["k3"], prm["km"] = hbw["k3"] * f, hbw["km"] * f
        h = []
        for _ in range(20 if calibrate else 1):
            T, it = solve(p, prm)
            mean = float((T * time).sum() / max(T.sum(), 1e-9))
            h.append(round(mean, 2))
            if not calibrate or abs(mean / TARGET_MEAN_MIN[p] - 1) < 0.02:
                break
            prm["lam"] = float(np.clip(prm["lam"] * (TARGET_MEAN_MIN[p] / mean) ** 1.5, 0.3, 5000.0))
        out.T[p] = T
        params[p] = prm
        out.report[f"{p}_mean_history"] = h

    out.params = params
    sc = self_containment(out.T["hbw"], lgu_idx, slugs)
    out.report["hbw_self_containment"] = {s: round(v, 3) for s, v in sc.items()}
    out.report["hbw_self_containment_check"] = {
        s: ("ok" if (SC_BAND_METRO if s in METRO_NEIGHBOURS else SC_BAND_DISTANT)[0] - 0.05 <= v <=
                    (SC_BAND_METRO if s in METRO_NEIGHBOURS else SC_BAND_DISTANT)[1] + 0.05 else "outside band")
        for s, v in sc.items() if s != "bacolod"}
    del metro
    return out
