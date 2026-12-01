"""Run a traffic scenario (scenarios/<place>/*.json) through the trafficsim engine offline: apply its edits to
the place's calibrated trafficsim state and compare a Frank-Wolfe user-equilibrium assignment with today's.

This is the equilibrium check on the browser simulation (src/scenario/applyScenario.ts): same scenario file,
same edit rules, but the vendored static assignment (vendor/trafficsim/engine/assign.py: BPR, logit mode
choice recomputed from congested times) on the full peak-hour OD, for the AM and PM peaks.

Scenario references are resolved like the browser does:
  segments  -> simulation edges via public/data/<place>/mobility_edge_inventory.json
  edges     -> mobility_network.bin edge index -> trafficsim state edge (same OSM node pair)
  nodes     -> mobility_network.bin node -> state node (same position)

Both runs apply the fixed 20 s delay on motorised approaches to signalised junctions (as the exporter does),
so adding or removing a signal is comparable. Signal retiming has no effect in a static assignment.

Output: build/<place>/scenarios/<scenario id>/report.json (KPIs per period, mode trips, most-changed links)
and link_flows.npz (per state edge: base and scenario PCU flow per period).

Run: uv run python scripts/run_scenario.py --place bacolod scenarios/bacolod/river-bridges-closed.json
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import struct
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, Place, add_place_argument, current_place  # noqa: E402

sys.path.insert(0, str(REPO_ROOT / "vendor" / "trafficsim"))
import osm_import  # noqa: E402
from engine import assign as fast_assign  # noqa: E402
from engine.network import FastNetwork  # noqa: E402
from server import store  # noqa: E402
from server.project import CLOSED_T, Project  # noqa: E402

SIGNAL_DELAY_MIN = 20.0 / 60.0
SIGNAL_SNAP_M = 25.0
MOTORISED = ("motorcycle", "tricycle", "car", "puv")
LANE_CAPACITY = {**osm_import.LANE_CAPACITY}
DEFAULT_LANE_CAPACITY = osm_import.DEFAULT_LANE_CAPACITY
PERIODS = ("am", "pm")


# ---------------------------------------------------------------- inputs

def read_bin(path: Path) -> dict[str, Any]:
    """Nodes, edges and geometry of mobility_network.bin (export_trafficsim_network.write_mobility_network_bin)."""
    buf = path.read_bytes()
    _, _, n_nodes, n_edges, n_pts, _, _, _ = struct.unpack_from("<8I", buf, 0)
    off = 32
    lon = np.frombuffer(buf, "<f4", n_nodes, off); off += 4 * n_nodes
    lat = np.frombuffer(buf, "<f4", n_nodes, off); off += 4 * n_nodes
    off += 4 * n_nodes
    pad = 2 if n_edges % 2 else 0
    src = np.frombuffer(buf, "<u2", n_edges, off).astype(np.int64); off += 2 * n_edges + pad
    dst = np.frombuffer(buf, "<u2", n_edges, off).astype(np.int64); off += 2 * n_edges + pad
    off += 4 * n_edges * 2 + 4 * 5 * n_edges  # length, capacity, t0 x 5 modes
    goffs = np.frombuffer(buf, "<u4", n_edges + 1, off).astype(np.int64); off += 4 * (n_edges + 1)
    gcoords = np.frombuffer(buf, "<f4", 2 * n_pts, off).reshape(-1, 2).astype(np.float64)
    return {"n_nodes": n_nodes, "n_edges": n_edges, "lon": lon.astype(np.float64), "lat": lat.astype(np.float64),
            "src": src, "dst": dst, "goffs": goffs, "gcoords": gcoords}


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    return osm_import.haversine_km(lat1, lon1, lat2, lon2)


def line_km(pts: list[tuple[float, float]]) -> float:
    return max(sum(haversine_km(*a, *b) for a, b in zip(pts, pts[1:])), 0.001)


def split_polyline(pts: list[tuple[float, float]], t: float) -> tuple[list, list, tuple[float, float]]:
    """Same rule as applyScenario.splitPolyline: cut at fraction t of the length."""
    total = line_km(pts)
    target = min(max(t, 0.0), 1.0) * total
    acc = 0.0
    for i in range(1, len(pts)):
        seg = haversine_km(*pts[i - 1], *pts[i])
        if acc + seg >= target or i == len(pts) - 1:
            f = min(1.0, max(0.0, (target - acc) / seg)) if seg > 0 else 0.0
            p = (pts[i - 1][0] + f * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + f * (pts[i][1] - pts[i - 1][1]))
            return pts[:i] + [p], [p] + pts[i:], p
        acc += seg
    return pts, [pts[-1]], pts[-1]


class Resolver:
    """Translate the browser's node / edge / segment indices to trafficsim state indices."""

    def __init__(self, P: Project, bin_net: dict[str, Any], link: dict[str, Any] | None, inventory: dict[str, Any] | None):
        from scipy.spatial import cKDTree

        net = P.net
        self.P = P
        self.bin = bin_net
        tree = cKDTree(np.column_stack([np.asarray(net.lon, float), np.asarray(net.lat, float)]))
        d, idx = tree.query(np.column_stack([bin_net["lon"], bin_net["lat"]]))
        self.node = np.where(d < 2e-5, idx, -1)
        road = ~(np.asarray(net.is_zone)[net.src] | np.asarray(net.is_zone)[net.dst])
        self.edge_by_pair: dict[tuple[int, int], int] = {}
        for e in np.where(road)[0]:
            self.edge_by_pair.setdefault((int(net.src[e]), int(net.dst[e])), int(e))
        self.link = link
        self.inventory = inventory
        self.seg_edges: dict[int, list[int]] = defaultdict(list)
        if link:
            for e, s in enumerate(link["edge_segment"]):
                if s >= 0:
                    self.seg_edges[s].append(e)
        self.unresolved = 0

    def state_node(self, bin_node: int) -> int:
        n = int(self.node[bin_node]) if 0 <= bin_node < len(self.node) else -1
        if n < 0:
            self.unresolved += 1
        return n

    def state_edge(self, bin_edge: int) -> int:
        if not 0 <= bin_edge < self.bin["n_edges"]:
            self.unresolved += 1
            return -1
        u = self.state_node(int(self.bin["src"][bin_edge]))
        v = self.state_node(int(self.bin["dst"][bin_edge]))
        e = self.edge_by_pair.get((u, v), -1)
        if e < 0:
            self.unresolved += 1
        return e

    def bin_edges(self, edit: dict[str, Any], warnings: list[str]) -> list[int]:
        out = set(edit.get("edges") or [])
        segs = edit.get("segments") or []
        if segs and not self.link:
            warnings.append(f"{edit['id']}: road segments need mobility_edge_inventory.json; skipped them")
        for s in segs:
            out.update(self.seg_edges.get(int(s), []))
        return sorted(out)

    def lanes_dir(self, bin_edge: int) -> int | None:
        if not self.link or not self.inventory:
            return None
        s = self.link["edge_segment"][bin_edge] if bin_edge < len(self.link["edge_segment"]) else -1
        col = self.inventory["columns"].get("lanes_dir")
        return int(col[s]) if s >= 0 and col and s < len(col) else None

    def edge_dir(self, bin_edge: int) -> int:
        return int(self.link["edge_dir"][bin_edge]) if self.link and bin_edge < len(self.link["edge_dir"]) else 0


def osm_signal_nodes(P: Project, bin_net: dict[str, Any], res: Resolver, signals: list[list[float]]) -> set[int]:
    """OSM signals snapped to a simulation node within 25 m (the exporter's rule), as state nodes."""
    lat0 = float(np.mean(bin_net["lat"]))
    kx = 111_320.0 * math.cos(math.radians(lat0))
    ky = 110_540.0
    nx = bin_net["lon"] * kx
    ny = bin_net["lat"] * ky
    out: set[int] = set()
    for lon, lat in signals:
        d = np.hypot(nx - lon * kx, ny - lat * ky)
        j = int(np.argmin(d))
        if d[j] <= SIGNAL_SNAP_M:
            s = res.state_node(j)
            if s >= 0:
                out.add(s)
    return out


# ---------------------------------------------------------------- applying edits

class Editable:
    """List copies of the state network; appends only, like the browser."""

    def __init__(self, P: Project):
        n = P.net
        self.ids = list(n.node_ids)
        self.lat = [float(x) for x in n.lat]
        self.lon = [float(x) for x in n.lon]
        self.zone = [bool(x) for x in n.is_zone]
        self.eids = list(n.edge_ids)
        self.src = [int(x) for x in n.src]
        self.dst = [int(x) for x in n.dst]
        self.length = [float(x) for x in n.length]
        self.cap = [float(x) for x in n.capacity]
        self.t0ref = [float(x) for x in n.t0_ref]
        self.geom = [np.asarray(g, float) if g is not None else None for g in P.geom]
        self.closed: set[int] = set(P.closed)
        self.mode_closed: dict[str, set[int]] = defaultdict(set)
        self.appended_from: list[int] = []

    def pts(self, e: int) -> list[tuple[float, float]]:
        g = self.geom[e]
        if g is None or len(g) < 2:
            return [(self.lon[self.src[e]], self.lat[self.src[e]]), (self.lon[self.dst[e]], self.lat[self.dst[e]])]
        return [(float(x), float(y)) for x, y in g]

    def add_node(self, lon: float, lat: float) -> int:
        self.ids.append(f"scn{len(self.ids)}")
        self.lon.append(lon)
        self.lat.append(lat)
        self.zone.append(False)
        return len(self.ids) - 1

    def add_edge(self, u: int, v: int, pts: list[tuple[float, float]], cap: float, t0ref: float, origin: int) -> int:
        self.eids.append(f"scn_e{len(self.eids)}")
        self.src.append(u)
        self.dst.append(v)
        self.length.append(line_km(pts))
        self.cap.append(cap)
        self.t0ref.append(t0ref)
        self.geom.append(np.array(pts, float))
        self.appended_from.append(origin)
        return len(self.src) - 1

    def twin(self, e: int) -> int:
        cands = [k for k in range(len(self.src)) if self.src[k] == self.dst[e] and self.dst[k] == self.src[e] and k != e]
        return min(cands, key=lambda k: abs(self.length[k] - self.length[e])) if cands else -1

    def split(self, e: int, t: float) -> int:
        a, c, p = split_polyline(self.pts(e), t)
        mid = self.add_node(*p)
        for edge, first, second in ((e, a, c),):
            frac = line_km(first) / (line_km(first) + line_km(second))
            self.add_edge(self.src[edge], mid, first, self.cap[edge], self.t0ref[edge] * frac, edge)
            self.add_edge(mid, self.dst[edge], second, self.cap[edge], self.t0ref[edge] * (1 - frac), edge)
            self.closed.add(edge)
        tw = self.twin(e)
        if tw >= 0:
            ta, tc, _ = split_polyline(self.pts(tw), 1 - t)
            g1 = ta[:-1] + [p]
            g2 = [p] + tc[1:]
            frac = line_km(g1) / (line_km(g1) + line_km(g2))
            self.add_edge(self.src[tw], mid, g1, self.cap[tw], self.t0ref[tw] * frac, tw)
            self.add_edge(mid, self.dst[tw], g2, self.cap[tw], self.t0ref[tw] * (1 - frac), tw)
            self.closed.add(tw)
        return mid

    def network(self, P: Project) -> FastNetwork:
        n = P.net
        t0 = {m: np.asarray(self.t0ref, float) for m in n.t0}
        cost = {m: np.asarray(self.length, float) for m in n.cost}
        return FastNetwork(self.ids, self.lat, self.lon, self.zone, self.eids, self.src, self.dst, self.length, self.cap,
                           t0, cost, t0_ref=self.t0ref)


def apply_edits(P: Project, scenario: dict[str, Any], res: Resolver, base_signals: set[int]) -> dict[str, Any]:
    """Edit P's network in place; returns diagnostics and the signal set to use."""
    ed = Editable(P)
    signals = set(base_signals)
    warn: list[str] = []
    stats = {"closed": 0, "modified": 0, "added_edges": 0, "added_nodes": 0, "signals_added": 0, "signals_removed": 0,
             "retimed_ignored": 0, "controls_set": 0, "controls_ignored": 0, "turn_bans_ignored": 0,
             "edits_off": 0}
    n_state_edges = len(ed.src)

    def snap(target: dict[str, Any]) -> int:
        if "node" in target:
            return res.state_node(int(target["node"]))
        e = res.state_edge(int(target["edge"]))
        t = float(target["t"])
        if e < 0:
            return -1
        if t <= 0.02:
            return ed.src[e]
        if t >= 0.98:
            return ed.dst[e]
        stats["added_nodes"] += 1
        before = len(ed.src)
        node = ed.split(e, t)
        stats["added_edges"] += len(ed.src) - before
        return node

    for edit in scenario["edits"]:
        kind = edit["kind"]
        if edit.get("enabled") is False:
            stats["edits_off"] += 1
            continue
        if kind == "close":
            bins = res.bin_edges(edit, warn)
            ids = [e for e in (res.state_edge(b) for b in bins) if e >= 0]
            modes = edit.get("modes")
            for e in ids:
                if modes:
                    for m in modes:
                        ed.mode_closed[m].add(e)
                else:
                    ed.closed.add(e)
            stats["closed"] += len(ids)
        elif kind == "modify":
            bins = res.bin_edges(edit, warn)
            for b in bins:
                e = res.state_edge(b)
                if e < 0:
                    continue
                d = res.edge_dir(b)
                dir_lanes = edit.get("lanesBwd") if d == -1 else edit.get("lanesFwd")
                if dir_lanes == 0:
                    # no lanes this way: one-way the other way
                    ed.closed.add(e)
                elif dir_lanes:
                    # per-direction lanes (along / against the OSM way); a reverse carriageway a direction edit
                    # added earlier follows with the other count
                    old = res.lanes_dir(b) or max(1, round(ed.cap[e] / 800))
                    ed.cap[e] = ed.cap[e] / max(1, old) * float(dir_lanes)
                    tw = ed.twin(e)
                    other = edit.get("lanesFwd") if d == -1 else edit.get("lanesBwd")
                    if other and tw >= len(ed.src) - len(ed.appended_from):
                        ed.cap[tw] = ed.cap[tw] / max(1, old) * float(other)
                elif edit.get("lanesPerDir"):
                    old = res.lanes_dir(b) or max(1, round(ed.cap[e] / 800))
                    ed.cap[e] = ed.cap[e] / max(1, old) * float(edit["lanesPerDir"])
                if edit.get("capacityFactor"):
                    ed.cap[e] *= float(edit["capacityFactor"])
                if edit.get("speedKmh"):
                    ed.t0ref[e] = max(ed.length[e] / float(edit["speedKmh"]) * 60.0, 1e-4)
                ow = edit.get("oneway")
                if ow == "forward" and d == -1 or ow == "backward" and d == 1:
                    ed.closed.add(e)
                if ow == "both" and ed.twin(e) < 0:
                    ed.add_edge(ed.dst[e], ed.src[e], ed.pts(e)[::-1], ed.cap[e], ed.t0ref[e], e)
                    stats["added_edges"] += 1
                stats["modified"] += 1
        elif kind == "direction":
            flow = edit.get("flow")
            for b in res.bin_edges(edit, warn):
                e = res.state_edge(b)
                if e < 0:
                    continue
                d = res.edge_dir(b)
                if flow == "ab" and d == -1 or flow == "ba" and d == 1:
                    # a two-way road made one-way keeps its carriageway: the other direction's lanes (and
                    # capacity) now carry this way too
                    tw = ed.twin(e)
                    if e not in ed.closed and tw >= 0 and tw not in ed.closed:
                        ed.cap[tw] += ed.cap[e]
                    ed.closed.add(e)
                if flow == "both" and ed.twin(e) < 0:
                    ed.add_edge(ed.dst[e], ed.src[e], ed.pts(e)[::-1], ed.cap[e], ed.t0ref[e], e)
                    stats["added_edges"] += 1
                stats["modified"] += 1
        elif kind == "junction":
            n = res.state_node(int(edit["node"]))
            if n < 0:
                warn.append(f"{edit['id']}: node {edit['node']} is not in the network")
                continue
            control = edit.get("control")
            if control == "signal":
                if n not in signals:
                    stats["signals_added"] += 1
                signals.add(n)
                stats["controls_set"] += 1
            elif control:
                # signs, priority and no control have no delay model in a static assignment; the signal is dropped
                if n in signals:
                    stats["signals_removed"] += 1
                signals.discard(n)
                stats["controls_set"] += 1
                if control != "uncontrolled":
                    stats["controls_ignored"] += 1
            if edit.get("cycleSec") or edit.get("greenSplitsSec"):
                stats["retimed_ignored"] += 1
            for a in edit.get("approaches", []):
                stats["turn_bans_ignored"] += len(a.get("banTurns", []))
        elif kind == "addRoad":
            u = snap(edit["start"])
            v = snap(edit["end"])
            if u < 0 or v < 0 or u == v:
                warn.append(f"{edit['id']}: road ends could not be placed on the network; skipped")
                continue
            pts = [(float(p[0]), float(p[1])) for p in edit["points"]]
            pts[0] = (ed.lon[u], ed.lat[u])
            pts[-1] = (ed.lon[v], ed.lat[v])
            cap = LANE_CAPACITY.get(edit.get("roadClass", ""), DEFAULT_LANE_CAPACITY) * max(1, int(edit.get("lanesPerDir", 1)))
            t0 = line_km(pts) / float(edit["speedKmh"]) * 60.0
            ed.add_edge(u, v, pts, cap, t0, -1)
            stats["added_edges"] += 1
            if edit.get("twoWay", True):
                ed.add_edge(v, u, pts[::-1], cap, t0, -1)
                stats["added_edges"] += 1
        elif kind == "signal":
            n = res.state_node(int(edit["node"]))
            if n < 0:
                warn.append(f"{edit['id']}: node {edit['node']} is not in the network")
            elif edit["action"] == "add":
                signals.add(n)
                stats["signals_added"] += 1
            elif edit["action"] == "remove":
                signals.discard(n)
                stats["signals_removed"] += 1
            else:
                stats["retimed_ignored"] += 1
        else:
            warn.append(f"{edit.get('id')}: unknown edit kind {kind}")

    P.net = ed.network(P)
    P.geom = ed.geom
    P.closed = ed.closed
    if res.unresolved:
        warn.append(f"{res.unresolved} references could not be matched to the trafficsim state (OSM snapshot changed?)")
    return {"stats": stats, "warnings": warn, "mode_closed": ed.mode_closed, "signals": signals,
            "n_state_edges": n_state_edges, "appended_from": ed.appended_from}


def prepare(P: Project, signals: set[int], mode_closed: dict[str, set[int]]) -> None:
    """Per-mode times from the car-equivalent times, then mode-only closures and the signal delay."""
    P.prepare_modes()
    net = P.net
    for m, ids in mode_closed.items():
        if m in net.t0 and ids:
            net.t0[m][sorted(ids)] = CLOSED_T
    if signals:
        hit = np.isin(np.asarray(net.dst), np.fromiter(signals, dtype=np.int64))
        for m in MOTORISED:
            if m in net.t0:
                a = net.t0[m]
                net.t0[m] = np.where(hit & (a < CLOSED_T), a + SIGNAL_DELAY_MIN, a)


# ---------------------------------------------------------------- assignment and KPIs

def run_period(P: Project, period: str, iterations: int) -> tuple[fast_assign.AssignResult, float]:
    P.update_econ({"period": period})
    P.economic_demand()
    t = time.time()
    res = fast_assign.assign(P.net, dict(P.modes), dict(P.od), max_iterations=iterations, gap_tolerance=0.005)
    return res, time.time() - t


def kpis(P: Project, r: fast_assign.AssignResult) -> dict[str, Any]:
    net = P.net
    road = ~(np.asarray(net.is_zone)[net.src] | np.asarray(net.is_zone)[net.dst])
    pcu = r.total_flow
    times = r.times or {}
    pcu_h = sum(float((r.flows[m][road] * times[m][road]).sum()) / 60.0 for m in r.flows if m in times)
    pcu_km = float((pcu[road] * np.asarray(net.length)[road]).sum())
    vc = np.where(np.asarray(net.capacity) > 0, pcu / np.asarray(net.capacity), 0.0)
    trips = sum(r.mode_trips.values()) or 1.0
    return {
        "person_trips": round(r.total_trips, 1),
        "unreachable_trips": round(r.unreachable_trips, 1),
        "unreachable_pairs": int(r.unreachable_pairs),
        "pcu_hours": round(pcu_h, 1),
        "pcu_km": round(pcu_km, 1),
        "avg_speed_kmh": round(pcu_km / pcu_h, 2) if pcu_h > 0 else None,
        "links_over_capacity": int((vc[road] > 1.0).sum()),
        "links_vc_085": int((vc[road] >= 0.85).sum()),
        "max_vc": round(float(vc[road].max()) if road.any() else 0.0, 2),
        "mode_trips": {m: round(v, 1) for m, v in r.mode_trips.items()},
        "mode_share": {m: round(v / trips, 4) for m, v in r.mode_trips.items()},
        "iterations": r.iterations,
        "gap": round(r.gap, 5) if math.isfinite(r.gap) else None,
        "converged": r.converged,
    }


DEFAULT_UTILITY = {"tripTime": 5, "signalDelay": 3, "congestedLinks": 4, "speed": 2, "tripLength": 1, "unreachable": 8}


def utility(base: dict[str, Any], scen: dict[str, Any], weights: dict[str, float] | None = None) -> dict[str, Any]:
    """The browser's scoring function (src/scenario/utility.ts) on what a static assignment can measure.

    tripTime <- PCU-hours, speed <- average speed, congestedLinks <- links at V/C >= 0.85,
    unreachable <- unreachable trips as a % of person trips. signalDelay and tripLength are not measured here
    and score 0. U = -sum(weight x change), changes in percent; a higher score is better.
    """
    w = {**DEFAULT_UTILITY, **(weights or {})}

    def pct(k: str, floor: float = 1e-6, sign: int = 1) -> float:
        a, b = base.get(k), scen.get(k)
        if not isinstance(a, (int, float)) or not isinstance(b, (int, float)):
            return 0.0
        return sign * 100.0 * (b - a) / max(abs(a), floor)

    trips = scen.get("person_trips") or 1.0
    changes = {
        "tripTime": pct("pcu_hours"),
        "speed": pct("avg_speed_kmh", sign=-1),
        "congestedLinks": pct("links_vc_085", floor=5),
        "unreachable": 100.0 * (scen.get("unreachable_trips", 0) - base.get("unreachable_trips", 0)) / trips,
        "signalDelay": 0.0,
        "tripLength": 0.0,
    }
    terms = {k: round(-max(0.0, float(w[k])) * c, 3) for k, c in changes.items()}
    return {"score": round(sum(terms.values()), 3), "terms": terms, "weights": w}


def delta(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for k, v in a.items():
        w = b.get(k)
        if isinstance(v, (int, float)) and isinstance(w, (int, float)):
            out[k] = {"base": v, "scenario": w, "change": round(w - v, 3), "pct": round(100 * (w - v) / v, 2) if v else None}
    return out


def changed_links(base_flow: np.ndarray, scen_flow: np.ndarray, n_base: int, appended_from: list[int],
                  names: list[str | None] | None, state_to_bin: dict[int, int], top: int = 15) -> dict[str, Any]:
    """Base edges with the largest flow gains and losses (split halves count toward the edge they replaced),
    and the flow on new roads."""
    scen_on_base = scen_flow[:n_base].copy()
    for k, origin in enumerate(appended_from):
        if origin >= 0:
            scen_on_base[origin] = max(scen_on_base[origin], scen_flow[n_base + k])
    d = scen_on_base - base_flow

    def row(e: int) -> dict[str, Any]:
        b = state_to_bin.get(int(e))
        return {"state_edge": int(e), "sim_edge": b, "street": names[b] if names and b is not None else None,
                "base_pcu": round(float(base_flow[e]), 1), "scenario_pcu": round(float(scen_on_base[e]), 1),
                "change": round(float(d[e]), 1)}

    up = [row(e) for e in np.argsort(-d)[:top] if d[e] >= 1]
    down = [row(e) for e in np.argsort(d)[:top] if d[e] <= -1]
    new = [{"state_edge": n_base + k, "scenario_pcu": round(float(scen_flow[n_base + k]), 1)}
           for k, origin in enumerate(appended_from) if origin < 0]
    return {"increases": up, "decreases": down, "new_roads": new}


# ---------------------------------------------------------------- main

def load_project(state_dir: Path) -> Project:
    P = Project()
    if not store.load(P, str(state_dir)):
        raise SystemExit(f"No trafficsim state in {state_dir}")
    return P


def run(place: Place, scenario_path: Path, state_dir: Path, iterations: int, periods: tuple[str, ...]) -> dict[str, Any]:
    scenario = json.loads(scenario_path.read_text(encoding="utf-8"))
    out_dir = place.out_dir
    bin_net = read_bin(out_dir / "mobility_network.bin")
    if scenario.get("base") and (scenario["base"].get("nNodes"), scenario["base"].get("nEdges")) != (bin_net["n_nodes"], bin_net["n_edges"]):
        print(f"warning: scenario drawn on {scenario['base']} but the network has {bin_net['n_nodes']} nodes / {bin_net['n_edges']} edges")
    link_path = out_dir / "mobility_edge_inventory.json"
    inv_path = out_dir / "road_inventory.json"
    link = json.loads(link_path.read_text(encoding="utf-8")) if link_path.exists() else None
    inventory = json.loads(inv_path.read_text(encoding="utf-8")) if inv_path.exists() else None
    transport_path = out_dir / "transport_osm.json"
    osm_signals = json.loads(transport_path.read_text(encoding="utf-8")).get("signals", []) if transport_path.exists() else []
    streets_path = out_dir / "mobility_edge_streets.json"
    names = None
    if streets_path.exists():
        st = json.loads(streets_path.read_text(encoding="utf-8"))
        names = [st["names"][i] if i != 65535 else None for i in st["edge"]]

    base_P = load_project(state_dir)
    res = Resolver(base_P, bin_net, link, inventory)
    signals = osm_signal_nodes(base_P, bin_net, res, osm_signals)
    state_to_bin = {}
    for b in range(bin_net["n_edges"]):
        e = res.edge_by_pair.get((int(res.node[bin_net["src"][b]]), int(res.node[bin_net["dst"][b]])), -1)
        if e >= 0:
            state_to_bin[e] = b
    res.unresolved = 0

    scen_P = load_project(state_dir)
    scen_res = Resolver(scen_P, bin_net, link, inventory)
    applied = apply_edits(scen_P, scenario, scen_res, signals)
    prepare(base_P, signals, {})
    prepare(scen_P, applied["signals"], applied["mode_closed"])

    report: dict[str, Any] = {
        "scenario": {"id": scenario.get("id"), "name": scenario.get("name"), "file": str(scenario_path), "edits": len(scenario["edits"])},
        "place": place.slug,
        "engine": "vendor/trafficsim engine.assign (Frank-Wolfe user equilibrium, BPR 0.15/4, logit mode choice)",
        "applied": applied["stats"],
        "warnings": applied["warnings"],
        "osm_signal_nodes": len(signals),
        "periods": {},
    }
    flows: dict[str, np.ndarray] = {}
    for period in periods:
        rb, tb = run_period(base_P, period, iterations)
        rs, ts = run_period(scen_P, period, iterations)
        kb, ks = kpis(base_P, rb), kpis(scen_P, rs)
        report["periods"][period] = {
            "base": kb,
            "scenario": ks,
            "change": delta(kb, ks),
            "utility": utility(kb, ks, (scenario.get("utility") or {}).get("weights")),
            "mode_trips_change": {m: round(ks["mode_trips"].get(m, 0) - kb["mode_trips"].get(m, 0), 1) for m in kb["mode_trips"]},
            "links": changed_links(rb.total_flow, rs.total_flow, applied["n_state_edges"], applied["appended_from"],
                                   names, state_to_bin),
            "seconds": {"base": round(tb, 1), "scenario": round(ts, 1)},
        }
        flows[f"base_{period}"] = rb.total_flow.astype(np.float32)
        flows[f"scenario_{period}"] = rs.total_flow.astype(np.float32)
        print(f"{period}: PCU-hours {kb['pcu_hours']:.0f} -> {ks['pcu_hours']:.0f}, "
              f"unreachable trips {kb['unreachable_trips']:.0f} -> {ks['unreachable_trips']:.0f}, "
              f"links over capacity {kb['links_over_capacity']} -> {ks['links_over_capacity']} "
              f"({tb + ts:.0f} s)")

    dest = REPO_ROOT / "build" / place.slug / "scenarios" / str(scenario.get("id") or scenario_path.stem)
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    np.savez_compressed(dest / "link_flows.npz", **flows)
    report["output"] = str(dest)
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    ap.add_argument("scenario", type=Path, help="scenario JSON file")
    ap.add_argument("--state-dir", type=Path, default=None)
    ap.add_argument("--iterations", type=int, default=20, help="Frank-Wolfe iterations (default 20)")
    ap.add_argument("--periods", default="am,pm", help="am, pm or am,pm")
    args = ap.parse_args()
    place = current_place()
    state_dir = args.state_dir or ((REPO_ROOT / "build" / place.slug / "trafficsim_state") if ((REPO_ROOT / "build" / place.slug / "trafficsim_state") / "state.json").exists() else place.trafficsim_state or (REPO_ROOT / "build" / place.slug / "trafficsim_state"))
    periods = tuple(p for p in args.periods.split(",") if p in PERIODS)
    rep = run(place, args.scenario, state_dir, args.iterations, periods)
    print(f"Applied: {rep['applied']}")
    for w in rep["warnings"]:
        print(f"warning: {w}")
    print(f"-> {rep['output']}/report.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
