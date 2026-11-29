"""Time of day: hourly factors per purpose and direction, PA -> OD.

Each home-based PA pair makes one trip out (home -> activity) and one back. out[p][h] and back[p][h] are the
shares of those trips that start in hour h (each sums to 1 over the day). NHB trips use one profile.

The profiles start from the browser simulation's calibrated Bacolod daily curve (three peaks at 7.5 h, 12.5 h
and 17.5 h, src/utils/mobilitySim.ts getDiurnalState) and its from-home share by hour, with purpose-specific
peak weights (assumed; no Negros departure-time survey exists):
  HBW     strong AM and PM peaks, small midday
  HBE     earlier, sharper AM peak (classes start 7:00-7:30), midday and mid-afternoon returns
  HBO     mostly midday and afternoon
  NHB     daytime, following the midday peak
"""
from __future__ import annotations

import math

import numpy as np

HOURS = np.arange(24) + 0.5
PEAKS = {  # (centre h, sd h, weight) x3 and a floor, per purpose
    "hbw": [(7.4, 1.1, 1.0), (12.5, 1.5, 0.25), (17.6, 1.4, 0.95)],
    "hbe": [(6.9, 0.8, 1.2), (12.0, 1.2, 0.45), (16.4, 1.2, 0.75)],
    "hbo": [(9.5, 2.0, 0.6), (13.0, 2.2, 0.8), (17.5, 1.8, 0.6)],
    "nhb": [(10.0, 2.0, 0.6), (13.0, 2.0, 0.9), (16.0, 2.0, 0.6)],
}
FLOOR = 0.10  # off-peak base level; gives a 10% peak-hour share (Philippine HIS peak hours carry about 9-11%)
# From-home share of trips by hour (the browser's DIURNAL_KNOTS, smoothstep-interpolated)
KNOTS = [(0.0, 0.32, 0.30, 0.42), (5.0, 0.55, 0.60, 0.50), (7.5, 0.85, 0.88, 0.55), (10.5, 0.68, 0.70, 0.52),
         (12.5, 0.50, 0.50, 0.50), (15.0, 0.32, 0.28, 0.48), (17.5, 0.15, 0.12, 0.45), (20.5, 0.20, 0.16, 0.42),
         (22.0, 0.25, 0.22, 0.42), (24.0, 0.32, 0.30, 0.42)]
PERIODS = {"am": (6, 9), "md": (9, 16), "pm": (16, 19), "nt": (19, 30)}  # [start, end) hours; nt wraps to 06:00
ASSUMPTIONS = [
    "Hourly departure profiles per purpose assumed from the browser's Bacolod daily curve (peaks 7.5 h, 12.5 h, 17.5 h)",
    "From-home share by hour from the browser's DIURNAL_KNOTS; returns fill the rest of each purpose's daily trips",
    "Off-peak floor set so the AM peak hour carries 10% of daily trips (assumed)",
]


def _intensity(p: str) -> np.ndarray:
    v = np.full(24, FLOOR)
    for c, sd, w in PEAKS[p]:
        v = v + w * np.exp(-0.5 * ((HOURS - c) / sd) ** 2)
    return v


def _from_home_share(p: str) -> np.ndarray:
    col = {"hbw": 1, "hbe": 2, "hbo": 3}.get(p, 3)
    out = np.zeros(24)
    for i, h in enumerate(HOURS):
        for k0, k1 in zip(KNOTS, KNOTS[1:]):
            if k0[0] <= h <= k1[0]:
                t = max(0.0, min(1.0, (h - k0[0]) / (k1[0] - k0[0])))
                w = t * t * (3 - 2 * t)
                out[i] = k0[col] + (k1[col] - k0[col]) * w
                break
    return out


def factors() -> dict[str, dict[str, np.ndarray]]:
    """{purpose: {"out": 24 shares, "back": 24 shares}} for hbw, hbe_basic, hbe_tertiary, hbo; nhb: {"all"}."""
    res: dict[str, dict[str, np.ndarray]] = {}
    for p, base in (("hbw", "hbw"), ("hbe_basic", "hbe"), ("hbe_tertiary", "hbe"), ("hbo", "hbo")):
        inten = _intensity(base)
        s = _from_home_share(base)
        out = inten * s
        back = inten * (1 - s)
        res[p] = {"out": out / out.sum(), "back": back / back.sum()}
    nhb = _intensity("nhb")
    res["nhb"] = {"all": nhb / nhb.sum()}
    return res


def hours_of(period: str) -> list[int]:
    a, b = PERIODS[period]
    return [h % 24 for h in range(a, b)]


def od_for_hours(pa: dict[str, np.ndarray], hours: list[int], f: dict[str, dict[str, np.ndarray]] | None = None) -> np.ndarray:
    """Person-trip OD for the given hours (sum), from PA (home-based) and OD (NHB) daily matrices."""
    f = f or factors()
    od = None
    for p, M in pa.items():
        if p == "nhb":
            part = M * float(sum(f[p]["all"][h] for h in hours))
        else:
            part = M * float(sum(f[p]["out"][h] for h in hours)) + M.T * float(sum(f[p]["back"][h] for h in hours))
        od = part if od is None else od + part
    return od


def peak_hour() -> int:
    f = factors()
    tot = sum(f[p]["out"] + f[p]["back"] for p in f if p != "nhb") + f["nhb"]["all"]
    return int(np.argmax(tot[5:11]) + 5)


del math
