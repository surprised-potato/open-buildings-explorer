"""Per-LGU subarea matrices with gateway zones, and background link volumes for each LGU's simulation network.

Subarea extraction (standard VISUM / Cube practice): every province trip whose car path touches LGU L appears
in L's matrix, with each end that lies outside L replaced by the gateway node where the path enters or leaves:
  internal -> internal      zone i -> zone j
  internal -> external      zone i -> exit gateway
  external -> internal      entry gateway -> zone j
  through traffic           entry gateway -> exit gateway
Paths come from the final congested car-time trees (all motorised modes; walking trips between LGUs follow the
same gateways). A path segment belongs to an LGU by the state its edges came from.

Outputs per LGU (public/data/<slug>/):
  demand_od.bin   DMAT v1: header 8 x u32 [magic 'DMAT', version 1, nPurposes, nModes, nZones, nGateways, 0, 0],
                  then float32 daily trips [purpose][mode][from][to], from/to over the LGU's zones (in
                  mobility_zones.json order) followed by its gateways. Home-based purposes are production ->
                  attraction pairs (one pair = a trip out and the trip back); NHB is one-way trips.
  demand_od.json  purposes, modes, hourly factors, gateways (simulation node index, lon/lat, daily trips),
                  zone names and the model version.
  background_flows.bin  float32 [period][edge] PCU/h for the LGU's mobility_network.bin edges (periods am, md,
                  pm, nt: the average hour of each), from the province assignment.
"""
from __future__ import annotations

import json
import struct
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np

from .network import ProvinceNetwork, REPO_ROOT

SCRIPTS = Path(__file__).resolve().parents[1]
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

MAGIC_DMAT = 0x54414D44  # 'DMAT' little-endian
DMAT_VERSION = 1
ZONE_PENALTY = 1e5
MIN_GATEWAY_TRIPS = 50.0  # daily trips; smaller gateways merge into the nearest larger one


def _segments_chunk(args: tuple[Any, ...]) -> list[tuple[int, int, int, int, int, int]]:
    """For each (origin, destination) pair of this chunk: one record per LGU the car path passes through,
    (origin zone, dest zone, lgu, entry node, exit node, flags) with flags bit0 = path starts in this segment,
    bit1 = path ends in it."""
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import dijkstra

    n, src, dst, w, keys_sorted, key_order, edge_lgu, origins_z, zone_nodes = args
    g = csr_matrix((w, (src, dst)), shape=(n, n))
    _, pred = dijkstra(g, directed=True, indices=zone_nodes[origins_z], return_predecessors=True)
    out: list[tuple[int, int, int, int, int, int]] = []
    nz = len(zone_nodes)
    for r, oz in enumerate(origins_z):
        o = zone_nodes[oz]
        p = pred[r]
        dz = np.array([d for d in range(nz) if d != oz])
        cur = zone_nodes[dz].astype(np.int64)
        pair = np.arange(len(dz))
        steps_pair, steps_lgu, steps_from, steps_to, steps_k = [], [], [], [], []
        k = 0
        while len(cur):
            prv = p[cur].astype(np.int64)
            ok = prv >= 0
            cur, prv, pair = cur[ok], prv[ok], pair[ok]
            if not len(cur):
                break
            key = prv * n + cur
            e = key_order[np.minimum(np.searchsorted(keys_sorted, key), len(key_order) - 1)]
            steps_pair.append(pair)
            steps_lgu.append(edge_lgu[e])
            steps_from.append(prv)
            steps_to.append(cur)
            steps_k.append(np.full(len(pair), k))
            k += 1
            keep = prv != o
            cur, pair = prv[keep], pair[keep]
        if not steps_pair:
            continue
        P = np.concatenate(steps_pair)
        L = np.concatenate(steps_lgu)
        F = np.concatenate(steps_from)
        T = np.concatenate(steps_to)
        K = np.concatenate(steps_k)
        order = np.lexsort((-K, P))  # by pair, then forward along the path (k descending)
        P, L, F, T, K = P[order], L[order], F[order], T[order], K[order]
        new_seg = np.ones(len(P), bool)
        new_seg[1:] = (P[1:] != P[:-1]) | (L[1:] != L[:-1])
        starts = np.flatnonzero(new_seg)
        ends = np.append(starts[1:], len(P)) - 1
        first_of_pair = np.ones(len(starts), bool)
        first_of_pair[1:] = P[starts[1:]] != P[starts[:-1]]
        last_of_pair = np.ones(len(starts), bool)
        last_of_pair[:-1] = P[starts[:-1]] != P[starts[1:]]
        for s0, s1, fp, lp in zip(starts, ends, first_of_pair, last_of_pair):
            out.append((int(oz), int(dz[P[s0]]), int(L[s0]), int(F[s0]), int(T[s1]), int(fp) | (int(lp) << 1)))
    return out


def path_segments(net: ProvinceNetwork, car_times: np.ndarray, workers: int = 8) -> list[tuple[int, int, int, int, int, int]]:
    zone_nodes = np.array([z.node for z in net.zones], np.int64)
    w = car_times + np.where(net.is_zone[net.dst], ZONE_PENALTY, 0.0)
    ok = np.isfinite(w) & (w < 1e5 + ZONE_PENALTY)
    keys = net.src.astype(np.int64) * net.n_nodes + net.dst.astype(np.int64)
    order = np.argsort(keys)
    keys_ok = keys[order]
    chunks = np.array_split(np.arange(len(zone_nodes)), workers * 4)
    args = [(net.n_nodes, net.src[ok], net.dst[ok], np.maximum(w[ok], 1e-6), keys_ok, order, net.edge_lgu, c, zone_nodes)
            for c in chunks if len(c)]
    with ProcessPoolExecutor(max_workers=workers) as ex:
        parts = list(ex.map(_segments_chunk, args))
    return [s for part in parts for s in part]


def _bin_osm_nodes(slug: str) -> tuple[list[int | None], dict[str, Any]]:
    """OSM id of each node of the LGU's mobility_network.bin (by position against its state)."""
    from build_road_inventory import read_network_bin, sim_node_by_osm, state_osm_nodes

    sd = REPO_ROOT / "build" / slug / "trafficsim_state"
    net = read_network_bin(REPO_ROOT / "public" / "data" / slug / "mobility_network.bin")
    st_osm, st_lon, st_lat = state_osm_nodes(sd)
    return sim_node_by_osm(net, st_osm, st_lon, st_lat), net


def write_subareas(net: ProvinceNetwork, segs: list[tuple[int, int, int, int, int, int]],
                   daily: dict[str, dict[str, np.ndarray]], purposes: tuple[str, ...], modes: tuple[str, ...],
                   factors: dict[str, dict[str, np.ndarray]], link_pcu: dict[str, np.ndarray],
                   version: str) -> dict[str, Any]:
    """daily[purpose][mode]: zone x zone daily trips (PA pairs for home-based). Writes every LGU's files."""
    seg = np.array(segs, dtype=np.int64) if segs else np.zeros((0, 6), np.int64)
    stack = np.stack([np.stack([daily[p][m] for m in modes]) for p in purposes])  # P x M x Z x Z
    zone_lgu = np.array([net.places.index(z.lgu) for z in net.zones])
    node_index = {nid: i for i, nid in enumerate(net.node_ids)}
    summary: dict[str, Any] = {}
    for li, slug in enumerate(net.places):
        out_dir = REPO_ROOT / "public" / "data" / slug
        mz_p = out_dir / "mobility_zones.json"
        if not mz_p.exists():
            continue
        mz = json.loads(mz_p.read_text(encoding="utf-8"))
        names = [z["name"] for z in mz["zones"]]
        model_of = {net.zones[i].name: i for i in np.flatnonzero(zone_lgu == li)}
        local_zone = {model_of[nm]: k for k, nm in enumerate(names) if nm in model_of}
        rows = seg[seg[:, 2] == li]
        # entry key: origin zone if the path starts in this LGU (and the origin is one of its zones), else gateway node
        o, d, entry, exit_, flags = rows[:, 0], rows[:, 1], rows[:, 3], rows[:, 4], rows[:, 5]
        o_in = np.isin(o, list(local_zone)) & ((flags & 1) == 1)
        d_in = np.isin(d, list(local_zone)) & ((flags & 2) == 2)
        # gateway node candidates: road nodes (skip zone connector ends)
        gw_nodes = np.unique(np.concatenate([entry[~o_in], exit_[~d_in]])) if len(rows) else np.array([], np.int64)
        trips_pair = stack.sum((0, 1))[o, d] if len(rows) else np.array([])
        gw_trips = {int(g): 0.0 for g in gw_nodes}
        for g, t in zip(entry[~o_in], trips_pair[~o_in]):
            gw_trips[int(g)] += float(t)
        for g, t in zip(exit_[~d_in], trips_pair[~d_in]):
            gw_trips[int(g)] += float(t)
        # map gateways to the LGU's simulation nodes; merge small ones into the nearest kept gateway
        osm_of_bin, bnet = _bin_osm_nodes(slug)
        bin_of_osm = {f"osm{v}": k for k, v in enumerate(osm_of_bin) if v is not None}
        keep = [g for g, t in sorted(gw_trips.items(), key=lambda x: -x[1]) if t >= MIN_GATEWAY_TRIPS and net.node_ids[g] in bin_of_osm]
        if not keep:
            keep = [g for g in gw_trips if net.node_ids[g] in bin_of_osm][:1]
        kx = np.column_stack([net.lon[keep], net.lat[keep]]) if keep else np.zeros((0, 2))
        gmap: dict[int, int] = {}
        for g in gw_trips:
            if g in keep:
                gmap[g] = keep.index(g)
            elif len(keep):
                gmap[g] = int(np.argmin(((kx - [net.lon[g], net.lat[g]]) ** 2).sum(1)))
        nZ, nG = len(names), len(keep)
        n = nZ + nG
        M = np.zeros((len(purposes), len(modes), n, n), np.float64)
        if len(rows) and nG + nZ:
            ri = np.where(o_in, [local_zone.get(int(x), 0) for x in o], [nZ + gmap.get(int(g), 0) for g in entry])
            ci = np.where(d_in, [local_zone.get(int(x), 0) for x in d], [nZ + gmap.get(int(g), 0) for g in exit_])
            good = ~((~o_in) & (~d_in) & (ri == ci))  # a through path that enters and leaves at one gateway
            vals = stack[:, :, o[good], d[good]]  # P x M x k
            np.add.at(M, (slice(None), slice(None), ri[good], ci[good]), vals)
        # internal pairs that never touch a road edge (intrazonal) are not in segments: add them directly
        for mi, k in local_zone.items():
            M[:, :, k, k] = stack[:, :, mi, mi]
        hdr = struct.pack("<8I", MAGIC_DMAT, DMAT_VERSION, len(purposes), len(modes), nZ, nG, 0, 0)
        (out_dir / "demand_od.bin").write_bytes(hdr + M.astype("<f4").tobytes())
        gws = [{"node": int(bin_of_osm[net.node_ids[g]]), "lon": round(float(net.lon[g]), 6), "lat": round(float(net.lat[g]), 6),
                "daily_trips": round(float(sum(t for h, t in gw_trips.items() if gmap.get(h) == k)))} for k, g in enumerate(keep)]
        meta = {"version": DMAT_VERSION, "model": version, "purposes": list(purposes), "modes": list(modes),
                "zones": names, "gateways": gws,
                "hourly": {p: {k: [round(float(x), 6) for x in v] for k, v in f.items()} for p, f in factors.items()},
                "units": "daily person trips; home-based purposes are production->attraction pairs (out and back)"}
        (out_dir / "demand_od.json").write_text(json.dumps(meta, separators=(",", ":")) + "\n", encoding="utf-8")
        # background link volumes on this LGU's simulation edges
        ne = int(bnet["n_edges"])
        bg = np.zeros((len(link_pcu), ne), np.float32)
        pair_idx = {}
        keys = net.src.astype(np.int64) * net.n_nodes + net.dst.astype(np.int64)
        pair_idx = dict(zip(keys.tolist(), range(len(keys))))
        hit = 0
        for e in range(ne):
            u, v = osm_of_bin[int(bnet["src"][e])], osm_of_bin[int(bnet["dst"][e])]
            if u is None or v is None:
                continue
            pu, pv = node_index.get(f"osm{u}"), node_index.get(f"osm{v}")
            if pu is None or pv is None:
                continue
            pe = pair_idx.get(pu * net.n_nodes + pv)
            if pe is None:
                continue
            hit += 1
            for k, arr in enumerate(link_pcu.values()):
                bg[k, e] = arr[pe]
        (out_dir / "background_flows.bin").write_bytes(struct.pack("<4I", 0x46474B42, 1, len(link_pcu), ne) + bg.tobytes())
        total = float(M.sum())
        summary[slug] = {"zones": nZ, "gateways": nG, "daily_trips": round(total),
                         "internal_share": round(float(M[:, :, :nZ, :nZ].sum() / total), 3) if total else 0.0,
                         "background_edges_matched": round(hit / max(ne, 1), 4),
                         "bytes": (out_dir / "demand_od.bin").stat().st_size}
    return summary
