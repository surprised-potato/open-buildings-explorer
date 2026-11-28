"""Geometric corridor graph linker for CV-detected transmission towers and substations.

Strictly CV-only: lines are ONLY reconstructed where supported by collinear tower chains
(or tower chains anchored to OSM towers / substations). No road-following lines are synthesized.
"""
from __future__ import annotations

import collections
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.power_grid.geo_utils import bearing_deg, planar_dist_m, turn_angle_deg  # noqa: E402


@dataclass
class TowerNode:
    id: str
    lon: float
    lat: float
    conf: float
    is_osm: bool = False
    is_substation: bool = False


def cluster_tower_detections(
    detections: list[dict[str, Any]],
    radius_m: float = 28.0,
) -> list[dict[str, Any]]:
    """Confidence-weighted spatial NMS merging overlapping window detections within `radius_m`."""
    if not detections:
        return []
    ordered = sorted(detections, key=lambda d: float(d.get("conf", 0.0)), reverse=True)
    kept: list[dict[str, Any]] = []
    cell = max(radius_m / 110_570.0, 1e-4)
    grid: dict[tuple[int, int], list[int]] = collections.defaultdict(list)

    for det in ordered:
        lon, lat = float(det["lon"]), float(det["lat"])
        conf = float(det.get("conf", 0.5))
        cx, cy = int(math.floor(lon / cell)), int(math.floor(lat / cell))
        merged_idx: int | None = None
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for ki in grid.get((cx + dx, cy + dy), ()):
                    k = kept[ki]
                    if planar_dist_m(lon, lat, k["lon"], k["lat"]) <= radius_m:
                        merged_idx = ki
                        break
                if merged_idx is not None:
                    break
            if merged_idx is not None:
                break

        if merged_idx is not None:
            target = kept[merged_idx]
            w_old = target["_weight"]
            w_new = conf
            tot = w_old + w_new
            target["lon"] = (target["lon"] * w_old + lon * w_new) / tot
            target["lat"] = (target["lat"] * w_old + lat * w_new) / tot
            target["conf"] = max(target["conf"], conf)
            target["_weight"] = tot
        else:
            idx = len(kept)
            kept.append({**det, "lon": lon, "lat": lat, "conf": conf, "_weight": conf})
            grid[(cx, cy)].append(idx)

    for item in kept:
        item.pop("_weight", None)
    return kept


def reconstruct_corridors(
    detected_towers: list[dict[str, Any]],
    *,
    existing_osm_towers: list[dict[str, Any]] | None = None,
    anchor_substations: list[dict[str, Any]] | None = None,
    existing_osm_edges: set[tuple[str, str]] | None = None,
    min_conf: float = 0.30,
    weak_conf: float = 0.14,
    solo_tower_min_conf: float = 0.88,
    min_span_m: float = 65.0,
    max_span_m: float = 560.0,
    bridge_max_m: float = 960.0,
    max_turn_deg: float = 25.0,
    max_anchor_turn_deg: float = 52.0,
) -> dict[str, list[dict[str, Any]]]:
    """Reconstruct multi-tower transmission polylines and filter isolated false-positive towers.

    Returns `{"towers": [...], "lines": [...]}` as GeoJSON Features ready for `build_power_grid.py`.
    """
    clustered = cluster_tower_detections(detected_towers, radius_m=28.0)
    primary_dets = [d for d in clustered if float(d.get("conf", 0.0)) >= min_conf]
    weak_dets = [d for d in clustered if weak_conf <= float(d.get("conf", 0.0)) < min_conf]

    nodes: list[TowerNode] = []
    osm_grid: dict[tuple[int, int], list[tuple[float, float]]] = collections.defaultdict(list)
    dedup_cell = 40.0 / 110_570.0

    for i, ot in enumerate(existing_osm_towers or []):
        lon, lat = float(ot["lon"]), float(ot["lat"])
        tid = str(ot.get("id") or f"osm/tower/{i}")
        nodes.append(TowerNode(id=tid, lon=lon, lat=lat, conf=1.0, is_osm=True))
        osm_grid[(int(math.floor(lon / dedup_cell)), int(math.floor(lat / dedup_cell)))].append((lon, lat))

    for i, sub in enumerate(anchor_substations or []):
        lon, lat = float(sub["lon"]), float(sub["lat"])
        sid = str(sub.get("id") or f"sub/{i}")
        nodes.append(TowerNode(id=sid, lon=lon, lat=lat, conf=1.0, is_substation=True))

    for i, det in enumerate(primary_dets):
        lon, lat = float(det["lon"]), float(det["lat"])
        cx, cy = int(math.floor(lon / dedup_cell)), int(math.floor(lat / dedup_cell))
        near_osm = any(
            planar_dist_m(lon, lat, olon, olat) <= 38.0
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            for olon, olat in osm_grid.get((cx + dx, cy + dy), ())
        )
        if near_osm:
            continue
        did = str(det.get("id") or f"ml/tower/{i:05d}")
        nodes.append(TowerNode(id=did, lon=lon, lat=lat, conf=float(det["conf"])))

    if not nodes:
        return {"towers": [], "lines": []}

    # Spatial index over nodes for candidate span edges
    span_cell = max_span_m / 110_570.0
    node_grid: dict[tuple[int, int], list[int]] = collections.defaultdict(list)
    for idx, nd in enumerate(nodes):
        node_grid[(int(math.floor(nd.lon / span_cell)), int(math.floor(nd.lat / span_cell)))].append(idx)

    raw_edges: dict[tuple[int, int], float] = {}
    adj_candidates: dict[int, list[int]] = collections.defaultdict(list)
    for u, nu in enumerate(nodes):
        cx, cy = int(math.floor(nu.lon / span_cell)), int(math.floor(nu.lat / span_cell))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for v in node_grid.get((cx + dx, cy + dy), ()):
                    if v <= u:
                        continue
                    nv = nodes[v]
                    if nu.is_substation and nv.is_substation:
                        continue
                    d = planar_dist_m(nu.lon, nu.lat, nv.lon, nv.lat)
                    low = 25.0 if (nu.is_substation or nv.is_substation) else min_span_m
                    if low <= d <= max_span_m:
                        raw_edges[(u, v)] = d
                        adj_candidates[u].append(v)
                        adj_candidates[v].append(u)

    # Prune triangle shortcut chords: if u-v-w is nearly collinear, drop direct u-w jump
    chords_to_drop: set[tuple[int, int]] = set()
    for (u, w), duw in raw_edges.items():
        common = set(adj_candidates[u]) & set(adj_candidates[w])
        for v in common:
            duv = raw_edges.get((min(u, v), max(u, v)), 1e9)
            dvw = raw_edges.get((min(v, w), max(v, w)), 1e9)
            if duv + dvw <= 1.09 * duw:
                chords_to_drop.add((u, w))
                break

    cand_adj: dict[int, list[tuple[int, float, float]]] = collections.defaultdict(list)
    for (u, w), d in raw_edges.items():
        if (u, w) in chords_to_drop:
            continue
        b_uw = bearing_deg(nodes[u].lon, nodes[u].lat, nodes[w].lon, nodes[w].lat)
        b_wu = (b_uw + 180.0) % 360.0
        cand_adj[u].append((w, d, b_uw))
        cand_adj[w].append((u, d, b_wu))

    # Structural collinearity support:
    # Step A: find edges participating in any 3-node collinear triplet (u - v - w)
    supported_edges: set[tuple[int, int]] = set()
    node_corridor_bearings: dict[int, list[float]] = collections.defaultdict(list)

    for v, nbrs in cand_adj.items():
        if len(nbrs) < 2 or nodes[v].is_substation:
            continue
        limit_deg = max_anchor_turn_deg if (nodes[v].is_osm or nodes[v].conf >= 0.65) else max_turn_deg
        for i in range(len(nbrs)):
            u, _, b_vu = nbrs[i]
            b_uv = (b_vu + 180.0) % 360.0
            for j in range(i + 1, len(nbrs)):
                w, _, b_vw = nbrs[j]
                infl = turn_angle_deg(b_uv, b_vw)
                if infl <= limit_deg:
                    supported_edges.add((min(u, v), max(u, v)))
                    supported_edges.add((min(v, w), max(v, w)))
                    node_corridor_bearings[u].append(b_uv)
                    node_corridor_bearings[v].extend([b_uv, b_vw])
                    node_corridor_bearings[w].append(b_vw)

    # Step B: propagate support to terminal spans aligned with an already-supported corridor or substation
    for _ in range(4):
        added = False
        for u, nbrs in cand_adj.items():
            u_anchor = nodes[u].is_osm or nodes[u].is_substation
            u_bearings = node_corridor_bearings.get(u, [])
            if not u_anchor and not u_bearings:
                continue
            for v, _, b_uv in nbrs:
                ekey = (min(u, v), max(u, v))
                if ekey in supported_edges:
                    continue
                if u_bearings:
                    # Must align with an existing corridor heading at u
                    tol = max_anchor_turn_deg if (nodes[u].conf >= 0.65 or nodes[v].is_substation) else max_turn_deg
                    if any(
                        min(turn_angle_deg(b, b_uv), turn_angle_deg((b + 180.0) % 360.0, b_uv)) <= tol
                        for b in u_bearings
                    ):
                        supported_edges.add(ekey)
                        node_corridor_bearings[v].append(b_uv)
                        added = True
                elif nodes[u].is_substation and (nodes[v].is_osm or len(cand_adj[v]) >= 2 or nodes[v].conf >= 0.72):
                    supported_edges.add(ekey)
                    node_corridor_bearings[v].append(b_uv)
                    added = True
        if not added:
            break

    # Step C: 1-skip gap bridge (560..960m) between degree-1 chain endpoints (or across a weak detection)
    def _build_supp_adj() -> dict[int, list[int]]:
        g: dict[int, list[int]] = collections.defaultdict(list)
        for a, b in supported_edges:
            g[a].append(b)
            g[b].append(a)
        return g

    supp_adj = _build_supp_adj()
    endpoints = [idx for idx, nd in enumerate(nodes) if len(supp_adj.get(idx, ())) == 1 or nd.is_substation]
    used_endpoints: set[int] = set()
    bridge_candidates: list[tuple[float, int, int]] = []
    for i in range(len(endpoints)):
        u = endpoints[i]
        for j in range(i + 1, len(endpoints)):
            v = endpoints[j]
            if (min(u, v), max(u, v)) in supported_edges or (nodes[u].is_substation and nodes[v].is_substation):
                continue
            d = planar_dist_m(nodes[u].lon, nodes[u].lat, nodes[v].lon, nodes[v].lat)
            if not (min_span_m <= d <= bridge_max_m):
                continue
            b_uv = bearing_deg(nodes[u].lon, nodes[u].lat, nodes[v].lon, nodes[v].lat)

            # Check outward heading compatibility at u and v
            def _aligns_outward(idx: int, target_b: float) -> bool:
                nb = supp_adj.get(idx, [])
                if len(nb) != 1:
                    return nodes[idx].is_substation
                prev = nb[0]
                in_b = bearing_deg(nodes[prev].lon, nodes[prev].lat, nodes[idx].lon, nodes[idx].lat)
                return turn_angle_deg(in_b, target_b) <= 20.0

            ok_u = _aligns_outward(u, b_uv)
            ok_v = _aligns_outward(v, (b_uv + 180.0) % 360.0)
            mid_lon = 0.5 * (nodes[u].lon + nodes[v].lon)
            mid_lat = 0.5 * (nodes[u].lat + nodes[v].lat)
            has_weak_mid = any(planar_dist_m(mid_lon, mid_lat, w["lon"], w["lat"]) <= 45.0 for w in weak_dets)
            if (ok_u and ok_v) or ((ok_u or ok_v) and has_weak_mid):
                bridge_candidates.append((d, u, v))

    bridge_candidates.sort(key=lambda item: item[0])
    for _, u, v in bridge_candidates:
        if u in used_endpoints or v in used_endpoints:
            continue
        supported_edges.add((min(u, v), max(u, v)))
        if not nodes[u].is_substation:
            used_endpoints.add(u)
        if not nodes[v].is_substation:
            used_endpoints.add(v)

    # Filter out edges already mapped in OSM
    osm_edge_ids = existing_osm_edges or set()
    new_edges: set[tuple[int, int]] = set()
    supported_node_idxs: set[int] = set()
    for a, b in supported_edges:
        supported_node_idxs.add(a)
        supported_node_idxs.add(b)
        ida, idb = nodes[a].id, nodes[b].id
        if (ida, idb) in osm_edge_ids or (idb, ida) in osm_edge_ids:
            continue
        if nodes[a].is_osm and nodes[b].is_osm and not osm_edge_ids:
            # When caller didn't pass explicit OSM edge pairs, keep edges if at least one end is new OR bridged
            new_edges.add((a, b))
        else:
            new_edges.add((a, b))

    # Decompose new_edges into clean non-branching LineStrings
    new_adj: dict[int, list[int]] = collections.defaultdict(list)
    for a, b in new_edges:
        new_adj[a].append(b)
        new_adj[b].append(a)

    visited_edges: set[tuple[int, int]] = set()
    polylines: list[list[int]] = []

    # Start walks from degree != 2 nodes first, then any remaining cycles
    starts = [n for n, nb in new_adj.items() if len(nb) != 2] + list(new_adj.keys())
    for start in starts:
        for nxt in new_adj.get(start, ()):
            ekey = (min(start, nxt), max(start, nxt))
            if ekey in visited_edges:
                continue
            visited_edges.add(ekey)
            chain = [start, nxt]
            curr = nxt
            while len(new_adj[curr]) == 2 and not nodes[curr].is_substation:
                n1, n2 = new_adj[curr]
                cand = n2 if n1 == chain[-2] else n1
                ce = (min(curr, cand), max(curr, cand))
                if ce in visited_edges:
                    break
                visited_edges.add(ce)
                chain.append(cand)
                curr = cand
            polylines.append(chain)

    tower_features: list[dict[str, Any]] = []
    for idx, nd in enumerate(nodes):
        if nd.is_osm or nd.is_substation:
            continue
        if idx not in supported_node_idxs and nd.conf < solo_tower_min_conf:
            continue
        tower_features.append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [round(nd.lon, 6), round(nd.lat, 6)]},
                "properties": {
                    "id": nd.id,
                    "kind": "tower",
                    "source": "ml_detected",
                    "confidence": "inferred",
                    "ml_score": round(nd.conf, 3),
                },
            }
        )

    line_features: list[dict[str, Any]] = []
    for c_idx, chain in enumerate(polylines):
        coords = [[round(nodes[i].lon, 6), round(nodes[i].lat, 6)] for i in chain]
        mean_conf = sum(nodes[i].conf for i in chain) / len(chain)
        line_features.append(
            {
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": coords},
                "properties": {
                    "id": f"ml/corridor/{c_idx:04d}",
                    "kind": "line",
                    "source": "ml_detected",
                    "confidence": "inferred",
                    "ml_score": round(mean_conf, 3),
                    "notes": f"CV-reconstructed {len(chain)}-node tower chain",
                },
            }
        )

    return {"towers": tower_features, "lines": line_features}
