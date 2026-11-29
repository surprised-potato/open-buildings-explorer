"""Static user-equilibrium assignment (Frank-Wolfe) of vehicle trips in PCU on the province network.

Vehicles: person trips by mode / occupancy x PCU (the calibrated mode table: motorcycle 0.4, tricycle 0.6, car 1,
jeepney 2). Walking is not road traffic. Two routing classes: tricycles (banned from fast national roads, so
their own free-flow times) and everything else on car times.
Link delay:
  BPR  t = t0 (1 + 0.15 (v/c)^4)                    on ordinary links (the browser simulation's formula)
  Akcelik on links into signalised junctions (OSM signals within 25 m of the node):
       t = t0 + 15 T [(x-1) + sqrt((x-1)^2 + 8 J x / (c T))]  minutes,  T = 1 h, J = 0.5, x = v/c
Motorcycles take 65% of the congestion delay (lane filtering), as in the browser simulation.
Line search: bisection on the Beckmann objective's derivative. Convergence: relative gap.
"""
from __future__ import annotations

import json
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from .network import ProvinceNetwork, REPO_ROOT

ALPHA, BETA = 0.15, 4.0
MAX_MULT = 8.0
AKCELIK_J = 0.5
MOTO_DELAY_SHARE = 0.65
ZONE_PENALTY = 1e5
ASSUMPTIONS = [
    "Link delay BPR (0.15, 4); links into signalised junctions use Akcelik's function (T = 1 h, J = 0.5)",
    "Vehicles = person trips / occupancy x PCU from the calibrated mode table; motorcycles take 65% of congestion delay",
]


@dataclass
class Assignment:
    pcu: np.ndarray            # PCU/h per edge
    mult: np.ndarray           # congested / free-flow time ratio for cars
    gap: list[float] = field(default_factory=list)
    by_mode: dict[str, np.ndarray] = field(default_factory=dict)


def signal_edges(net: ProvinceNetwork) -> np.ndarray:
    """Edges that end at a node within 25 m of an OSM traffic signal (any LGU's transport_osm.json)."""
    from scipy.spatial import cKDTree

    pts = []
    for slug in net.places:
        p = REPO_ROOT / "public" / "data" / slug / "transport_osm.json"
        if p.exists():
            pts += [(s["lon"], s["lat"]) for s in json.loads(p.read_text(encoding="utf-8")).get("signals", []) if "lon" in s]
    flag = np.zeros(net.n_nodes, bool)
    if pts:
        tree = cKDTree(np.column_stack([net.lon, net.lat]))
        for lon, lat in set(pts):
            for i in tree.query_ball_point((lon, lat), 25 / 111_000):
                if not net.is_zone[i]:
                    flag[i] = True
    return flag[net.dst] & ~net.is_connector


def link_time(t0: np.ndarray, v: np.ndarray, cap: np.ndarray, sig: np.ndarray) -> np.ndarray:
    c = np.maximum(cap, 1.0)
    x = v / c
    bpr = t0 * np.minimum(1 + ALPHA * x ** BETA, MAX_MULT)
    ak = t0 + 15.0 * ((x - 1) + np.sqrt((x - 1) ** 2 + 8 * AKCELIK_J * x / c))
    return np.where(sig, np.minimum(ak, t0 * MAX_MULT + 2.0), bpr)


def _aon_chunk(args: tuple[Any, ...]) -> np.ndarray:
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import dijkstra

    n, src, dst, w, eidx, keys_sorted, key_order, origins, dest_nodes, demand = args
    g = csr_matrix((w, (src, dst)), shape=(n, n))
    _, pred = dijkstra(g, directed=True, indices=origins, return_predecessors=True)
    y = np.zeros(len(key_order))
    for r, o in enumerate(origins):
        d = demand[r]
        sel = np.flatnonzero(d > 0)
        if not len(sel):
            continue
        cur = dest_nodes[sel].astype(np.int64)
        wts = d[sel]
        p = pred[r]
        e_all, w_all = [], []
        for _ in range(100000):
            prv = p[cur].astype(np.int64)
            ok = prv >= 0
            if not ok.any():
                break
            cur, prv, wts = cur[ok], prv[ok], wts[ok]
            key = prv * n + cur
            pos = np.searchsorted(keys_sorted, key)
            e_all.append(key_order[np.minimum(pos, len(key_order) - 1)])
            w_all.append(wts)
            keep = prv != o
            cur, wts = prv[keep], wts[keep]
            if not len(cur):
                break
        if e_all:
            y += np.bincount(np.concatenate(e_all), weights=np.concatenate(w_all), minlength=len(key_order))
    return y


def all_or_nothing(net: ProvinceNetwork, times: np.ndarray, demand: np.ndarray, workers: int = 8) -> np.ndarray:
    """Load a zone x zone vehicle matrix on least-time paths; returns flow per edge."""
    zone_nodes = np.array([z.node for z in net.zones], np.int64)
    w = times + np.where(net.is_zone[net.dst], ZONE_PENALTY, 0.0)
    ok = np.isfinite(w) & (w < 1e5 + ZONE_PENALTY)
    keys = net.src.astype(np.int64) * net.n_nodes + net.dst.astype(np.int64)
    order = np.argsort(keys)
    rows = np.flatnonzero(demand.sum(1) > 0)
    chunks = np.array_split(rows, max(1, min(len(rows), workers * 3)))
    args = [(net.n_nodes, net.src[ok], net.dst[ok], np.maximum(w[ok], 1e-6), None, keys[order], order,
             zone_nodes[c], zone_nodes, demand[c]) for c in chunks if len(c)]
    with ProcessPoolExecutor(max_workers=workers) as ex:
        parts = list(ex.map(_aon_chunk, args))
    return np.sum(parts, axis=0) if parts else np.zeros(net.n_edges)


def assign(net: ProvinceNetwork, veh: dict[str, np.ndarray], pcu: dict[str, float], iters: int = 12,
           gap_tol: float = 0.01, workers: int = 8, sig: np.ndarray | None = None) -> Assignment:
    """veh: vehicles per hour per mode (zone x zone). Classes: tricycle on its own times, the rest on car times."""
    sig = signal_edges(net) if sig is None else sig
    cap = net.capacity
    t0_car = np.where(net.t0["car"] >= 1e5, np.inf, net.t0["car"])
    t0_tri = np.where(net.t0["tricycle"] >= 1e5, np.inf, net.t0["tricycle"])
    car_like = sum(veh[m] * pcu[m] for m in veh if m != "tricycle")
    tri = veh.get("tricycle", 0) * pcu.get("tricycle", 0.6)
    finite0 = np.where(np.isfinite(t0_car), t0_car, 0.0)

    def times_for(v: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        tc = link_time(finite0, v, cap, sig)
        mult = np.where(finite0 > 0, tc / np.maximum(finite0, 1e-9), 1.0)
        return np.where(np.isfinite(t0_car), tc, np.inf), np.where(np.isfinite(t0_tri), t0_tri * mult, np.inf)

    def aon(v: np.ndarray) -> np.ndarray:
        tc, tt = times_for(v)
        y = all_or_nothing(net, tc, car_like, workers)
        if isinstance(tri, np.ndarray) and tri.sum() > 0:
            y = y + all_or_nothing(net, tt, tri, workers)
        return y

    v = aon(np.zeros(net.n_edges))
    gaps = []
    for _ in range(iters):
        tc, _ = times_for(v)
        y = aon(v)
        tcf = np.where(np.isfinite(tc), tc, 0.0)
        denom = float((tcf * v).sum())
        gap = float((tcf * (v - y)).sum() / denom) if denom > 0 else 0.0
        gaps.append(round(gap, 5))
        if gap < gap_tol:
            break
        lo, hi = 0.0, 1.0
        d = y - v
        for _ in range(12):
            mid = (lo + hi) / 2
            tm, _ = times_for(v + mid * d)
            deriv = float((np.where(np.isfinite(tm), tm, 0.0) * d).sum())
            lo, hi = (mid, hi) if deriv < 0 else (lo, mid)
        v = v + (lo + hi) / 2 * d
    tc, _ = times_for(v)
    mult = np.where(finite0 > 0, np.where(np.isfinite(tc), tc, finite0) / np.maximum(finite0, 1e-9), 1.0)
    return Assignment(pcu=v, mult=mult, gap=gaps)


def congested_t0(net: ProvinceNetwork, mult: np.ndarray) -> dict[str, np.ndarray]:
    """Per-mode edge times after congestion (walk unaffected; motorcycles take 65% of the delay)."""
    out = {}
    for m, t in net.t0.items():
        if m == "walk":
            out[m] = t
        elif m == "motorcycle":
            out[m] = np.where(t >= 1e5, t, t * (1 + MOTO_DELAY_SHARE * (mult - 1)))
        else:
            out[m] = np.where(t >= 1e5, t, t * mult)
    return out
