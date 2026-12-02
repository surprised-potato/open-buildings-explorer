"""Estimated electricity use per building: the pure parts (classes, weights, calibration).

A building's weight is its share of demand inside one sales class (residential, commercial, industrial, public), in arbitrary
units: people for homes, floor area x an intensity ratio for everything else, switched off where night lights say the
building is probably not electrified. The distribution utility's reported sales for the class, divided by the sum of the
weights of the buildings it serves, give kWh per weight unit. kWh = weight x that factor.

Night lights (HREA) only gate access. They do not set the intensity: HREA is a probability of electrification, not radiance.
"""
from __future__ import annotations

import csv
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
SOURCE_DIR = REPO / "overrides" / "_region" / "power_use"
CLASSES = ["residential", "commercial", "industrial", "public"]
RES, COM, IND, PUB = range(4)

# building_electrification.bin classes -> gate (0 no data, 1 built after 2020, 2 electrified, 3 uncertain, 4-6 unelectrified)
GATE = {0: 1.0, 1: 1.0, 2: 1.0, 3: 0.5, 4: 0.0, 5: 0.0, 6: 0.0}
FLAG_MILL, FLAG_DARK, FLAG_UNCERTAIN, FLAG_NO_PEOPLE = 1, 2, 4, 8
# Floor area standing in for people when the population table is missing (one person per this many m2 of floor area).
M2_PER_PERSON = 25.0


def read_csv(name: str, root: Path | None = None) -> list[dict[str, str]]:
    with ((root or SOURCE_DIR) / name).open(encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def load_intensity(root: Path | None = None) -> dict[str, tuple[int, float]]:
    """building class -> (sales class index, intensity ratio)."""
    return {r["bclass"].strip().lower(): (CLASSES.index(r["sales_class"]), float(r["ratio"])) for r in read_csv("intensity.csv", root)}


def classify(bclass: str | None, intensity: dict[str, tuple[int, float]]) -> tuple[int, float]:
    """(sales class index, ratio); anything not listed is a home."""
    return intensity.get((bclass or "").lower().strip(), (RES, 1.0))


def weight_of(sales_class: int, ratio: float, floor_area_m2: float, people: float | None, el_class: int, mill: bool) -> tuple[float, int]:
    """(weight, flags) of one building."""
    gate = GATE.get(int(el_class), 1.0)
    flags = FLAG_MILL if mill else 0
    if gate == 0.0:
        flags |= FLAG_DARK
    elif gate < 1.0:
        flags |= FLAG_UNCERTAIN
    if sales_class == RES:
        if people is None:
            base = floor_area_m2 / M2_PER_PERSON
            flags |= FLAG_NO_PEOPLE
        else:
            base = people
    else:
        base = floor_area_m2 * ratio
    return float(base * gate), flags


def effective_class(has_public: bool, cls: int) -> int:
    """Utilities without a public-buildings sales line carry public buildings inside commercial."""
    return COM if cls == PUB and not has_public else cls


def utility_sales(root: Path | None = None) -> dict[str, dict[str, Any]]:
    """utility -> {year, mwh: [res, com, ind, pub], unallocated, hasPublic, customers: [res, com, ind], assumedShares}."""
    out: dict[str, dict[str, Any]] = {}
    for r in read_csv("utilities.csv", root):
        u = out.setdefault(r["utility"], {"year": int(r["year"]), "mwh": [0.0] * 4, "unallocated": 0.0, "hasPublic": False,
                                          "customers": [0, 0, 0], "assumedShares": False})
        mwh = float(r["mwh_sold"])
        if r["sales_class"] == "unallocated":
            u["unallocated"] += mwh
        else:
            u["mwh"][CLASSES.index(r["sales_class"])] += mwh
            if r["sales_class"] == "public" and mwh > 0:
                u["hasPublic"] = True
        if "assumed share" in (r.get("note") or ""):
            u["assumedShares"] = True
    for r in read_csv("customers.csv", root):
        out[r["utility"]]["customers"][CLASSES.index(r["sales_class"])] = int(r["customers"])
    return out


def calibrate(weight_sums: dict[str, list[float]], lgu_utility: dict[str, str], sales: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Per utility: kWh per weight unit for each of the four classes, plus the sums behind them.

    weight_sums: lgu -> [res, com, ind, pub] sum of building weights. Classes with no weight get factor 0 and are reported.
    """
    result: dict[str, dict[str, Any]] = {}
    for utility, s in sales.items():
        sums = [0.0] * 4
        for lgu, ws in weight_sums.items():
            if lgu_utility.get(lgu) != utility:
                continue
            for c in range(4):
                sums[effective_class(s["hasPublic"], c)] += ws[c]
        factors = [0.0] * 4
        for c in range(4):
            if s["mwh"][c] > 0 and sums[c] > 0:
                factors[c] = s["mwh"][c] * 1000.0 / sums[c]
        if not s["hasPublic"]:
            factors[PUB] = factors[COM]
        result[utility] = {"factors": factors, "weightSums": sums, "mwh": s["mwh"], "year": s["year"],
                           "empty": [CLASSES[c] for c in range(4) if s["mwh"][c] > 0 and sums[c] == 0]}
    return result
