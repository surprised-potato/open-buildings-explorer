"""Province road network for the travel model, stitched from every LGU's simulation state.

Each LGU's network stage writes build/<slug>/trafficsim_state (state.json + state.npz, with PKJI lane capacity
and per-mode free-flow times) and edge_lanes.npz. Road nodes are OSM nodes (osm<id>), so neighbouring LGUs
share the nodes where a road crosses their boundary; the union of all states is one connected province graph
with the same capacities the browser simulation uses. Zone nodes and their connectors are kept per LGU, with
ids prefixed by the LGU slug.

Arrays (all per edge): src, dst, length_km, capacity (pcu/h), t0 per mode (minutes), cost per mode (pesos),
lanes, is_connector; per node: lon, lat, is_zone, lgu (index into places, -1 for shared road nodes).
"""
from __future__ import annotations

import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

SCRIPTS = Path(__file__).resolve().parents[1]
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
from place import REPO_ROOT, Place, all_places  # noqa: E402

MODES = ("walk", "motorcycle", "tricycle", "car", "puv")
CLOSED_MIN = 1e5  # trafficsim's CLOSED_T is 1e7 min; anything this slow is unusable


@dataclass
class Zone:
    idx: int
    lgu: str
    name: str
    node: int
    pop: float
    jobs: float
    students: float
    commerce: float
    lon: float
    lat: float
    raw: dict[str, Any] = field(repr=False, default_factory=dict)

    @property
    def is_campus(self) -> bool:
        return self.raw.get("kind") == "campus"


@dataclass
class ProvinceNetwork:
    places: list[str]
    node_ids: list[str]
    lon: np.ndarray
    lat: np.ndarray
    is_zone: np.ndarray
    node_lgu: np.ndarray
    src: np.ndarray
    dst: np.ndarray
    length_km: np.ndarray
    capacity: np.ndarray
    t0: dict[str, np.ndarray]
    cost: dict[str, np.ndarray]
    lanes: np.ndarray
    is_connector: np.ndarray
    edge_lgu: np.ndarray
    zones: list[Zone]
    mode_cfg: list[dict[str, Any]]
    b_cost: float
    b_dur: float

    @property
    def n_nodes(self) -> int:
        return len(self.node_ids)

    @property
    def n_edges(self) -> int:
        return len(self.src)

    def lgu_zones(self, slug: str) -> list[Zone]:
        return [z for z in self.zones if z.lgu == slug]


def state_dir(place: Place) -> Path:
    built = REPO_ROOT / "build" / place.slug / "trafficsim_state"
    return built if (built / "state.json").exists() else (place.trafficsim_state or built)


def build(places: list[Place] | None = None) -> ProvinceNetwork:
    places = places or [p for p in all_places() if p.status in ("live", "pilot")]
    slugs = [p.slug for p in places]
    index: dict[str, int] = {}
    lon: list[float] = []
    lat: list[float] = []
    is_zone: list[bool] = []
    node_lgu: list[int] = []
    cols: dict[str, list[Any]] = {k: [] for k in ("src", "dst", "length", "capacity", "lanes", "conn", "lgu")}
    t0: dict[str, list[np.ndarray]] = {m: [] for m in MODES}
    cost: dict[str, list[np.ndarray]] = {m: [] for m in MODES}
    seen_pairs: set[tuple[int, int]] = set()
    zones: list[Zone] = []
    ref_cfg: list[dict[str, Any]] | None = None
    b_cost = b_dur = None

    for li, place in enumerate(places):
        sd = state_dir(place)
        meta = json.loads((sd / "state.json").read_text(encoding="utf-8"))
        z = np.load(sd / "state.npz")
        lanes_p = sd / "edge_lanes.npz"
        ln = np.load(lanes_p)["lanes"] if lanes_p.exists() else np.ones(len(z["src"]), np.uint8)
        if len(ln) != len(z["src"]):
            ln = np.ones(len(z["src"]), np.uint8)
        if place.slug == "bacolod" or ref_cfg is None:
            ref_cfg, b_cost, b_dur = meta["mode_cfg"], meta.get("b_cost", -0.04), meta.get("b_dur", -0.05)
        local = np.empty(len(meta["node_ids"]), dtype=np.int64)
        zflag = z["is_zone"].astype(bool)
        for i, nid in enumerate(meta["node_ids"]):
            key = f"{place.slug}:{nid}" if zflag[i] else str(nid)
            j = index.get(key)
            if j is None:
                j = len(lon)
                index[key] = j
                lon.append(float(z["lon"][i]))
                lat.append(float(z["lat"][i]))
                is_zone.append(bool(zflag[i]))
                node_lgu.append(li)
            elif node_lgu[j] != li:
                node_lgu[j] = -1  # a road node shared by two LGUs (a boundary crossing)
            local[i] = j
        src = local[z["src"].astype(np.int64)]
        dst = local[z["dst"].astype(np.int64)]
        conn = zflag[z["src"].astype(np.int64)] | zflag[z["dst"].astype(np.int64)]
        keep = []
        for e in range(len(src)):
            pair = (int(src[e]), int(dst[e]))
            if pair in seen_pairs:
                continue
            seen_pairs.add(pair)
            keep.append(e)
        keep_a = np.asarray(keep, dtype=np.int64)
        cols["src"].append(src[keep_a])
        cols["dst"].append(dst[keep_a])
        cols["length"].append(z["length"][keep_a].astype(float))
        cols["capacity"].append(z["capacity"][keep_a].astype(float))
        cols["lanes"].append(ln[keep_a].astype(np.uint8))
        cols["conn"].append(conn[keep_a])
        cols["lgu"].append(np.full(len(keep_a), li, np.int16))
        for m in MODES:
            t0[m].append(z[f"t0:{m}"][keep_a].astype(float))
            cost[m].append(z[f"cost:{m}"][keep_a].astype(float) if f"cost:{m}" in z.files else np.zeros(len(keep_a)))
        for zr in meta["zones"]:
            ni = index[f"{place.slug}:{zr['node_id']}"]
            zones.append(Zone(idx=len(zones), lgu=place.slug, name=zr["name"], node=ni, pop=float(zr.get("pop") or 0),
                              jobs=float(zr.get("jobs") or 0), students=float(zr.get("students") or 0),
                              commerce=float(zr.get("commerce") or 0), lon=lon[ni], lat=lat[ni],
                              raw={k: zr.get(k) for k in ("poi", "floor", "id", "kind", "parent", "campus_id", "category")}))

    return ProvinceNetwork(
        places=slugs, node_ids=list(index), lon=np.array(lon), lat=np.array(lat), is_zone=np.array(is_zone),
        node_lgu=np.array(node_lgu, np.int16),
        src=np.concatenate(cols["src"]), dst=np.concatenate(cols["dst"]), length_km=np.concatenate(cols["length"]),
        capacity=np.concatenate(cols["capacity"]), t0={m: np.concatenate(v) for m, v in t0.items()},
        cost={m: np.concatenate(v) for m, v in cost.items()}, lanes=np.concatenate(cols["lanes"]),
        is_connector=np.concatenate(cols["conn"]), edge_lgu=np.concatenate(cols["lgu"]), zones=zones,
        mode_cfg=ref_cfg or [], b_cost=float(b_cost if b_cost is not None else -0.04),
        b_dur=float(b_dur if b_dur is not None else -0.05))
