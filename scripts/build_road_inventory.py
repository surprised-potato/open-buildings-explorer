"""Road inventory for one place: every OSM road segment with its attributes, plus junctions, and the link
from each simulation edge (mobility_network.bin) to its inventory segment.

Source: the Geofabrik OSM snapshot (data/osm/<region>/roads.json, transport.json, minor_roads.json); no live
fetches. Two kinds of segment, in this order:
  simulation roads  roads.json (motorway to living_street): split at junctions with the same rule as
                    vendor/trafficsim/osm_import.build_graph, speed and capacity from its functions, so the
                    inventory and the simulation always agree. Column sim = 1.
                    Urban public service roads (scripts/service_roads.py) are simulated too and sit in this
                    block; any the network stage dropped (not connected) are flagged sim = 0.
  minor roads       the rest of minor_roads.json (tracks, driveways, parking aisles, private and rural
                    service roads, from extract_osm_minor_roads.py): inventory only (sim = 0, no capacity),
                    appended after the simulation roads.

Every attribute that is not an OSM tag carries a source code:
  osm      read from an OSM tag
  derived  computed from other tags (width from lanes, jurisdiction from ref, ...)
  default  assumed from the road class (no tag to go on)

Outputs (public/data/<place>/):
  road_inventory.pmtiles        layer road_inventory: one line per segment with all attributes
  road_inventory.json           columnar segment table, summaries (km by class / surface / jurisdiction,
                                per barangay), bridges, data gaps
  road_junctions.geojson        junctions (3+ legs) with control type and simulation node
  mobility_edge_inventory.json  per simulation edge: inventory segment and direction (-1 = unmatched)

Run: uv run python scripts/build_road_inventory.py --place bacolod
"""
from __future__ import annotations

import argparse
import json
import math
import struct
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, Place, add_place_argument, current_place  # noqa: E402

sys.path.insert(0, str(REPO_ROOT / "vendor" / "trafficsim"))
import osm_import  # noqa: E402
import lanes as lane_model  # noqa: E402
import service_roads  # noqa: E402

SIM_TAG = "obx:sim"  # marks a service way the simulation uses (set here, never in OSM)

REGION_OSM = REPO_ROOT / "data" / "osm" / "negros-occidental"
CLIP_MARGIN_DEG = 0.01
SIGNAL_SNAP_M = 25.0  # same radius export_trafficsim_network.apply_signal_delay uses
EDGE_MATCH_M = 15.0
MAJOR = ("motorway", "trunk", "primary", "secondary", "tertiary")
CLASS_ORDER = (
    "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street",
    "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link", "service", "track",
)
MINOR_CLASSES = ("track", "service")  # inventory only, not simulated
MINOR_SPEED_KMH = {"track": 20.0, "service": float(service_roads.SIM_SERVICE_SPEED_KMH)}
CLASS_RANK = {c: i for i, c in enumerate(CLASS_ORDER)}
PAVED = {"asphalt", "concrete", "paved", "concrete:lanes", "concrete:plates", "paving_stones", "sett", "chipseal",
         "metal", "wood"}
UNPAVED = {"unpaved", "ground", "dirt", "gravel", "grass", "sand", "compacted", "earth", "mud", "fine_gravel",
           "pebblestone", "rock"}
LANE_WIDTH_M = {"motorway": 3.5, "trunk": 3.35, "primary": 3.35, "secondary": 3.25, "tertiary": 3.0}
DEFAULT_LANE_WIDTH_M = 2.8
JURISDICTIONS = ("national", "provincial", "city", "barangay", "private")


# ---------------------------------------------------------------- tag parsing

def parse_width_m(value: str | None) -> float | None:
    if not value:
        return None
    s = str(value).strip().lower().replace(",", ".").split(";")[0]
    try:
        if s.endswith("ft") or "'" in s:
            return round(float(s.rstrip("ft'").strip()) * 0.3048, 2)
        return round(float(s.rstrip("m").strip()), 2) or None
    except ValueError:
        return None


def parse_int(value: str | None) -> int | None:
    try:
        n = int(str(value).split(";")[0].strip())
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def jurisdiction(tags: dict[str, str]) -> tuple[str, str]:
    """National / provincial / city / barangay, from the DPWH designation tag, else inferred from class + ref."""
    d = tags.get("designation", "")
    if d.startswith("national_"):
        return "national", "osm"
    if d == "provincial_road":
        return "provincial", "osm"
    if d in ("city_road", "municipal_road"):
        return "city", "osm"
    if d == "barangay_road":
        return "barangay", "osm"
    hw = tags.get("highway", "")
    base = hw.removesuffix("_link")
    if base in ("motorway", "trunk", "primary"):
        return "national", "derived" if tags.get("ref") else "default"
    if base == "secondary":
        return ("national", "derived") if tags.get("ref") else ("city", "default")
    if base == "tertiary":
        return "city", "default"
    if hw == "service":  # driveways, parking aisles, compound and plantation roads
        return ("barangay", "default") if tags.get("access", "") in ("", "yes", "permissive") and tags.get("service") in (None, "alley") else ("private", "default")
    return "barangay", "default"


def surface_of(tags: dict[str, str]) -> tuple[str, str, bool | None]:
    """(surface, source, paved). Untagged major roads are assumed paved; untagged minor roads are unknown."""
    s = tags.get("surface")
    if s:
        paved = True if s in PAVED else False if s in UNPAVED else None
        return s, "osm", paved
    tt = tags.get("tracktype")
    if tt:
        return ("gravel" if tt in ("grade2", "grade3") else "ground"), "derived", tt == "grade1"
    if tags.get("highway", "").removesuffix("_link") in MAJOR:
        return "paved", "default", True
    return "unknown", "default", None


@dataclass
class Attributes:
    hw: str
    name: str
    ref: str
    juris: str
    juris_src: str
    oneway: int
    lanes: int
    lanes_src: str
    lanes_dir: int
    speed_kmh: float
    speed_src: str
    surface: str
    surface_src: str
    paved: bool | None
    width_m: float
    width_src: str
    sidewalk: str
    lit: str
    sim: bool
    subtype: str
    access: str
    bridge: bool
    tunnel: bool
    layer: int
    bridge_name: str
    roundabout: bool
    cap_dir: float
    extra: dict[str, Any] = field(default_factory=dict)

    @property
    def confidence(self) -> int:
        """How many of lanes / speed / surface / width come from OSM tags (0-4)."""
        return sum(src == "osm" for src in (self.lanes_src, self.speed_src, self.surface_src, self.width_src))


def attributes(tags: dict[str, str]) -> Attributes:
    hw = tags.get("highway", "residential")
    minor = hw in MINOR_CLASSES and not tags.get(SIM_TAG)
    direction = osm_import._oneway_direction(tags)
    oneway = direction != 0
    lanes_tag = parse_int(tags.get("lanes"))
    if lanes_tag:
        lanes, lanes_src = lanes_tag, "osm"
    else:
        # Tracks and service roads are single-lane carriageways unless tagged.
        lanes, lanes_src = (1 if oneway or minor else 2), "default"
    lanes_dir = osm_import._lanes_per_direction(tags, oneway)  # the simulation's rule (1 when untagged)
    tag_speed = osm_import._parse_maxspeed(tags.get("maxspeed"))
    default_speed = MINOR_SPEED_KMH.get(hw) or float(osm_import.DEFAULT_SPEED.get(hw, 30))
    speed, speed_src = (tag_speed, "osm") if tag_speed else (default_speed, "default")
    surface, surface_src, paved = surface_of(tags)
    width = parse_width_m(tags.get("width") or tags.get("est_width"))
    if width:
        width_src = "osm"
    else:
        width = round(lanes * LANE_WIDTH_M.get(hw.removesuffix("_link"), DEFAULT_LANE_WIDTH_M), 1)
        width_src = "derived" if lanes_src == "osm" else "default"
    juris, juris_src = jurisdiction(tags)
    layer = parse_int(tags.get("layer")) or 0
    return Attributes(
        hw=hw, name=tags.get("name", ""), ref=tags.get("ref", ""), juris=juris, juris_src=juris_src,
        oneway=direction, lanes=lanes, lanes_src=lanes_src, lanes_dir=lanes_dir, speed_kmh=round(speed, 1),
        speed_src=speed_src, surface=surface, surface_src=surface_src, paved=paved, width_m=width,
        width_src=width_src, sidewalk=tags.get("sidewalk", ""), lit=tags.get("lit", ""),
        sim=not minor, subtype=tags.get("service") or tags.get("tracktype") or "", access=tags.get("access", ""),
        bridge=tags.get("bridge", "no") not in ("no", ""), tunnel=tags.get("tunnel", "no") not in ("no", ""),
        layer=layer, bridge_name=tags.get("bridge:name", ""),
        roundabout=tags.get("junction") in ("roundabout", "circular"),
        cap_dir=0.0 if minor else float(osm_import.LANE_CAPACITY.get(hw, osm_import.DEFAULT_LANE_CAPACITY) * lanes_dir),
    )


# ---------------------------------------------------------------- segmentation

@dataclass
class Segment:
    way: int
    a: int  # OSM node id at the start (way direction)
    b: int
    coords: list[tuple[float, float]]  # (lon, lat)
    length_m: float
    attrs: Attributes
    tags: dict[str, str] = field(default_factory=dict)


def _usable(ways: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return [w for w in ways if w.get("type") == "way" and w.get("geometry") and w.get("nodes")
            and len(w["nodes"]) == len(w["geometry"])]


def split_ways(ways: Iterable[dict[str, Any]], also_connect: Iterable[dict[str, Any]] = ()) -> list[Segment]:
    """Cut ways at shared nodes (junctions) and at their ends, exactly like osm_import.build_graph.

    `also_connect` are other ways whose nodes count as junctions too (minor roads are cut where they meet a
    simulation road) without being split themselves; simulation roads are always split among themselves only."""
    ways = _usable(ways)
    usage: dict[int, int] = defaultdict(int)
    for w in _usable(also_connect):
        for nid in set(w["nodes"]):
            usage[nid] += 1
    for w in ways:
        for nid in set(w["nodes"]):
            usage[nid] += 1
        seen: set[int] = set()
        for nid in w["nodes"]:
            if nid in seen:
                usage[nid] += 1
            seen.add(nid)
    out: list[Segment] = []
    for w in ways:
        nids = w["nodes"]
        geom = [(g["lat"], g["lon"]) for g in w["geometry"]]
        tags = w.get("tags", {})
        attrs = attributes(tags)
        cut = [i for i, nid in enumerate(nids) if i in (0, len(nids) - 1) or usage[nid] >= 2]
        for i, j in zip(cut, cut[1:]):
            if nids[i] == nids[j]:
                continue
            seg = geom[i:j + 1]
            length_m = max(osm_import.polyline_length_km(seg), 0.001) * 1000.0
            out.append(Segment(int(w["id"]), int(nids[i]), int(nids[j]), [(lo, la) for la, lo in seg],
                               round(length_m, 1), attrs, tags))
    return out


def clip_to_ring(segments: list[Segment], ring_lonlat: list[tuple[float, float]]) -> list[Segment]:
    """Keep segments with an endpoint inside the place outline (build_graph's polygon rule)."""
    poly = [(la, lo) for lo, la in ring_lonlat]
    keep = []
    for s in segments:
        a, b = s.coords[0], s.coords[-1]
        if osm_import.point_in_polygon(a[1], a[0], poly) or osm_import.point_in_polygon(b[1], b[0], poly):
            keep.append(s)
    return keep


# ---------------------------------------------------------------- junctions

def junctions(segments: list[Segment], signals: list[dict[str, Any]], lat0: float) -> list[dict[str, Any]]:
    legs: dict[int, list[int]] = defaultdict(list)
    pos: dict[int, tuple[float, float]] = {}
    for i, s in enumerate(segments):
        legs[s.a].append(i)
        legs[s.b].append(i)
        pos[s.a] = s.coords[0]
        pos[s.b] = s.coords[-1]
    sig_ids = {int(el["id"]) for el in signals}
    kx = 111_320.0 * math.cos(math.radians(lat0))
    sig_pts = [(el["lon"] * kx, el["lat"] * 110_574.0) for el in signals]
    grid: dict[tuple[int, int], list[tuple[float, float]]] = defaultdict(list)
    for x, y in sig_pts:
        grid[(int(x // SIGNAL_SNAP_M), int(y // SIGNAL_SNAP_M))].append((x, y))

    def near_signal(lon: float, lat: float) -> bool:
        x, y = lon * kx, lat * 110_574.0
        gx, gy = int(x // SIGNAL_SNAP_M), int(y // SIGNAL_SNAP_M)
        return any(math.hypot(px - x, py - y) <= SIGNAL_SNAP_M
                   for dx in (-1, 0, 1) for dy in (-1, 0, 1) for px, py in grid.get((gx + dx, gy + dy), ()))

    out = []
    for nid, segs in legs.items():
        if len(segs) < 3:
            continue
        lon, lat = pos[nid]
        classes = [segments[i].attrs.hw for i in segs]
        if nid in sig_ids:
            control, src = "signal", "osm"
        elif near_signal(lon, lat):
            control, src = "signal", "derived"
        elif any(segments[i].attrs.roundabout for i in segs):
            control, src = "roundabout", "osm"
        else:
            control, src = "none", "default"
        out.append({
            "osm_node": nid, "lon": lon, "lat": lat, "legs": len(segs), "control": control, "control_src": src,
            "top_class": min(classes, key=lambda c: CLASS_RANK.get(c, 99)),
            "segments": sorted(segs),
        })
    return out


# ---------------------------------------------------------------- simulation edge link

def read_network_bin(path: Path) -> dict[str, Any]:
    """Nodes and edges of mobility_network.bin (layout: export_trafficsim_network.write_mobility_network_bin)."""
    import numpy as np

    buf = path.read_bytes()
    magic, version, n_nodes, n_edges, n_pts, n_zones, _, _ = struct.unpack_from("<8I", buf, 0)
    off = 32
    lon = np.frombuffer(buf, "<f4", n_nodes, off); off += 4 * n_nodes
    lat = np.frombuffer(buf, "<f4", n_nodes, off); off += 4 * n_nodes
    off += 4 * n_nodes  # elevation
    pad = 2 if n_edges % 2 else 0
    src = np.frombuffer(buf, "<u2", n_edges, off); off += 2 * n_edges + pad
    dst = np.frombuffer(buf, "<u2", n_edges, off)
    return {"n_nodes": n_nodes, "n_edges": n_edges, "lon": lon, "lat": lat, "src": src, "dst": dst}


def state_osm_nodes(state_dir: Path) -> tuple[list[int | None], Any, Any]:
    import numpy as np

    meta = json.loads((state_dir / "state.json").read_text(encoding="utf-8"))
    npz = np.load(state_dir / "state.npz", allow_pickle=True)
    ids: list[int | None] = []
    for nid in meta["node_ids"]:
        s = str(nid)
        ids.append(int(s[3:]) if s.startswith("osm") and s[3:].isdigit() else None)
    return ids, npz["lon"].astype(float), npz["lat"].astype(float)


def link_edges(net: dict[str, Any], node_osm: list[int | None], segments: list[Segment], lat0: float) -> dict[str, Any]:
    """Each simulation edge -> (segment index, +1 along the way / -1 against it).

    Exact match on the OSM node pair first; otherwise the segment nearest the edge midpoint within 15 m."""
    from shapely.geometry import LineString, Point
    from shapely.strtree import STRtree

    by_pair: dict[tuple[int, int], list[int]] = defaultdict(list)
    for i, s in enumerate(segments):
        by_pair[(s.a, s.b)].append(i)
    kx = 111_320.0 * math.cos(math.radians(lat0))
    ky = 110_574.0
    lines = [LineString([(lo * kx, la * ky) for lo, la in s.coords]) for s in segments]
    tree = STRtree(lines)

    n = net["n_edges"]
    seg_of = [-1] * n
    dir_of = [0] * n
    exact = near = 0
    for e in range(n):
        u, v = int(net["src"][e]), int(net["dst"][e])
        ou, ov = node_osm[u], node_osm[v]
        if ou is not None and ov is not None:
            fwd = by_pair.get((ou, ov))
            if fwd:
                seg_of[e], dir_of[e] = fwd[0], 1
                exact += 1
                continue
            rev = by_pair.get((ov, ou))
            if rev:
                seg_of[e], dir_of[e] = rev[0], -1
                exact += 1
                continue
        mx = (float(net["lon"][u]) + float(net["lon"][v])) / 2 * kx
        my = (float(net["lat"][u]) + float(net["lat"][v])) / 2 * ky
        hit = tree.query_nearest(Point(mx, my), max_distance=EDGE_MATCH_M)
        if len(hit):
            i = int(hit[0])
            s = segments[i]
            ax, ay = s.coords[0][0] * kx, s.coords[0][1] * ky
            ux, uy = float(net["lon"][u]) * kx, float(net["lat"][u]) * ky
            vx, vy = float(net["lon"][v]) * kx, float(net["lat"][v]) * ky
            seg_of[e] = i
            dir_of[e] = 1 if math.hypot(ux - ax, uy - ay) <= math.hypot(vx - ax, vy - ay) else -1
            near += 1
    return {"edge_segment": seg_of, "edge_dir": dir_of,
            "match": {"edges": n, "exact": exact, "nearest": near, "unmatched": n - exact - near,
                      "rate": round((exact + near) / max(n, 1), 4)}}


def sim_node_by_osm(net: dict[str, Any], node_osm_state: list[int | None], state_lon: Any, state_lat: Any) -> list[int | None]:
    """OSM node id of each simulation (bin) node, by matching its float32 position to the state's nodes."""
    import numpy as np
    from scipy.spatial import cKDTree

    tree = cKDTree(np.column_stack([state_lon, state_lat]))
    d, idx = tree.query(np.column_stack([net["lon"].astype(float), net["lat"].astype(float)]))
    out: list[int | None] = []
    for dist, i in zip(d, idx):
        out.append(node_osm_state[int(i)] if dist < 2e-5 else None)  # f32 rounding is ~1e-5 deg at most
    return out


# ---------------------------------------------------------------- barangays and summaries

def assign_barangays(segments: list[Segment], boundaries: dict[str, Any]) -> list[str]:
    from shapely.geometry import Point, shape
    from shapely.strtree import STRtree

    brgys = [f for f in boundaries["features"] if f["properties"].get("level") == "barangay"]
    geoms = [shape(f["geometry"]).buffer(0) for f in brgys]
    names = [f["properties"]["name"] for f in brgys]
    tree = STRtree(geoms)
    out = []
    for s in segments:
        mid = s.coords[len(s.coords) // 2]
        p = Point(mid)
        inside = [int(i) for i in tree.query(p, predicate="within")]
        if inside:
            out.append(names[inside[0]])
            continue
        hit = tree.query_nearest(p, max_distance=0.01)  # ~1 km; outlines do not tile the whole city
        out.append(names[int(hit[0])] if len(hit) else "")
    return out


def summarize(segments: list[Segment], brgy: list[str], juncs: list[dict[str, Any]]) -> dict[str, Any]:
    def km(rows: Iterable[tuple[str, float]]) -> dict[str, float]:
        acc: Counter[str] = Counter()
        for k, m in rows:
            acc[k] += m
        return {k: round(v / 1000.0, 2) for k, v in acc.most_common()}

    total_m = sum(s.length_m for s in segments)
    by_brgy: dict[str, dict[str, Any]] = {}
    groups: dict[str, list[int]] = defaultdict(list)
    for i, b in enumerate(brgy):
        groups[b or "(outside barangay outlines)"].append(i)
    for b, idx in sorted(groups.items()):
        segs = [segments[i] for i in idx]
        by_brgy[b] = {
            "km": round(sum(s.length_m for s in segs) / 1000.0, 2),
            "km_sim": round(sum(s.length_m for s in segs if s.attrs.sim) / 1000.0, 2),
            "km_by_class": km((s.attrs.hw, s.length_m) for s in segs),
            "km_paved": round(sum(s.length_m for s in segs if s.attrs.paved) / 1000.0, 2),
            "km_unpaved": round(sum(s.length_m for s in segs if s.attrs.paved is False) / 1000.0, 2),
            "bridges": sum(1 for s in segs if s.attrs.bridge),
        }
    gaps = {f: round(sum(s.length_m for s in segments if getattr(s.attrs, f + "_src") != "osm") / max(total_m, 1), 3)
            for f in ("lanes", "speed", "surface", "width", "juris")}
    sim_m = sum(s.length_m for s in segments if s.attrs.sim)
    return {
        "segments": len(segments),
        "segments_sim": sum(1 for s in segments if s.attrs.sim),
        "km": round(total_m / 1000.0, 2),
        "km_sim": round(sim_m / 1000.0, 2),
        "km_by_network": km((("simulation" if s.attrs.sim else s.attrs.hw), s.length_m) for s in segments),
        "km_by_class": km((s.attrs.hw, s.length_m) for s in segments),
        "km_by_surface": km((s.attrs.surface, s.length_m) for s in segments),
        "km_by_paved": km((("paved" if s.attrs.paved else "unpaved" if s.attrs.paved is False else "unknown"), s.length_m)
                          for s in segments),
        "km_by_jurisdiction": km((s.attrs.juris, s.length_m) for s in segments),
        "km_by_lanes": km((str(s.attrs.lanes), s.length_m) for s in segments),
        "km_oneway": round(sum(s.length_m for s in segments if s.attrs.oneway) / 1000.0, 2),
        "share_not_from_osm": gaps,
        "junctions": len(juncs),
        "junctions_by_control": dict(Counter(j["control"] for j in juncs).most_common()),
        "by_barangay": by_brgy,
    }


def bridges(segments: list[Segment], brgy: list[str]) -> list[dict[str, Any]]:
    """Bridge segments merged per way (one OSM bridge way is usually one structure)."""
    per_way: dict[int, list[int]] = defaultdict(list)
    for i, s in enumerate(segments):
        if s.attrs.bridge:
            per_way[s.way].append(i)
    out = []
    for way, idx in per_way.items():
        a = segments[idx[0]].attrs
        mid = segments[idx[len(idx) // 2]].coords[len(segments[idx[len(idx) // 2]].coords) // 2]
        out.append({"way": way, "name": a.bridge_name or (f"{a.name} bridge" if a.name else ""),
                    "name_src": "osm" if a.bridge_name else "derived", "road": a.name,
                    "class": a.hw, "length_m": round(sum(segments[i].length_m for i in idx), 1), "lanes": a.lanes,
                    "width_m": a.width_m, "barangay": brgy[idx[0]], "lon": round(mid[0], 6), "lat": round(mid[1], 6),
                    "segments": idx})
    return sorted(out, key=lambda b: -b["length_m"])


# ---------------------------------------------------------------- outputs

LANE_COLUMNS = ("lanes_fwd", "lanes_bwd", "center_turn", "turn_fwd", "turn_bwd", "lane_width_m", "friction",
                "sat_flow_ln", "cap_fwd", "cap_bwd", "area")
COLUMNS = ("way", "hw", "name", "ref", "juris", "juris_src", "oneway", "lanes", "lanes_src", "lanes_dir", "speed_kmh",
           "speed_src", "surface", "surface_src", "paved", "width_m", "width_src", "sidewalk", "lit", "bridge", "tunnel",
           "layer", "bridge_name", "cap_dir", "length_m", "brgy", "conf", "sim", "subtype", "access", *LANE_COLUMNS,
           "lon", "lat", "x0", "y0", "x1", "y1")
STRING_COLUMNS = {"hw", "name", "ref", "juris", "juris_src", "lanes_src", "speed_src", "surface", "surface_src",
                  "width_src", "sidewalk", "lit", "bridge_name", "brgy", "subtype", "access", "turn_fwd", "turn_bwd",
                  "friction", "area"}


def segment_row(i: int, s: Segment, brgy: str) -> dict[str, Any]:
    a = s.attrs
    return {"seg": i, "way": s.way, "hw": a.hw, "name": a.name, "ref": a.ref, "juris": a.juris, "juris_src": a.juris_src,
            "oneway": a.oneway, "lanes": a.lanes, "lanes_src": a.lanes_src, "lanes_dir": a.lanes_dir,
            "speed_kmh": a.speed_kmh, "speed_src": a.speed_src, "surface": a.surface, "surface_src": a.surface_src,
            "paved": -1 if a.paved is None else int(a.paved), "width_m": a.width_m, "width_src": a.width_src,
            "sidewalk": a.sidewalk, "lit": a.lit, "bridge": int(a.bridge), "tunnel": int(a.tunnel), "layer": a.layer,
            "bridge_name": a.bridge_name, "cap_dir": a.cap_dir, "length_m": s.length_m, "brgy": brgy,
            "conf": a.confidence, "sim": int(a.sim), "subtype": a.subtype, "access": a.access,
            **{c: a.extra.get(c, "" if c in STRING_COLUMNS else 0) for c in LANE_COLUMNS}, **segment_position(s)}


def lanes_qa(segments: list[Segment]) -> dict[str, Any]:
    """Where the lane counts come from (km), side friction, turn lanes and capacity by class, simulated roads only."""
    sim = [s for s in segments if s.attrs.sim]
    km = lambda rows: {k: round(v / 1000.0, 2) for k, v in Counter(rows).most_common()}  # noqa: E731

    def by(key):
        acc: Counter[str] = Counter()
        for s in sim:
            acc[key(s)] += s.length_m
        return {k: round(v / 1000.0, 2) for k, v in acc.most_common()}

    cap: dict[str, list[float]] = defaultdict(list)
    for s in sim:
        cap[s.attrs.hw.removesuffix("_link")].append(s.attrs.cap_dir)
    del km
    return {
        "km_by_lanes_src": by(lambda s: s.attrs.lanes_src),
        "km_by_friction": by(lambda s: s.attrs.extra.get("friction", "M")),
        "km_by_area": by(lambda s: s.attrs.extra.get("area", "rural")),
        "km_with_turn_lanes": round(sum(s.length_m for s in sim if s.attrs.extra.get("turn_fwd") or s.attrs.extra.get("turn_bwd")) / 1000.0, 2),
        "km_with_center_turn": round(sum(s.length_m for s in sim if s.attrs.extra.get("center_turn")) / 1000.0, 2),
        "median_capacity_by_class": {k: round(sorted(v)[len(v) // 2]) for k, v in sorted(cap.items()) if v},
        "method": "scripts/lanes.py: OSM lane tags, else width, else class x area-type defaults; capacity MKJI 1997 / PKJI 2014",
    }


def apply_lane_model(segments: list[Segment], place: Place) -> dict[str, Any]:
    """Lanes, widths, side friction and PKJI capacity from scripts/lanes.py (the simulation's rule) on every
    segment; replaces the class-default lanes / width / capacity computed by attributes()."""
    from shapely.geometry import Point

    urban_tree = service_roads.urban_areas(place.out_dir)
    fr = lane_model.FrictionIndex(place.out_dir)
    ovr = lane_model.load_overrides(place.slug)
    pop = float(place.population_2020 or 0)
    counts: Counter[str] = Counter()
    for s in segments:
        mid = segment_position(s)
        urban = bool(urban_tree and urban_tree[1] and len(urban_tree[0].query(Point(mid["lon"], mid["lat"]), predicate="within")))
        f, _ = fr.classify(mid["lon"], mid["lat"])
        ln = lane_model.parse(s.tags, urban, ovr.get(s.way))
        a = s.attrs
        a.lanes, a.lanes_src = ln.lanes_total, ln.lanes_src
        a.lanes_dir = max(ln.lanes_fwd, ln.lanes_bwd)
        a.width_m, a.width_src = ln.carriageway_m, ln.width_src
        cf = lane_model.capacity(ln, True, urban, f, pop) if a.sim else 0.0
        cb = lane_model.capacity(ln, False, urban, f, pop) if a.sim else 0.0
        a.cap_dir = round(max(cf, cb), 1)
        a.extra.update(lanes_fwd=ln.lanes_fwd, lanes_bwd=ln.lanes_bwd, center_turn=ln.center_turn, turn_fwd=ln.turn_fwd,
                       turn_bwd=ln.turn_bwd, lane_width_m=ln.lane_width_m, friction=f,
                       sat_flow_ln=round(lane_model.sat_flow_per_lane(ln, f)), cap_fwd=round(cf, 1), cap_bwd=round(cb, 1),
                       area="urban" if urban else "rural")
        counts[f"lanes_{ln.lanes_src}"] += 1
        counts[f"friction_{f}"] += 1
    return dict(counts)


def segment_position(s: Segment) -> dict[str, float]:
    """Point halfway along the segment and its bounding box (lon / lat, 6 decimals), for zooming to it."""
    pts = s.coords
    half = sum(math.dist(a, b) for a, b in zip(pts, pts[1:])) / 2
    mid = pts[0]
    acc = 0.0
    for a, b in zip(pts, pts[1:]):
        d = math.dist(a, b)
        if acc + d >= half and d > 0:
            f = (half - acc) / d
            mid = (a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]))
            break
        acc += d
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    r = lambda v: round(v, 6)  # noqa: E731
    return {"lon": r(mid[0]), "lat": r(mid[1]), "x0": r(min(xs)), "y0": r(min(ys)), "x1": r(max(xs)), "y1": r(max(ys))}


def columnar(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Column arrays; string columns are dictionary-encoded ({values, index}) to keep the file small."""
    cols: dict[str, Any] = {}
    for c in COLUMNS:
        vals = [r[c] for r in rows]
        if c in STRING_COLUMNS:
            table = sorted(set(vals))
            pos = {v: k for k, v in enumerate(table)}
            cols[c] = {"values": table, "index": [pos[v] for v in vals]}
        else:
            cols[c] = vals
    return cols


def write_pmtiles(rows: list[dict[str, Any]], segments: list[Segment], out: Path) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "road_inventory.geojsonl"
        with src.open("w", encoding="utf-8") as fh:
            for r, s in zip(rows, segments):
                props = {k: v for k, v in r.items() if k not in ("lon", "lat", "x0", "y0", "x1", "y1")}
                fh.write(json.dumps({"type": "Feature", "properties": props,
                                     "geometry": {"type": "LineString", "coordinates": [[round(x, 7), round(y, 7)] for x, y in s.coords]}},
                                    ensure_ascii=False, separators=(",", ":")) + "\n")
        if out.exists():
            out.unlink()
        subprocess.run(["ogr2ogr", "-f", "PMTiles", "-nln", "road_inventory", "-dsco", "MINZOOM=11", "-dsco", "MAXZOOM=16",
                        "-t_srs", "EPSG:4326", str(out), str(src)], check=True, capture_output=True)


def city_ring(boundaries: dict[str, Any]) -> list[tuple[float, float]]:
    from shapely.geometry import shape

    city = next(f for f in boundaries["features"] if f["properties"].get("level") == "city")
    g = shape(city["geometry"]).buffer(0)
    if g.geom_type == "MultiPolygon":
        g = max(g.geoms, key=lambda p: p.area)
    return list(g.exterior.coords)[:-1]


def build(place: Place, osm_dir: Path, state_dir: Path | None) -> dict[str, Any]:
    boundaries = json.loads((place.out_dir / "boundaries.geojson").read_text(encoding="utf-8"))
    ring = city_ring(boundaries)
    w = min(p[0] for p in ring) - CLIP_MARGIN_DEG
    e = max(p[0] for p in ring) + CLIP_MARGIN_DEG
    s_ = min(p[1] for p in ring) - CLIP_MARGIN_DEG
    n = max(p[1] for p in ring) + CLIP_MARGIN_DEG

    def in_box(el: dict[str, Any]) -> bool:
        return any(s_ <= p["lat"] <= n and w <= p["lon"] <= e for p in el.get("geometry") or [el])

    roads = [el for el in json.loads((osm_dir / "roads.json").read_text(encoding="utf-8"))["elements"] if in_box(el)]
    minor_path = osm_dir / "minor_roads.json"
    minor = ([el for el in json.loads(minor_path.read_text(encoding="utf-8"))["elements"] if in_box(el)]
             if minor_path.exists() else [])
    transport = json.loads((osm_dir / "transport.json").read_text(encoding="utf-8"))
    signals = [el for el in transport.get("signals", []) if in_box(el)]
    osm_meta = json.loads((osm_dir / "meta.json").read_text(encoding="utf-8"))

    sim_service = [{**w, "tags": {**service_roads.strip_injected(w["tags"]), SIM_TAG: "yes"}}
                   for w in service_roads.select(minor, service_roads.urban_areas(place.out_dir))]
    sim_ids = {w["id"] for w in sim_service}
    sim_ways = roads + sim_service
    sim_segments = clip_to_ring(split_ways(sim_ways), ring)
    # Inventory-only roads after the simulated ones.
    rest = [w for w in minor if w["id"] not in sim_ids]
    segments = sim_segments + clip_to_ring(split_ways(rest, also_connect=sim_ways), ring)
    lat0 = (s_ + n) / 2
    brgy = assign_barangays(segments, boundaries)
    juncs = junctions(sim_segments, signals, lat0)  # junctions of the simulated network only
    lane_counts = apply_lane_model(segments, place)
    out = place.out_dir
    link: dict[str, Any] | None = None
    net_path = out / "mobility_network.bin"
    if state_dir and net_path.exists():
        net = read_network_bin(net_path)
        st_osm, st_lon, st_lat = state_osm_nodes(state_dir)
        node_osm = sim_node_by_osm(net, st_osm, st_lon, st_lat)
        link = link_edges(net, node_osm, sim_segments, lat0)
        sim_node_of = {o: i for i, o in enumerate(node_osm) if o is not None}
        for j in juncs:
            j["sim_node"] = sim_node_of.get(j["osm_node"])
        (out / "mobility_edge_inventory.json").write_text(
            json.dumps({"version": 1, "segments": len(segments), **link}, separators=(",", ":")) + "\n", encoding="utf-8")
        # A service road the network stage did not keep (not connected both ways) is inventory-only.
        linked = {sg for sg in link["edge_segment"] if sg >= 0}
        for i, sg in enumerate(sim_segments):
            if sg.attrs.hw == "service" and i not in linked:
                sg.attrs.sim = False
                sg.attrs.cap_dir = 0.0
                sg.attrs.extra.update(cap_fwd=0.0, cap_bwd=0.0)
    rows = [segment_row(i, sg, b) for i, (sg, b) in enumerate(zip(segments, brgy))]
    write_pmtiles(rows, segments, out / "road_inventory.pmtiles")

    (out / "road_junctions.geojson").write_text(json.dumps({
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(j["lon"], 7), round(j["lat"], 7)]},
                      "properties": {k: v for k, v in j.items() if k not in ("lon", "lat", "segments")}} for j in juncs],
    }, separators=(",", ":")) + "\n", encoding="utf-8")

    summary = summarize(segments, brgy, juncs)
    summary["lanes_qa"] = lanes_qa(segments)
    payload = {
        "version": 1,
        "place": place.slug,
        "source": f"OpenStreetMap snapshot {str(osm_meta.get('osm_timestamp', ''))[:10]} (Geofabrik extract)",
        "notes": [
            "Simulation roads are OSM motorway to living_street and links, plus public service roads and alleys in "
            "urban barangays (20 km/h unless tagged). Tracks, driveways, parking aisles, private and rural service "
            "roads are listed too (sim = 0) but are not simulated; footways and paths are not included.",
            "Values with source 'default' are assumed from the road class; 'derived' are computed from other tags.",
            "Untagged lanes default to 1 per direction, the same rule the simulation uses for capacity.",
            "Bridges are OSM bridge=* ways, so flyovers and viaducts are included.",
            "Jurisdiction comes from the DPWH designation tag where mapped, otherwise from class and route number.",
        ],
        "summary": summary,
        "bridges": bridges(segments, brgy),
        "edge_link": link["match"] if link else None,
        "columns": columnar(rows),
    }
    (out / "road_inventory.json").write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
    return payload


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_place_argument(ap)
    ap.add_argument("--osm-dir", type=Path, default=REGION_OSM)
    ap.add_argument("--state-dir", type=Path, default=None)
    args = ap.parse_args()
    place = current_place()
    state_dir = args.state_dir or ((REPO_ROOT / "build" / place.slug / "trafficsim_state") if ((REPO_ROOT / "build" / place.slug / "trafficsim_state") / "state.json").exists() else place.trafficsim_state or (REPO_ROOT / "build" / place.slug / "trafficsim_state"))
    payload = build(place, args.osm_dir, state_dir if (state_dir / "state.json").exists() else None)
    s = payload["summary"]
    print(f"{place.slug}: {s['segments']} segments, {s['km']} km, {len(payload['bridges'])} bridges, "
          f"{s['junctions']} junctions {s['junctions_by_control']}")
    print("km by class:", s["km_by_class"])
    print("km by jurisdiction:", s["km_by_jurisdiction"])
    print("share not from OSM:", s["share_not_from_osm"])
    print("edge link:", payload["edge_link"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
