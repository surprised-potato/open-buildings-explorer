"""Nested logit mode choice, its logsums, and calibration of the alternative-specific constants.

Utility of mode m between zones i and j:  V = ASC_m + b_cost x cost + b_time x time
  b_cost, b_time: the calibrated state's -0.04 per peso and -0.05 per minute (P75/h value of time).
Nests (scale mu = 0.6, assumed in the usual 0.5-0.8 range):
  private  motorcycle, car
  public   tricycle, puv (jeepney; provincial bus between LGUs)
  walk     walk
Availability: walk up to 5 km, tricycle up to 9 km and only where a tricycle path exists (the same caps the
browser simulation uses); everything else wherever a path exists. With no vehicle-ownership data the model
splits each home zone's trips over three household segments (no vehicle, motorcycle only, car; household.py):
a segment without the vehicle can still ride in one (lifts, taxis, habal-habal), so it gets a fixed utility
penalty for that mode (SEG_DELTA, assumed) instead of losing it. Probabilities and logsums are the segment mix
of the production (home) zone; one set of ASCs is calibrated to the province targets.

The composite cost for distribution is the logsum in minutes: c = -logsum / |b_time|.
ASCs are calibrated so the province's trip shares match the targets (Bacolod's calibrated target shares,
themselves derived from Metro Cebu HIS 2014).
"""
from __future__ import annotations

from typing import Any

import numpy as np

from .network import MODES
from .skims import Skims

NESTS = {"private": ("motorcycle", "car"), "public": ("tricycle", "puv"), "walk": ("walk",)}
MU = 0.6
WALK_MAX_KM = 5.0
TRICYCLE_MAX_KM = 9.0
NEG = -1e9


def availability(sk: Skims) -> dict[str, np.ndarray]:
    av = {m: sk.available[m].copy() for m in MODES}
    av["walk"] &= sk.dist["walk"] <= WALK_MAX_KM
    av["tricycle"] &= sk.dist["tricycle"] <= TRICYCLE_MAX_KM
    return av


def utilities(sk: Skims, asc: dict[str, float], b_cost: float, b_time: float) -> dict[str, np.ndarray]:
    av = availability(sk)
    return {m: np.where(av[m], asc.get(m, 0.0) + b_cost * sk.cost[m] + b_time * sk.time[m], NEG) for m in MODES}


def probabilities(V: dict[str, np.ndarray]) -> tuple[dict[str, np.ndarray], np.ndarray]:
    """Nested logit choice probabilities per mode and the logsum (utility units), all zones x zones."""
    nest_ls = {}
    for name, modes in NESTS.items():
        stack = np.stack([V[m] / MU for m in modes])
        mx = stack.max(0)
        nest_ls[name] = mx + np.log(np.exp(stack - mx).sum(0))  # log sum exp(V/mu)
    top = np.stack([MU * nest_ls[n] for n in NESTS])
    tmx = top.max(0)
    logsum = tmx + np.log(np.exp(top - tmx).sum(0))
    P: dict[str, np.ndarray] = {}
    for name, modes in NESTS.items():
        p_nest = np.exp(MU * nest_ls[name] - logsum)
        for m in modes:
            P[m] = p_nest * np.exp(V[m] / MU - nest_ls[name])
    return P, logsum


SEGMENTS = ("none", "moto", "car")
SEG_DELTA = {
    "none": {"car": -3.0, "motorcycle": -1.5},
    "moto": {"car": -2.5},
    "car": {},
}


def choice(sk: Skims, asc: dict[str, float], b_cost: float, b_time: float,
           seg: np.ndarray | None = None) -> tuple[dict[str, np.ndarray], np.ndarray]:
    """Mode probabilities and logsum per zone pair; with `seg` (zones x 3 household shares of the origin zone)
    the mix of the three ownership segments."""
    if seg is None:
        return probabilities(utilities(sk, asc, b_cost, b_time))
    P: dict[str, np.ndarray] = {m: 0.0 for m in MODES}  # type: ignore[misc]
    ls = 0.0
    for k, s in enumerate(SEGMENTS):
        a = {m: asc.get(m, 0.0) + SEG_DELTA[s].get(m, 0.0) for m in MODES}
        Ps, lss = probabilities(utilities(sk, a, b_cost, b_time))
        w = seg[:, k][:, None]
        for m in MODES:
            P[m] = P[m] + w * Ps[m]
        ls = ls + w * lss
    return P, ls  # type: ignore[return-value]


def composite_minutes(logsum: np.ndarray, b_time: float) -> np.ndarray:
    return np.maximum(-logsum / abs(b_time), 0.5)


def shares(P: dict[str, np.ndarray], od: np.ndarray) -> dict[str, float]:
    tot = float(od.sum())
    return {m: float((P[m] * od).sum() / tot) if tot > 0 else 0.0 for m in MODES}


def calibrate_asc(sk: Skims, od: np.ndarray, asc: dict[str, float], targets: dict[str, float], b_cost: float,
                  b_time: float, rounds: int = 30, tol: float = 0.003,
                  seg: np.ndarray | None = None) -> tuple[dict[str, float], dict[str, Any]]:
    """Shift ASCs until each mode's share of the (fixed) person-trip OD matches its target. Walk is the reference."""
    asc = dict(asc)
    hist = []
    for r in range(rounds):
        P, _ = choice(sk, asc, b_cost, b_time, seg)
        s = shares(P, od)
        err = max(abs(s[m] - targets[m]) for m in MODES)
        hist.append(round(err, 4))
        if err < tol:
            break
        for m in MODES:
            if m != "walk" and s[m] > 0:
                asc[m] += np.log(targets[m] / s[m]) - np.log(targets["walk"] / max(s["walk"], 1e-9))
    return asc, {"rounds": len(hist), "max_share_error": hist[-1], "history": hist, "shares": s}
