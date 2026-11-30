#!/usr/bin/env python3
"""Search for long-diversion run-of-river hydro schemes (the Bago 3 type) on the 90 m bare-earth grid.

The per-reach screen in screen_water_projects.py only looks at one reach with a ~2 km headrace, so it finds
small plants with 15–80 m of head. Large run-of-river plants in Negros (Bago 3: 34.8 MW, 118 m gross head)
divert water at a weir into a long open channel that follows the contour of the valley side for several
kilometres while the river falls away below it, then drop it through a short penstock to a powerhouse far
downstream. This module searches for that layout, following the GIS hydropower-spotting method of
Larentis et al. (2010) and the diversion-layout search of tools such as VAPIDRO-ASTE / HydroBOT:

  1. River network: D8 flow directions and accumulation on the 90 m FABDEM (Whitebox), river cells with
     a catchment of at least MIN_CATCHMENT_KM2; flows from the reach hydrology (specific yield per km²
     of the matching reach in reach_graph.json, scaled to the cell's catchment).
  2. Weir stations every WEIR_SPACING_M along every river.
  3. Headrace: from each weir a least-cost route over the terrain at the channel's own elevation
     (Dijkstra on an 8-connected grid). Cells near the channel level are cheap (contour channel), cells
     much higher are deep cuts, cells lower are aqueducts / embankments over side valleys, and cells far
     above would need a tunnel and are excluded (this search is for surface conveyance like Bago 3).
  4. Powerhouse stations along the river downstream of the weir (up to MAX_RIVER_KM); for each, the best
     forebay among the cells the headrace can reach: gross head, penstock length and friction, design flow
     options from the flow-duration curve, energy with a 10% environmental release, and a component cost
     model (weir, channel by flow, penstock steel, powerhouse + E&M, grid tie, access road).
  5. Each weir keeps its best layout; schemes are then chosen greedily by economic value
     (energy x (reference tariff - LCOE)) so no two share a stretch of river.

Cost model calibrated so the Bago 3 layout costs about its stated PHP 4 billion; screening accuracy only.

Run alone to print the schemes and how they compare with config/water/known_projects.json:
  uv run python -I scripts/hydro_diversion.py
"""
from __future__ import annotations

import json
import math
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT  # noqa: E402

WS_DIR = REPO_ROOT / "public" / "data" / "_region" / "watershed"
CACHE = REPO_ROOT / "data" / "_region" / "watershed" / "diversion_d8_90m.npz"

G = 9.81
PHP_PER_USD = 57.0
ETA = 0.87  # turbine x generator x transformer at rated flow (Bago 3 EIS: 0.88 turbine x generator)
EFLOW_FRAC_MEAN = 0.10  # continuous release, fraction of mean flow (Bago 3 EIS practice)
REF_TARIFF_PHP = 6.0  # PHP/kWh, roughly the hydro feed-in tariff; used only to rank schemes
CRF = 0.1102  # 10% WACC, 25 years
OM_FRAC = 0.02
INDIRECT = 1.30  # engineering, development, contingency

MIN_CATCHMENT_KM2 = 10.0
WEIR_SPACING_M = 500.0
WEIR_RAISE_M = 5.0  # full supply level above the bed at the weir
INTAKE_LOSS_M = 1.0
HEADRACE_SLOPE = 0.0007  # channel bed slope (m/m)
MAX_HEADRACE_EQ_M = 12000.0  # cost-weighted channel length
MAX_RIVER_KM = 20.0
MAX_PENSTOCK_M = 3000.0
MIN_GROSS_HEAD_M = 30.0
MIN_KW = 1000.0
MIN_FOREBAY_OFFSET_M = 400.0  # forebay must be this far (channel) from the weir
SEARCH_RADIUS_M = 9000.0
DESIGN_K = (1.0, 1.3, 1.65)  # design flow as multiples of mean flow (Bago 3: 36.4 / 22 = 1.65)


@dataclass
class Grid:
    z: np.ndarray  # breached DEM, metres (float32)
    raw: np.ndarray  # FABDEM, metres
    ged: np.ndarray  # GEDTM-30, metres
    down: np.ndarray  # flat index of the downstream cell, -1 at outlets
    acc_km2: np.ndarray
    w: int
    h: int
    west: float
    north: float
    dlon: float
    dlat: float
    cell_x: np.ndarray  # metres per cell east-west, per row
    cell_y: float

    def lonlat(self, idx: int | np.ndarray):
        r, c = np.divmod(idx, self.w)
        return self.west + (c + 0.5) * self.dlon, self.north - (r + 0.5) * self.dlat

    def index(self, lon: float, lat: float) -> int:
        c = int((lon - self.west) / self.dlon)
        r = int((self.north - lat) / self.dlat)
        return r * self.w + c


D8 = {1: (-1, 1), 2: (0, 1), 4: (1, 1), 8: (1, 0), 16: (1, -1), 32: (0, -1), 64: (-1, -1), 128: (-1, 0)}


def load_grid() -> Grid:
    meta = json.loads((WS_DIR / "grid_meta.json").read_text())
    w, h = int(meta["width"]), int(meta["height"])
    west, south, east, north = meta["bbox"]
    nd = int(meta["nodata"])
    sc = float(meta["scale"])

    def read(name: str) -> np.ndarray:
        a = np.fromfile(WS_DIR / name, dtype="<i2").reshape(h, w)
        out = a.astype(np.float32) * sc
        out[a == nd] = np.nan
        return out

    raw = read("fabdem_90m.bin")
    ged = read("gedtm30_90m.bin")
    dlon = (east - west) / w
    dlat = (north - south) / h

    if CACHE.exists():
        d = np.load(CACHE)
        zb, down, acc = d["z"], d["down"], d["acc"]
    else:
        zb, down, acc = _whitebox_d8(raw, west, north, dlon, dlat)
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(CACHE, z=zb, down=down, acc=acc)

    lat_rows = north - (np.arange(h) + 0.5) * dlat
    cell_x = dlon * 111320.0 * np.cos(np.radians(lat_rows))
    cell_y = dlat * 110574.0
    acc_km2 = acc * (cell_x[:, None] * cell_y / 1e6)
    return Grid(zb, raw, ged, down.ravel(), acc_km2.ravel(), w, h, west, north, dlon, dlat, cell_x, cell_y)


def _whitebox_d8(raw: np.ndarray, west: float, north: float, dlon: float, dlat: float):
    import rasterio
    import whitebox
    from rasterio.transform import Affine

    h, w = raw.shape
    with tempfile.TemporaryDirectory() as td:
        tdp = Path(td)
        prof = dict(driver="GTiff", width=w, height=h, count=1, dtype="float32", crs="EPSG:4326",
                    transform=Affine(dlon, 0, west, 0, -dlat, north), nodata=-9999.0)
        land = np.isfinite(raw) & (raw > 0.1)
        dem = np.where(land, raw, -9999.0).astype(np.float32)
        with rasterio.open(tdp / "dem.tif", "w", **prof) as dst:
            dst.write(dem, 1)
        wbt = whitebox.WhiteboxTools()
        wbt.set_verbose_mode(False)
        wbt.breach_depressions_least_cost(str(tdp / "dem.tif"), str(tdp / "br.tif"), dist=40, fill=True)
        wbt.d8_pointer(str(tdp / "br.tif"), str(tdp / "ptr.tif"))
        wbt.d8_flow_accumulation(str(tdp / "ptr.tif"), str(tdp / "acc.tif"), out_type="cells", pntr=True)
        with rasterio.open(tdp / "br.tif") as s:
            zb = s.read(1)
        with rasterio.open(tdp / "ptr.tif") as s:
            ptr = s.read(1).astype(np.int32)
        with rasterio.open(tdp / "acc.tif") as s:
            acc = s.read(1).astype(np.float32)
    zb = np.where(land, zb, np.nan).astype(np.float32)
    down = np.full((h, w), -1, dtype=np.int64)
    rr, cc = np.mgrid[0:h, 0:w]
    for code, (dr, dc) in D8.items():
        m = (ptr == code) & land
        r2, c2 = rr[m] + dr, cc[m] + dc
        ok = (r2 >= 0) & (r2 < h) & (c2 >= 0) & (c2 < w)
        idx = np.flatnonzero(m)[ok]
        down.ravel()[idx] = r2[ok] * w + c2[ok]
    acc = np.where(land, acc, 0).astype(np.float32)
    return zb, down, acc


def step_len(g: Grid, a: int, b: int) -> float:
    ra, ca = divmod(a, g.w)
    rb, cb = divmod(b, g.w)
    return math.hypot((cb - ca) * g.cell_x[ra], (rb - ra) * g.cell_y)


# ---------------------------------------------------------------------------------------------- flows


def lognormal_fdc(q50: float, q80: float, q_mean: float) -> np.ndarray:
    """Flows at 400 exceedance probabilities: lognormal through Q50 and Q80, scaled to the mean."""
    p = (np.arange(400) + 0.5) / 400.0
    sig = max(0.15, math.log(max(q50, 1e-6) / max(q80, 1e-6)) / 0.8416)
    from scipy.stats import norm

    q = q50 * np.exp(-sig * norm.ppf(p))
    q *= q_mean / max(1e-9, q.mean())
    return q


@dataclass
class Flow:
    q_mean: float
    q30: float
    q50: float
    q80: float
    q95: float
    fdc: np.ndarray


class FlowField:
    """Specific yields from reach_graph.json, scaled to any river cell's catchment."""

    def __init__(self, graph: dict):
        self.reaches = [r for r in graph["reaches"] if r.get("tot_km2", 0) > 0]
        pts, ids = [], []
        for i, r in enumerate(self.reaches):
            for key in ("start", "mid", "end"):
                pts.append(r[key])
                ids.append(i)
        self.ids = np.array(ids)
        self.tree = cKDTree(np.array(pts) * [math.cos(math.radians(10.5)), 1.0])

    def reach_for(self, lon: float, lat: float, area_km2: float) -> dict:
        _, near = self.tree.query([lon * math.cos(math.radians(10.5)), lat], k=12)
        cands = {int(self.ids[j]) for j in np.atleast_1d(near)}
        best = min(cands, key=lambda i: abs(math.log(max(0.1, self.reaches[i]["tot_km2"]) / max(0.1, area_km2))))
        return self.reaches[best]

    def at(self, lon: float, lat: float, area_km2: float) -> tuple[Flow, dict]:
        r = self.reach_for(lon, lat, area_km2)
        s = area_km2 / r["tot_km2"]
        f = Flow(r["q_mean"] * s, r["q30"] * s, r["q50"] * s, r["q80"] * s, r["q95"] * s,
                 lognormal_fdc(r["q50"] * s, r["q80"] * s, r["q_mean"] * s))
        return f, r


# ---------------------------------------------------------------------------------------------- costs


def penstock(q: float, head: float, length: float) -> tuple[float, float, float]:
    """(diameter m, friction loss m, steel tonnes) for a steel penstock at ~4 m/s."""
    d = max(0.3, min(4.5, math.sqrt(4.0 * q / (math.pi * 4.0))))
    d = math.ceil(d * 20.0) / 20.0
    v = q / (math.pi * d * d / 4.0)
    hf = 0.012 * (length / d) * v * v / (2 * G) * 1.1
    surge = max(10.0, head * 1.25)
    t_mm = max(6.0, 1000.0 * G * surge * d / (2.0 * 140e6) * 1000.0 + 2.0)
    tons = math.pi * d * (t_mm * 0.75 / 1000.0) * length * 7.85
    return d, hf, tons


def scheme_capex_usd(q_d: float, kw: float, headrace_eq_m: float, pen_tons: float, grid_km: float, road_km: float) -> float:
    weir = 1.2e6 * q_d ** 0.55
    channel = 350.0 * q_d ** 0.6 * headrace_eq_m
    pen = pen_tons * 4000.0 * 1.25
    ph = 1.6e6 * (kw / 1000.0) ** 0.7
    line = grid_km * (150_000.0 if kw > 10_000 else 85_000.0)
    road = road_km * 200_000.0
    return (weir + channel + pen + ph + line + road) * INDIRECT


def select_turbine(net_head: float, q: float) -> str:
    if net_head >= 250 or (net_head >= 120 and q < 3.0):
        return "Pelton"
    if net_head >= 30:
        return "Francis"
    return "Kaplan"


# ---------------------------------------------------------------------------------------------- search


def river_cells(g: Grid) -> np.ndarray:
    return np.flatnonzero(g.acc_km2 >= MIN_CATCHMENT_KM2)


def weir_stations(g: Grid, rivers: np.ndarray) -> list[int]:
    """River cells every WEIR_SPACING_M, by distance to the outlet."""
    order = rivers[np.argsort(-g.acc_km2[rivers])]  # downstream first
    dist = {}
    for c in order:
        d = int(g.down[c])
        dist[c] = (dist.get(d, 0.0) + step_len(g, c, d)) if d >= 0 and d in dist else 0.0
    out = []
    for c in order:
        d = int(g.down[c])
        if d < 0 or d not in dist:
            continue
        if math.floor(dist[c] / WEIR_SPACING_M) != math.floor(dist[d] / WEIR_SPACING_M):
            out.append(int(c))
    return out


def downstream_path(g: Grid, start: int, max_m: float) -> tuple[list[int], list[float]]:
    cells, dist = [start], [0.0]
    c = start
    while True:
        d = int(g.down[c])
        if d < 0 or not np.isfinite(g.z.flat[d]):
            break
        dist.append(dist[-1] + step_len(g, c, d))
        cells.append(d)
        c = d
        if dist[-1] > max_m:
            break
    return cells, dist


def headrace_costs(g: Grid, weir: int, c_ref: float):
    """Least-cost channel distances from the weir over a window; returns (cells, eq_dist, preds, window)."""
    r0, c0 = divmod(weir, g.w)
    rad_r = int(SEARCH_RADIUS_M / g.cell_y) + 1
    rad_c = int(SEARCH_RADIUS_M / g.cell_x[r0]) + 1
    ra, rb = max(0, r0 - rad_r), min(g.h, r0 + rad_r + 1)
    ca, cb = max(0, c0 - rad_c), min(g.w, c0 + rad_c + 1)
    zz = g.raw[ra:rb, ca:cb]
    hh, ww = zz.shape
    dz = zz - c_ref
    pen = np.full(zz.shape, np.inf, dtype=np.float64)
    ok = np.isfinite(dz)
    pen[ok & (dz >= -8) & (dz <= 30)] = 1.0
    m = ok & (dz > 30) & (dz <= 70)
    pen[m] = 1.0 + (dz[m] - 30.0) / 20.0
    pen[ok & (dz < -8) & (dz >= -30)] = 3.0
    # The weir cell itself is always passable.
    pen[r0 - ra, c0 - ca] = 1.0

    n = hh * ww
    idx = np.arange(n).reshape(hh, ww)
    rows, cols, wts = [], [], []
    cx = float(g.cell_x[r0])
    cy = g.cell_y
    for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
        a = idx[0:hh - dr, max(0, -dc):ww - max(0, dc)]
        b = idx[dr:hh, max(0, dc):ww - max(0, -dc)]
        pa = pen.ravel()[a.ravel()]
        pb = pen.ravel()[b.ravel()]
        wgt = math.hypot(dc * cx, dr * cy) * (pa + pb) / 2.0
        good = np.isfinite(wgt)
        rows.append(a.ravel()[good])
        cols.append(b.ravel()[good])
        wts.append(wgt[good])
    rr = np.concatenate(rows + cols)
    cc = np.concatenate(cols + rows)
    ww_ = np.concatenate(wts + wts)
    graph = csr_matrix((ww_, (rr, cc)), shape=(n, n))
    src = (r0 - ra) * ww + (c0 - ca)
    dist, pred = dijkstra(graph, directed=False, indices=src, limit=MAX_HEADRACE_EQ_M, return_predecessors=True)
    return dist, pred, (ra, ca, hh, ww)


def evaluate_weir(g: Grid, flows: FlowField, weir: int, grid_tree, grid_scale, road_tree, road_scale) -> dict | None:
    zw = float(g.z.flat[weir])
    if not np.isfinite(zw):
        return None
    path, rdist = downstream_path(g, weir, MAX_RIVER_KM * 1000.0)
    if len(path) < 5:
        return None
    zp = np.array([g.z.flat[c] for c in path])
    fsl = zw + WEIR_RAISE_M
    if fsl - INTAKE_LOSS_M - np.nanmin(zp) - 1.0 < MIN_GROSS_HEAD_M:
        return None

    lon_w, lat_w = g.lonlat(weir)
    flow, reach = flows.at(float(lon_w), float(lat_w), float(g.acc_km2[weir]))
    eflow = EFLOW_FRAC_MEAN * flow.q_mean
    c0 = fsl - INTAKE_LOSS_M
    dist, pred, (ra, ca, hh, ww) = headrace_costs(g, weir, c0 - HEADRACE_SLOPE * 3000.0)
    reach_ok = np.isfinite(dist) & (dist >= MIN_FOREBAY_OFFSET_M)
    if not reach_ok.any():
        return None
    fb_local = np.flatnonzero(reach_ok)
    fr, fc = np.divmod(fb_local, ww)
    fb_glob = (fr + ra) * g.w + (fc + ca)
    fb_lon, fb_lat = g.lonlat(fb_glob)
    fb_elev = c0 - HEADRACE_SLOPE * dist[fb_local]
    kx = 111320.0 * math.cos(math.radians(float(lat_w)))
    fx, fy = fb_lon * kx, fb_lat * 110574.0
    # Keep only forebays within penstock reach of the river below the weir.
    plon, plat = g.lonlat(np.array(path))
    ptree = cKDTree(np.column_stack([plon * kx, plat * 110574.0]))
    near, _ = ptree.query(np.column_stack([fx, fy]), distance_upper_bound=MAX_PENSTOCK_M)
    keep = np.isfinite(near) & (fb_elev - (np.nanmin(zp) + 1.0) >= MIN_GROSS_HEAD_M)
    if not keep.any():
        return None
    fb_local, fb_glob, fb_elev, fx, fy = fb_local[keep], fb_glob[keep], fb_elev[keep], fx[keep], fy[keep]

    # Usable flow per design option.
    opts = []
    for k in DESIGN_K:
        qd = k * flow.q_mean
        usable = np.clip(flow.fdc - eflow, 0.0, qd).mean()
        opts.append((qd, usable))

    best = None
    for i in range(3, len(path)):
        p = path[i]
        twl = float(zp[i]) + 1.0
        heads = fb_elev - twl
        lon_p, lat_p = g.lonlat(p)
        horiz = np.hypot(fx - lon_p * kx, fy - lat_p * 110574.0)
        ok = (heads >= MIN_GROSS_HEAD_M) & (horiz <= MAX_PENSTOCK_M)
        if not ok.any():
            continue
        js = np.flatnonzero(ok)
        gross_v = fsl - twl
        for qd, usable in opts:
            # Vectorised over forebays: friction with a fixed diameter for this flow.
            d = max(0.3, min(4.5, math.sqrt(4.0 * qd / (math.pi * 4.0))))
            d = math.ceil(d * 20.0) / 20.0
            v = qd / (math.pi * d * d / 4.0)
            L = np.hypot(horiz[js], heads[js])
            hf = 0.012 * (L / d) * v * v / (2 * G) * 1.1
            hnet = heads[js] - hf
            kw = ETA * G * qd * hnet
            gwh = ETA * G * usable * hnet * 8.76 / 1000.0
            weir_q = 1.2e6 * qd ** 0.55
            chan = 350.0 * qd ** 0.6 * dist[fb_local[js]]
            t_mm = np.maximum(6.0, 1000.0 * G * np.maximum(10.0, heads[js] * 1.25) * d / (2.0 * 140e6) * 1000.0 + 2.0)
            tons = math.pi * d * (t_mm * 0.75 / 1000.0) * L * 7.85
            ph = 1.6e6 * (np.maximum(kw, 1.0) / 1000.0) ** 0.7
            capex = (weir_q + chan + tons * 5000.0 + ph) * INDIRECT
            lcoe = capex * PHP_PER_USD * (CRF + OM_FRAC) / np.maximum(1.0, gwh * 1e6)
            value = gwh * (REF_TARIFF_PHP - lcoe)
            value[kw < MIN_KW] = -np.inf
            j = int(np.argmax(value))
            if not np.isfinite(value[j]) or value[j] <= 0:
                continue
            if best is None or value[j] > best["value"]:
                best = {
                    "value": float(value[j]),
                    "path_i": i,
                    "fb_local": int(fb_local[js[j]]),
                    "fb_glob": int(fb_glob[js[j]]),
                    "qd": qd,
                    "usable": usable,
                    "gross": float(gross_v),
                    "head_fb": float(heads[js[j]]),
                }
    if best is None:
        return None

    # Full detail for the winning layout (including grid and road distances).
    i = best["path_i"]
    p = path[i]
    lon_p, lat_p = g.lonlat(p)
    lon_f, lat_f = g.lonlat(best["fb_glob"])
    fb_el = float(c0 - HEADRACE_SLOPE * dist[best["fb_local"]])
    twl = float(zp[i]) + 1.0
    qd = best["qd"]
    pen_len = math.hypot(math.hypot((lon_f - lon_p) * kx, (lat_f - lat_p) * 110574.0), fb_el - twl)
    d, hf, tons = penstock(qd, fb_el - twl, pen_len)
    gross = fsl - twl
    net = fb_el - twl - hf
    kw = ETA * G * qd * net
    gwh = ETA * G * best["usable"] * net * 8.76 / 1000.0
    firm_kw = ETA * G * max(0.0, flow.q80 - eflow) * net
    grid_km = _nearest_km(grid_tree, grid_scale, lon_p, lat_p, 15.0)
    road_km = _nearest_km(road_tree, road_scale, lon_p, lat_p, 5.0)
    capex = scheme_capex_usd(qd, kw, float(dist[best["fb_local"]]), tons, grid_km, road_km) * PHP_PER_USD
    lcoe = capex * (CRF + OM_FRAC) / max(1.0, gwh * 1e6)

    # Headrace polyline from the Dijkstra predecessors.
    hr = []
    node = best["fb_local"]
    src_local = (divmod(weir, g.w)[0] - ra) * ww + (divmod(weir, g.w)[1] - ca)
    guard = 0
    while node >= 0 and guard < 5000:
        r, c = divmod(node, ww)
        lo, la = g.lonlat((r + ra) * g.w + (c + ca))
        hr.append([round(float(lo), 5), round(float(la), 5)])
        if node == src_local:
            break
        node = int(pred[node])
        guard += 1
    hr.reverse()
    hr_len = sum(
        math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110574.0) for a, b in zip(hr, hr[1:])
    )

    # Bank: sign of the forebay relative to the river direction weir -> powerhouse.
    vx, vy = (lon_p - lon_w) * kx, (lat_p - lat_w) * 110574.0
    ux, uy = (lon_f - lon_w) * kx, (lat_f - lat_w) * 110574.0
    bank = "left" if vx * uy - vy * ux > 0 else "right"

    gz_w = g.ged.flat[weir]
    gz_p = g.ged.flat[p]
    head_diff = abs((zw - float(zp[i])) - (float(gz_w) - float(gz_p))) if np.isfinite(gz_w) and np.isfinite(gz_p) else 0.0

    return {
        "value": float(gwh * (REF_TARIFF_PHP - lcoe)),
        "bypass_cells": [int(c) for c in path[: i + 1]],
        "reach": reach,
        "scheme": {
            "scheme": "diversion",
            "tot_km2": round(float(g.acc_km2[weir]), 1),
            "q_mean": round(flow.q_mean, 3),
            "q30": round(flow.q30, 3),
            "q50": round(flow.q50, 3),
            "q80": round(flow.q80, 3),
            "q95": round(flow.q95, 3),
            "design_q": round(qd, 2),
            "eflow_q": round(eflow, 3),
            "head_m": round(gross, 1),
            "head_diff_m": round(float(head_diff), 1),
            "weir_coord": [round(float(lon_w), 5), round(float(lat_w), 5)],
            "weir_elev_m": round(fsl, 1),
            "forebay_coord": [round(float(lon_f), 5), round(float(lat_f), 5)],
            "forebay_elev_m": round(fb_el, 1),
            "powerhouse_coord": [round(float(lon_p), 5), round(float(lat_p), 5)],
            "powerhouse_elev_m": round(twl, 1),
            "chosen_bank": bank,
            "headrace_m": int(round(hr_len)),
            "headrace_path": hr,
            "penstock_m": int(round(pen_len)),
            "penstock_diam_m": round(d, 2),
            "penstock_tons": round(tons, 1),
            "gross_head_m": round(gross, 1),
            "net_head_m": round(net, 1),
            "bypass_km": round(rdist[i] / 1000.0, 2),
            "turbine": select_turbine(net, qd),
            "design_kw": int(round(kw)),
            "firm_kw": int(round(firm_kw)),
            "gwh_yr": round(gwh, 2),
            "grid_km": round(grid_km, 2),
            "road_km": round(road_km, 2),
            "capex_m_php": round(capex / 1e6, 1),
            "lcoe_php": round(lcoe, 2),
        },
    }


def _nearest_km(tree, scale, lon, lat, default):
    if tree is None:
        return default
    dd, _ = tree.query([lon * scale, lat])
    return float(dd) * 110.574


def _point_tree(points: list[tuple[float, float]]):
    if not points:
        return None, 1.0
    scale = math.cos(math.radians(10.5))
    return cKDTree(np.array([(x * scale, y) for x, y in points])), scale


def load_infrastructure() -> tuple:
    grid_pts: list[tuple[float, float]] = []
    pg = REPO_ROOT / "public" / "data" / "_region" / "power_grid.geojson"
    if pg.exists():
        for f in json.loads(pg.read_text()).get("features", []):
            geom = f.get("geometry") or {}
            t, cs = geom.get("type"), geom.get("coordinates")
            if t == "Point":
                grid_pts.append(tuple(cs[:2]))
            elif t == "LineString":
                grid_pts.extend(tuple(c[:2]) for c in cs)
            elif t == "MultiLineString":
                for line in cs:
                    grid_pts.extend(tuple(c[:2]) for c in line)
    road_pts: list[tuple[float, float]] = []
    roads = REPO_ROOT / "data" / "osm" / "negros-occidental" / "roads.json"
    if roads.exists():
        rd = json.loads(roads.read_text())
        for el in rd.get("elements", []) if isinstance(rd, dict) else []:
            if el.get("type") == "node" and "lon" in el:
                road_pts.append((float(el["lon"]), float(el["lat"])))
            for pt in el.get("geometry") or []:
                if "lon" in pt:
                    road_pts.append((float(pt["lon"]), float(pt["lat"])))
    gt, gs = _point_tree(grid_pts)
    rt, rs = _point_tree(road_pts[::3])
    return gt, gs, rt, rs


def find_diversion_schemes(limit: int = 40, progress: bool = True, inside=None) -> tuple[list[dict], Grid]:
    """`inside(lon, lat)` limits weirs to the study area (the DEM grid also covers neighbouring provinces)."""
    g = load_grid()
    graph = json.loads((WS_DIR / "reach_graph.json").read_text())
    flows = FlowField(graph)
    gt, gs, rt, rs = load_infrastructure()
    rivers = river_cells(g)
    weirs = weir_stations(g, rivers)
    if inside is not None:
        weirs = [w for w in weirs if inside(*(float(v) for v in g.lonlat(w)))]
    if progress:
        print(f"diversion search: {len(rivers)} river cells >= {MIN_CATCHMENT_KM2:g} km2, {len(weirs)} weir stations", flush=True)
    results = []
    for n, wc in enumerate(weirs):
        res = evaluate_weir(g, flows, wc, gt, gs, rt, rs)
        if res and res["scheme"]["lcoe_php"] < REF_TARIFF_PHP:
            results.append(res)
        if progress and (n + 1) % 500 == 0:
            print(f"  {n + 1}/{len(weirs)} weirs, {len(results)} viable", flush=True)

    # Greedy selection by value; no two schemes share a river cell between weir and powerhouse.
    results.sort(key=lambda r: -r["value"])
    used: set[int] = set()
    chosen = []
    for r in results:
        cells = set(r["bypass_cells"])
        if cells & used:
            continue
        used |= cells
        chosen.append(r)
        if len(chosen) >= limit:
            break
    return chosen, g


def river_path_between(g: Grid, start_ll, end_ll, max_m: float = 30000.0) -> list[int]:
    """River cells from the cell nearest `start_ll` (snapped to the largest catchment nearby) downstream to
    the point nearest `end_ll`."""
    s = _snap_to_river(g, start_ll)
    path, _ = downstream_path(g, s, max_m)
    ex, ey = end_ll
    lons, lats = g.lonlat(np.array(path))
    k = math.cos(math.radians(ey))
    j = int(np.argmin(np.hypot((lons - ex) * k, lats - ey)))
    return [int(c) for c in path[: j + 1]]


def _snap_to_river(g: Grid, ll, radius_cells: int = 3) -> int:
    c0 = g.index(ll[0], ll[1])
    r0, cc0 = divmod(c0, g.w)
    best, best_a = c0, -1.0
    for dr in range(-radius_cells, radius_cells + 1):
        for dc in range(-radius_cells, radius_cells + 1):
            r, c = r0 + dr, cc0 + dc
            if 0 <= r < g.h and 0 <= c < g.w:
                a = float(g.acc_km2[r * g.w + c])
                if a > best_a:
                    best, best_a = r * g.w + c, a
    return best


MATCH_KM = 1.5  # a scheme "is" a known project when both weir and powerhouse are this close
CONFLICT_M = 300.0  # a site touches a known project when its weir/powerhouse is this close to its river stretch


def _km(a, b) -> float:
    k = math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * k * 111.32, (a[1] - b[1]) * 110.574)


def annotate_known(cands: list[dict], g: Grid, known: list[dict]) -> None:
    """Mark candidates that are a known project (known_match) or overlap one's diverted river (conflicts)."""
    for kp in known:
        kcells = set(river_path_between(g, kp["weir_coord"], kp.get("tailrace_coord") or kp["powerhouse_coord"]))
        klon, klat = g.lonlat(np.array(sorted(kcells)))
        kx = math.cos(math.radians(kp["weir_coord"][1]))
        tree = cKDTree(np.column_stack([klon * kx * 111320.0, klat * 110574.0]))
        for c in cands:
            w, p = c.get("weir_coord"), c.get("powerhouse_coord")
            if not w or not p:
                continue
            if _km(w, kp["weir_coord"]) <= MATCH_KM and _km(p, kp["powerhouse_coord"]) <= MATCH_KM:
                c["known_match"] = kp["id"]
                continue
            cells = c.pop("_bypass_cells", None)
            if cells is None:
                cells = river_path_between(g, w, p)
            overlap = len(kcells & set(cells))
            dw, _ = tree.query([w[0] * kx * 111320.0, w[1] * 110574.0])
            dp, _ = tree.query([p[0] * kx * 111320.0, p[1] * 110574.0])
            if overlap or dw <= CONFLICT_M or dp <= CONFLICT_M:
                c.setdefault("conflicts", []).append({
                    "project_id": kp["id"],
                    "project_name": kp["short_name"],
                    "note": "inside the river stretch this project diverts" if overlap >= 3
                    else "next to this project's diverted river stretch",
                })


def province_filter():
    from shapely.geometry import Point, shape
    from shapely.ops import unary_union
    from shapely.prepared import prep

    b = json.loads((REPO_ROOT / "public" / "data" / "_region" / "boundaries.geojson").read_text())
    area = prep(unary_union([shape(f["geometry"]) for f in b["features"] if (f.get("properties") or {}).get("level") == "barangay"]))
    return lambda lon, lat: area.contains(Point(lon, lat))


def main() -> int:
    schemes, g = find_diversion_schemes(inside=province_filter())
    known = json.loads((REPO_ROOT / "config" / "water" / "known_projects.json").read_text())["projects"]
    print(f"\n{len(schemes)} schemes")
    for r in schemes[:25]:
        s = r["scheme"]
        print(f"  {s['weir_coord']} -> {s['powerhouse_coord']}  {s['tot_km2']:6.1f} km2  head {s['gross_head_m']:5.1f} m  "
              f"Q {s['design_q']:5.2f}  {s['design_kw'] / 1000:6.2f} MW  {s['gwh_yr']:6.1f} GWh  hr {s['headrace_m']} m  "
              f"pen {s['penstock_m']} m  PHP {s['lcoe_php']}/kWh  [{r['reach'].get('name')}]")
    for kp in known:
        kpath = set(river_path_between(g, kp["weir_coord"], kp["tailrace_coord"]))
        print(f"\n{kp['short_name']}: weir {kp['weir_coord']}  powerhouse {kp['powerhouse_coord']}  {kp['installed_mw']} MW  "
              f"{kp['gross_head_m']} m  ({len(kpath)} river cells bypassed)")
        for r in schemes:
            ov = len(kpath & set(r["bypass_cells"]))
            if ov:
                s = r["scheme"]
                print(f"  overlaps {ov} cells: {s['weir_coord']} -> {s['powerhouse_coord']}  head {s['gross_head_m']} m  "
                      f"{s['design_kw'] / 1000:.2f} MW  {s['gwh_yr']} GWh  hr {s['headrace_m']} m  PHP {s['capex_m_php']}M")
    return 0


if __name__ == "__main__":
    sys.exit(main())
