"""Which OSM service roads the traffic simulation drives on, and how they join a network.

Rule (chosen 2026-11-29): highway=service ways that are general roads (no service=* tag, or service=alley),
with public access (access not private / no), whose midpoint lies in an urban barangay: area type core,
residential or industrial in barangay_typology.json. Driveways, parking aisles, drive-throughs, private roads,
rural service roads and every track stay in the road inventory only.

Simulation attributes: 20 km/h unless maxspeed is tagged, 800 veh/h per lane (osm_import's default), lanes
per direction by the usual rule. The speed is passed to osm_import.build_graph as an injected maxspeed tag,
so the vendored code is unchanged.

Two ways in:
  networks built from OSM (every LGU but Bacolod): build_road_network.py adds these ways to roads.json's
      before osm_import.build_graph, which splits and keeps the largest connected part as usual.
  Bacolod's calibrated trafficsim state: splice() adds them to the existing network, splitting an existing
      edge only where a service road joins part-way along it, and keeps every existing node, edge index,
      zone, closure and mode constant.
"""
from __future__ import annotations

import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Any, Iterable

SIM_SERVICE_SPEED_KMH = 20
URBAN_TYPES = ("core", "residential", "industrial")
GENERAL_SERVICE = (None, "", "alley")
BLOCKED_ACCESS = ("private", "no")
SPEED_TAG = "obx:sim_speed_assumed"


def is_sim_service_tags(tags: dict[str, str]) -> bool:
    return (tags.get("highway") == "service" and tags.get("service") in GENERAL_SERVICE
            and tags.get("access", "") not in BLOCKED_ACCESS)


def urban_areas(out_dir: Path) -> tuple[Any, int] | None:
    """STRtree of the place's urban barangay outlines (None when there is no area-type file yet)."""
    from shapely.geometry import shape
    from shapely.strtree import STRtree

    typ_path = out_dir / "barangay_typology.json"
    if not typ_path.exists():
        return None
    types = json.loads(typ_path.read_text(encoding="utf-8")).get("barangays", {})
    feats = json.loads((out_dir / "boundaries.geojson").read_text(encoding="utf-8"))["features"]
    geoms = [shape(f["geometry"]).buffer(0) for f in feats
             if f["properties"].get("level") == "barangay"
             and types.get(f["properties"]["name"], {}).get("type") in URBAN_TYPES]
    return (STRtree(geoms), len(geoms)) if geoms else (STRtree([]), 0)


def select(minor_ways: Iterable[dict[str, Any]], urban: tuple[Any, int] | None) -> list[dict[str, Any]]:
    """The service ways the simulation uses, with the assumed speed injected as maxspeed (copied tags)."""
    from shapely.geometry import Point

    if not urban or urban[1] == 0:
        return []
    tree = urban[0]
    out = []
    for w in minor_ways:
        tags = w.get("tags", {})
        geom = w.get("geometry") or []
        if not geom or not is_sim_service_tags(tags):
            continue
        mid = geom[len(geom) // 2]
        if not len(tree.query(Point(mid["lon"], mid["lat"]), predicate="within")):
            continue
        t = dict(tags)
        if not t.get("maxspeed"):
            t["maxspeed"] = str(SIM_SERVICE_SPEED_KMH)
            t[SPEED_TAG] = "yes"
        out.append({**w, "tags": t})
    return out


def strip_injected(tags: dict[str, str]) -> dict[str, str]:
    """Undo select()'s speed injection (for the inventory, which records the speed as assumed)."""
    if tags.get(SPEED_TAG):
        tags = {k: v for k, v in tags.items() if k not in ("maxspeed", SPEED_TAG)}
    return tags


# ---------------------------------------------------------------- splice into an existing state

def splice(P: Any, service_ways: list[dict[str, Any]], road_ways: list[dict[str, Any]]) -> dict[str, Any]:
    """Add `service_ways` (from select()) to the loaded trafficsim Project P in place.

    Junctions follow osm_import.build_graph: a way is cut at its ends and at nodes shared with another way
    (service or road). A cut node that is already a network node (osm<id>) joins there; one that lies on an
    existing edge's shape is made a node by splitting that edge (the first half keeps the edge's index, the
    second half is appended); otherwise it is a new node. New edges outside the largest strongly connected
    component are dropped again. Per-mode times are rebuilt from the car-equivalent time (prepare_modes)."""
    import networkx as nx
    import numpy as np

    import osm_import
    from engine.network import FastNetwork

    net = P.net
    ids = list(net.node_ids)
    index = {nid: i for i, nid in enumerate(ids)}
    lat, lon, zone = list(map(float, net.lat)), list(map(float, net.lon)), list(map(bool, net.is_zone))
    src, dst, eids = list(map(int, net.src)), list(map(int, net.dst)), list(net.edge_ids)
    length, cap, t0r = list(map(float, net.length)), list(map(float, net.capacity)), list(map(float, net.t0_ref))
    geom = [None if g is None else np.asarray(g, float) for g in P.geom]  # (lon, lat) rows
    n_edges0, n_nodes0 = len(src), len(ids)
    closed = set(P.closed)

    ways = [w for w in service_ways if w.get("nodes") and len(w["nodes"]) == len(w.get("geometry") or [])]
    usage: dict[int, int] = defaultdict(int)
    for w in list(road_ways) + ways:
        for nid in set(w.get("nodes", [])):
            usage[nid] += 1
    coord: dict[int, tuple[float, float]] = {}
    for w in ways:
        for nid, p in zip(w["nodes"], w["geometry"]):
            coord[nid] = (p["lat"], p["lon"])

    # Interior shape points of existing road edges, for joins part-way along an edge.
    kx = 111_320.0 * math.cos(math.radians(float(np.mean(net.lat))))
    ky = 110_574.0
    cell: dict[tuple[int, int], set[int]] = defaultdict(set)  # 1 m cells -> edges with an interior point there

    def index_edge(e: int) -> None:
        g = geom[e]
        if g is None or len(g) < 3 or zone[src[e]] or zone[dst[e]]:
            return
        for k in range(1, len(g) - 1):
            cell[(int(g[k][0] * kx), int(g[k][1] * ky))].add(e)

    for e in range(n_edges0):
        index_edge(e)

    def on_edges(la: float, lo: float) -> list[tuple[int, int]]:
        """(edge, interior shape-point index) of every edge passing through this point (within 0.5 m)."""
        x, y = lo * kx, la * ky
        cand = set()
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                cand |= cell.get((int(x) + dx, int(y) + dy), set())
        hits = []
        for e in cand:
            g = geom[e]
            for k in range(1, len(g) - 1):
                if abs(g[k][0] * kx - x) < 0.5 and abs(g[k][1] * ky - y) < 0.5:
                    hits.append((e, k))
                    break
        return hits

    def seg_len(g: Any) -> float:
        return max(osm_import.polyline_length_km([(p[1], p[0]) for p in g]), 0.001)

    split = 0

    def node_for(nid: int) -> int:
        nonlocal split
        key = f"osm{nid}"
        if key in index:
            return index[key]
        la, lo = coord[nid]
        ids.append(key); lat.append(la); lon.append(lo); zone.append(False)
        n = len(ids) - 1
        index[key] = n
        # Split every edge whose shape passes through this point (both directions of a two-way road).
        for e, k in sorted(on_edges(la, lo), key=lambda t: -t[1]):
            g = geom[e]
            first, second = g[:k + 1], g[k:]
            L, L1, L2 = length[e], seg_len(first), seg_len(second)
            f = L1 / max(L1 + L2, 1e-9)
            v = dst[e]
            dst[e] = n; geom[e] = first; length[e] = L * f; t0r[e] = t0r[e] * f
            src.append(n); dst.append(v); eids.append(f"{eids[e]}b"); geom.append(second)
            length.append(L * (1 - f)); cap.append(cap[e]); t0r.append(t0r[e] / f * (1 - f) if f > 0 else t0r[e])
            if e in closed:
                closed.add(len(src) - 1)
            index_edge(len(src) - 1)
            split += 1
        return n

    new_edges: list[int] = []
    seen_pairs = {(s, d) for s, d in zip(src, dst)}
    for w in ways:
        nids = w["nodes"]
        tags = w.get("tags", {})
        cut = [i for i, nid in enumerate(nids) if i in (0, len(nids) - 1) or usage[nid] >= 2]
        direction = osm_import._oneway_direction(tags)
        speed = osm_import._parse_maxspeed(tags.get("maxspeed")) or SIM_SERVICE_SPEED_KMH
        for a, b in zip(cut, cut[1:]):
            if nids[a] == nids[b]:
                continue
            u, v = node_for(nids[a]), node_for(nids[b])
            shape = np.array([(p["lon"], p["lat"]) for p in w["geometry"][a:b + 1]], float)
            L = seg_len(shape)
            dirs = ([(u, v, shape, direction == 1)] if direction >= 0 else []) + \
                   ([(v, u, shape[::-1], direction == -1)] if direction <= 0 else [])
            for x, y, sh, one in dirs:
                if x == y or (x, y) in seen_pairs:
                    continue
                seen_pairs.add((x, y))
                lanes = osm_import._lanes_per_direction(tags, one)
                src.append(x); dst.append(y); eids.append(f"svc{nids[a]}_{nids[b]}_{len(eids)}"); geom.append(sh)
                length.append(L); cap.append(float(osm_import.DEFAULT_LANE_CAPACITY * lanes)); t0r.append(L / speed * 60.0)
                new_edges.append(len(src) - 1)

    # Drop new edges that do not connect both ways to the main network.
    g = nx.DiGraph()
    g.add_edges_from((src[e], dst[e]) for e in range(len(src)) if not (zone[src[e]] or zone[dst[e]]))
    main = max(nx.strongly_connected_components(g), key=len)
    drop = {e for e in new_edges if src[e] not in main or dst[e] not in main}
    keep_e = [e for e in range(len(src)) if e not in drop]
    used = {src[e] for e in keep_e} | {dst[e] for e in keep_e} | set(range(n_nodes0))
    keep_n = [i for i in range(len(ids)) if i in used]
    remap = {old: new for new, old in enumerate(keep_n)}
    assert keep_n[:n_nodes0] == list(range(n_nodes0)) and keep_e[:n_edges0] == list(range(n_edges0))
    e_remap = {old: new for new, old in enumerate(keep_e)}

    mid = next(iter(net.t0))
    t0_arr = np.array([t0r[e] for e in keep_e], float)
    P.net = FastNetwork([ids[i] for i in keep_n], [lat[i] for i in keep_n], [lon[i] for i in keep_n],
                        [zone[i] for i in keep_n], [eids[e] for e in keep_e],
                        [remap[src[e]] for e in keep_e], [remap[dst[e]] for e in keep_e],
                        [length[e] for e in keep_e], [cap[e] for e in keep_e],
                        {mid: t0_arr}, {mid: np.array([length[e] for e in keep_e], float)}, t0_ref=t0_arr)
    P.geom = [geom[e] for e in keep_e]
    P.closed = {e_remap[e] for e in closed if e in e_remap}
    P.flows = P.times = None
    P.prepare_modes()
    return {"service_ways": len(ways), "edges_added": len(new_edges) - len(drop), "edges_split": split,
            "edges_dropped_unconnected": len(drop), "nodes": len(keep_n), "nodes_added": len(keep_n) - n_nodes0,
            "edges": len(keep_e), "edges_before": n_edges0, "nodes_before": n_nodes0}
