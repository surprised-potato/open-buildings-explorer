"""Zone-to-zone skims (time, distance, out-of-pocket cost) per mode on the province network.

Paths are least-time paths per mode (each mode has its own free-flow times, so tricycles avoid the national
roads they are banned from), optionally on congested times from an assignment. A path may start and end at
zone nodes but never pass through another zone: every edge into a zone node carries a large penalty that is
removed again from the skim.

Distance along each path comes from the shortest-path predecessors by pointer doubling (log2(depth) vectorised
steps), so no Python loop runs per node.

Intrazonal values: the mean distance between buildings inside the zone (250 m building-count grid of the
LGU's catchment_grid.json, all cell pairs weighted by building counts, x 1.3 circuity), the established
replacement for the "half the nearest neighbour" rule, which fails for large rural barangays.

Out-of-pocket costs (pesos), flagged as assumed in the report:
  car, motorcycle  cost_per_km from the calibrated mode table (fuel and upkeep)
  tricycle         flag-down fare + per km (local ordinances: about P15 first km, then cost_per_km)
  puv              LTFRB traditional jeepney: P13 for the first 4 km, P1.80 per km after
Access and waiting (minutes): puv 6 min walking to and from the route + 5 min wait; tricycle 3 min wait.
"""
from __future__ import annotations

import json
import math
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from .network import MODES, ProvinceNetwork, REPO_ROOT

ZONE_PENALTY = 1e5  # minutes on every edge into a zone node
UNREACHABLE = 1e4
CIRCUITY = 1.3
PUV_ACCESS_MIN = 6.0
PUV_WAIT_MIN = 5.0
TRICYCLE_WAIT_MIN = 3.0
PUV_FARE = (13.0, 4.0, 1.80)  # base fare, km included, per km after
TRICYCLE_FARE = (15.0, 1.0)  # flag-down, km included; per km after = mode cost_per_km
# Perceived out-of-pocket running cost (fuel at about P60/L: car 12 km/L, motorcycle 40 km/L). The mode table's
# cost_per_km includes upkeep and depreciation, which travellers do not weigh per trip.
PERCEIVED_COST_PER_KM = {"car": 5.0, "motorcycle": 1.5}
INTRAZONAL_KMH = {"walk": 4.5, "motorcycle": 22.0, "tricycle": 15.0, "car": 20.0, "puv": 14.0}
ASSUMPTIONS = [
    "Jeepney fare P13 for the first 4 km + P1.80/km (LTFRB traditional jeepney rate); 6 min access walking, 5 min wait",
    "Tricycle fare P15 flag-down for the first km, then the mode's cost per km; 3 min wait",
    "Car and motorcycle costs are perceived fuel cost only: P5/km and P1.5/km (P60/L at 12 and 40 km/L); parking not charged",
    "Intrazonal distance = building-weighted mean distance between 250 m cells x 1.3 circuity",
]


@dataclass
class Skims:
    time: dict[str, np.ndarray]   # minutes, zones x zones (in-vehicle + access + wait)
    ivt: dict[str, np.ndarray]    # in-vehicle (or walking) minutes
    dist: dict[str, np.ndarray]   # km along the path
    cost: dict[str, np.ndarray]   # pesos
    available: dict[str, np.ndarray]  # bool: a path exists (and the mode is allowed for that distance)


def _edge_lookup(net: ProvinceNetwork) -> tuple[np.ndarray, np.ndarray]:
    keys = net.src.astype(np.int64) * net.n_nodes + net.dst.astype(np.int64)
    order = np.argsort(keys)
    return keys[order], order


def _trees(args: tuple[Any, ...]) -> tuple[np.ndarray, np.ndarray]:
    """Least-time costs and path km from `sources` to every zone node (one worker's share)."""
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import dijkstra

    n, src, dst, w, length, sources, zone_nodes, keys_sorted, key_order = args
    g = csr_matrix((w, (src, dst)), shape=(n, n))
    tt, pred = dijkstra(g, directed=True, indices=sources, return_predecessors=True)
    # Length of the edge pred -> node, then pointer doubling up the tree.
    km = np.zeros_like(tt)
    for r in range(len(sources)):
        p = pred[r]
        ok = p >= 0
        key = p[ok].astype(np.int64) * n + np.nonzero(ok)[0]
        pos = np.searchsorted(keys_sorted, key)
        hop = np.zeros(n)
        hop[ok] = length[key_order[np.minimum(pos, len(key_order) - 1)]]
        anc = np.where(ok, p, np.arange(n))
        acc = hop.copy()
        for _ in range(24):  # 2^24 hops: deeper than any path
            nxt = anc[anc]
            if np.array_equal(nxt, anc):
                break
            acc = acc + np.where(anc != np.arange(n), acc[anc], 0.0)
            anc = nxt
        km[r] = acc
    return tt[:, zone_nodes], km[:, zone_nodes]


def path_skims(net: ProvinceNetwork, weights: dict[str, np.ndarray], workers: int = 8) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray]]:
    """Least-time minutes and km between all zone pairs for each mode's edge weights (minutes)."""
    zone_nodes = np.array([z.node for z in net.zones], dtype=np.int64)
    into_zone = net.is_zone[net.dst]
    keys_sorted, key_order = _edge_lookup(net)
    times, dists = {}, {}
    chunks = np.array_split(zone_nodes, max(1, min(workers * 2, len(zone_nodes))))
    with ProcessPoolExecutor(max_workers=workers) as ex:
        for m, w in weights.items():
            ww = np.where(w >= 1e5, np.inf, w) + np.where(into_zone, ZONE_PENALTY, 0.0)
            ok = np.isfinite(ww)
            args = [(net.n_nodes, net.src[ok], net.dst[ok], np.maximum(ww[ok], 1e-6), net.length_km, c, zone_nodes,
                     keys_sorted, key_order) for c in chunks]
            res = list(ex.map(_trees, args))
            tt = np.vstack([r[0] for r in res]) - ZONE_PENALTY
            km = np.vstack([r[1] for r in res])
            bad = ~np.isfinite(tt) | (tt > UNREACHABLE)
            tt[bad] = UNREACHABLE
            km[bad] = UNREACHABLE
            np.fill_diagonal(tt, 0.0)
            np.fill_diagonal(km, 0.0)
            times[m], dists[m] = tt, km
    return times, dists


def intrazonal_km(net: ProvinceNetwork) -> np.ndarray:
    """Mean building-to-building distance inside each zone (km), from the LGU's 250 m building grid."""
    from shapely.geometry import Point, Polygon
    from shapely.prepared import prep

    out = np.zeros(len(net.zones))
    by_lgu: dict[str, list[Any]] = {}
    for z in net.zones:
        by_lgu.setdefault(z.lgu, []).append(z)
    for slug, zs in by_lgu.items():
        state = json.loads((REPO_ROOT / "build" / slug / "trafficsim_state" / "state.json").read_text(encoding="utf-8")) \
            if (REPO_ROOT / "build" / slug / "trafficsim_state" / "state.json").exists() else None
        polys = {}
        for zr in (state or {}).get("zones", []):
            if zr.get("polygon") and len(zr["polygon"]) >= 3:
                polys[zr["name"]] = prep(Polygon([(p[1], p[0]) for p in zr["polygon"]]).buffer(0))
        grid_p = REPO_ROOT / "public" / "data" / slug / "catchment_grid.json"
        cells = []
        if grid_p.exists():
            g = json.loads(grid_p.read_text(encoding="utf-8"))
            ci = {c: i for i, c in enumerate(g["columns"])}
            cells = [(c[ci["lon"]], c[ci["lat"]], c[ci["total_buildings"]]) for c in g["cells"] if c[ci["total_buildings"]] > 0]
        kx = 111.32 * math.cos(math.radians(10.5))
        for z in zs:
            poly = polys.get(z.name)
            inside = [c for c in cells if poly is not None and poly.contains(Point(c[0], c[1]))]
            if len(inside) >= 2:
                xy = np.array([(c[0] * kx, c[1] * 110.57) for c in inside])
                w = np.array([c[2] for c in inside], float)
                d = np.sqrt(((xy[:, None, :] - xy[None, :, :]) ** 2).sum(-1))
                d[d == 0] = 0.125  # buildings in the same cell: about half a cell apart
                out[z.idx] = CIRCUITY * float((w[:, None] * w[None, :] * d).sum() / (w.sum() ** 2))
            else:
                out[z.idx] = CIRCUITY * 0.15
    return out


def build(net: ProvinceNetwork, weights: dict[str, np.ndarray] | None = None, intrazonal: np.ndarray | None = None,
          workers: int = 8) -> Skims:
    weights = weights or {m: net.t0[m] for m in MODES}
    times, dists = path_skims(net, weights, workers=workers)
    izk = intrazonal if intrazonal is not None else intrazonal_km(net)
    cfg = {c["id"]: c for c in net.mode_cfg}
    out = Skims({}, {}, {}, {}, {})
    n = len(net.zones)
    diag = np.arange(n)
    for m in MODES:
        ivt = times[m].copy()
        km = dists[m].copy()
        km[diag, diag] = izk
        ivt[diag, diag] = izk / INTRAZONAL_KMH[m] * 60.0
        avail = ivt < UNREACHABLE
        cpk = PERCEIVED_COST_PER_KM.get(m, float(cfg.get(m, {}).get("cost_per_km", 0.0)))
        if m == "puv":
            base, incl, per = PUV_FARE
            cost = base + per * np.maximum(km - incl, 0.0)
            time = ivt + PUV_ACCESS_MIN + PUV_WAIT_MIN
        elif m == "tricycle":
            base, incl = TRICYCLE_FARE
            cost = base + cpk * np.maximum(km - incl, 0.0)
            time = ivt + TRICYCLE_WAIT_MIN
        else:
            cost = cpk * km
            time = ivt
        out.time[m], out.ivt[m], out.dist[m], out.cost[m], out.available[m] = time, ivt, km, cost, avail
    return out


def save(sk: Skims, path: Path) -> None:
    arrs = {}
    for part in ("time", "ivt", "dist", "cost", "available"):
        for m, a in getattr(sk, part).items():
            arrs[f"{part}:{m}"] = a.astype(np.float32) if a.dtype != bool else a
    np.savez_compressed(path, **arrs)
