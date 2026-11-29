"""Lanes, lane widths, side friction and capacity for one OSM way, shared by the road inventory, the network
build, Bacolod's state splice and the simulation export, so all of them agree.

Lanes (per direction):
  lanes:forward / lanes:backward                                  src osm
  lanes=N on a one-way road                                       src osm
  lanes=N two-way: N // 2 each way; an odd lane is a centre turn
      lane (center_turn = 1), not a lost lane                     src osm
  width only: round(width / 3.0 m) lanes, split as above          src derived
  nothing: config/roads/lane_defaults.json by class and area type src default
  overrides/<place>/lanes.json (way id -> fields) beats all       src override

Capacity follows the Indonesian Highway Capacity Manual (MKJI 1997 / PKJI 2014), the established manual for
Southeast Asian mixed traffic with motorcycles and roadside activity:
  urban roads      C = C0 x FCw x FCsf x FCcs        (pcu/h)
      C0: 1650 pcu/h per lane (divided or one-way), 1500 per lane (4/2 undivided), 2900 total (2/2 undivided)
  interurban roads C = C0 x FCw x FCsf
      C0: 1900 per lane (divided), 1700 per lane (4/2 undivided), 3100 total (2/2 undivided), flat terrain
  FCw  width factor (per lane width for multi-lane roads, carriageway width for 2/2 undivided)
  FCsf side friction (VL..VH: pedestrians, stopping jeepneys and tricycles, vehicles entering, slow vehicles)
  FCcs city-size factor (LGU population)
Signal saturation flow (PKJI): S0 = 600 x effective approach width (pcu/h of green), here per lane.
The factor tables are transcribed from MKJI 1997 (urban roads Tables C-1:1..C-5:1, interurban B-1:1..B-3:1);
they are flagged in the inventory so they can be checked against the manual.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULTS_PATH = REPO_ROOT / "config" / "roads" / "lane_defaults.json"
FRICTION = ("VL", "L", "M", "H", "VH")
URBAN_TYPES = ("core", "residential", "industrial")

_defaults: dict[str, Any] | None = None


def defaults() -> dict[str, Any]:
    global _defaults
    if _defaults is None:
        _defaults = json.loads(DEFAULTS_PATH.read_text(encoding="utf-8"))
    return _defaults


def _int(v: Any) -> int | None:
    try:
        n = int(str(v).split(";")[0].strip())
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def _width_m(v: Any) -> float | None:
    if not v:
        return None
    s = str(v).strip().lower().replace(",", ".").split(";")[0]
    try:
        if s.endswith("ft") or "'" in s:
            return round(float(s.rstrip("ft'").strip()) * 0.3048, 2)
        w = float(s.rstrip("m").strip())
    except ValueError:
        return None
    return w if 1.5 <= w <= 60 else None


def oneway_direction(tags: dict[str, str]) -> int:
    """+1 one-way along the way, -1 against it, 0 two-way (same rule as osm_import._oneway_direction)."""
    ow = str(tags.get("oneway", "")).lower()
    if ow in ("yes", "true", "1"):
        return 1
    if ow == "-1" or ow == "reverse":
        return -1
    if ow in ("no", "false", "0"):
        return 0
    if tags.get("junction") in ("roundabout", "circular"):
        return 1
    if tags.get("highway") in ("motorway", "motorway_link"):
        return 1
    return 0


@dataclass
class Lanes:
    lanes_fwd: int        # along the way's drawing direction (0 on a one-way road against it)
    lanes_bwd: int
    center_turn: int      # 1 when a two-way road has an odd lane in the middle
    lanes_src: str        # osm / derived / default / override
    lane_width_m: float
    width_src: str
    carriageway_m: float
    divided: bool
    turn_fwd: str         # turn:lanes value per direction ("left|through|through;right"), "" if untagged
    turn_bwd: str

    @property
    def lanes_total(self) -> int:
        return self.lanes_fwd + self.lanes_bwd + self.center_turn

    def per_direction(self, along: bool) -> int:
        return self.lanes_fwd if along else self.lanes_bwd

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def parse(tags: dict[str, str], urban: bool, override: dict[str, Any] | None = None) -> Lanes:
    hw = tags.get("highway", "residential")
    d = defaults()
    direction = oneway_direction(tags)
    fwd = _int(tags.get("lanes:forward"))
    bwd = _int(tags.get("lanes:backward"))
    total = _int(tags.get("lanes"))
    width = _width_m(tags.get("width") or tags.get("est_width"))
    center = 0
    if direction != 0:
        n = total or fwd or bwd
        if n:
            src = "osm"
        elif width:
            n, src = max(1, round(width / d["width_tag_lane_m"])), "derived"
        else:
            n, src = d["lanes_per_direction"]["urban" if urban else "rural"].get(hw, 1), "default"
        fwd, bwd = (n, 0) if direction > 0 else (0, n)
    elif fwd or bwd:
        fwd, bwd, src = fwd or 1, bwd or 1, "osm"
        if total and total > fwd + bwd:
            center = 1
    elif total:
        src = "osm"
        if total == 1:
            fwd = bwd = 1  # a single shared lane: two directions on one narrow carriageway
        else:
            fwd = bwd = total // 2
            center = total % 2
    elif width:
        n = max(1, round(width / d["width_tag_lane_m"]))
        src = "derived"
        fwd = bwd = max(1, n // 2)
        center = n % 2 if n >= 3 else 0
    else:
        n = d["lanes_per_direction"]["urban" if urban else "rural"].get(hw, 1)
        fwd = bwd = n
        src = "default"
    # A width tag too narrow for the tagged lanes (< 2.2 m each): trust the width and fit fewer lanes.
    if width and fwd + bwd + center > 1 and width / (fwd + bwd + center) < 2.2:
        n = max(1, round(width / d["width_tag_lane_m"]))
        if direction != 0:
            fwd, bwd = (n, 0) if direction > 0 else (0, n)
            center = 0
        else:
            fwd = bwd = max(1, n // 2)
            center = n % 2 if n >= 3 else 0
            total = 1 if n == 1 else total
        src = "derived"
    shared = direction == 0 and total == 1  # one lane used by both directions
    lanes_total = 1 if shared else fwd + bwd + center
    lw_default = d["lane_width_m"].get(hw, d["lane_width_m"].get(hw.removesuffix("_link"), d["default_lane_width_m"]))
    if width:
        carriage, wsrc = width, "osm"
    else:
        carriage = lw_default * (1.6 if shared else lanes_total)
        wsrc = "derived" if src == "osm" else "default"
    lane_w = round(carriage if shared else carriage / lanes_total, 2)  # a shared lane is the whole carriageway
    divided = tags.get("dual_carriageway") == "yes" or (direction != 0 and hw.removesuffix("_link") in ("motorway", "trunk", "primary"))
    out = Lanes(lanes_fwd=fwd, lanes_bwd=bwd, center_turn=center, lanes_src=src, lane_width_m=lane_w, width_src=wsrc,
                carriageway_m=round(carriage, 1), divided=divided,
                turn_fwd=tags.get("turn:lanes:forward") or (tags.get("turn:lanes", "") if direction >= 0 else ""),
                turn_bwd=tags.get("turn:lanes:backward") or (tags.get("turn:lanes", "") if direction < 0 else ""))
    if override:
        for k, v in override.items():
            if hasattr(out, k) and k not in ("lanes_src", "width_src"):
                setattr(out, k, v)
        out.lanes_src = "override"
        if "lane_width_m" in override or "carriageway_m" in override:
            out.width_src = "override"
    return out


# ---------------------------------------------------------------- capacity (MKJI 1997 / PKJI 2014)

def _interp(table: list[tuple[float, float]], x: float) -> float:
    if x <= table[0][0]:
        (x0, y0), (x1, y1) = table[0], table[1]
        return max(0.35, y0 + (x - x0) * (y1 - y0) / (x1 - x0))
    for (x0, y0), (x1, y1) in zip(table, table[1:]):
        if x <= x1:
            return y0 + (x - x0) * (y1 - y0) / (x1 - x0)
    return table[-1][1]


# Width factor FCw. Multi-lane: per lane width; 2/2 undivided: total carriageway width (both directions).
FCW_URBAN_LANE = [(3.0, 0.92), (3.25, 0.96), (3.5, 1.00), (3.75, 1.04), (4.0, 1.08)]
FCW_URBAN_2UD = [(5.0, 0.56), (6.0, 0.87), (7.0, 1.00), (8.0, 1.14), (9.0, 1.25), (10.0, 1.29), (11.0, 1.34)]
FCW_RURAL_LANE = [(3.0, 0.91), (3.25, 0.96), (3.5, 1.00), (3.75, 1.03)]
FCW_RURAL_2UD = [(5.0, 0.69), (6.0, 0.91), (7.0, 1.00), (8.0, 1.08), (9.0, 1.15), (10.0, 1.21), (11.0, 1.27)]
# Side friction FCsf, kerbed urban roads (kerb-to-obstruction <= 0.5 m) and interurban roads (shoulder <= 0.5 m).
FCSF_URBAN = {"2UD": (0.95, 0.91, 0.86, 0.78, 0.68), "4UD": (0.95, 0.93, 0.89, 0.82, 0.73), "D": (0.96, 0.94, 0.92, 0.86, 0.80)}
FCSF_RURAL = {"2UD": (0.97, 0.93, 0.88, 0.84, 0.75), "4UD": (0.96, 0.92, 0.88, 0.82, 0.73), "D": (0.97, 0.94, 0.92, 0.87, 0.81)}
CITY_SIZE = [(0.1e6, 0.86), (0.5e6, 0.90), (1.0e6, 0.94), (3.0e6, 1.00), (math.inf, 1.04)]

SAT_FLOW_PER_M = 600.0  # PKJI signalised intersections: S0 = 600 x effective width (pcu/h of green)


def city_size_factor(population: float) -> float:
    for limit, f in CITY_SIZE:
        if population < limit:
            return f
    return 1.0


def road_type(ln: Lanes) -> str:
    """MKJI road type: '2UD' two-lane undivided, '4UD' multi-lane undivided, 'D' divided or one-way."""
    if ln.lanes_fwd == 0 or ln.lanes_bwd == 0 or ln.divided:
        return "D"
    return "2UD" if ln.lanes_fwd + ln.lanes_bwd <= 2 else "4UD"


def capacity(ln: Lanes, along: bool, urban: bool, friction: str, city_pop: float) -> float:
    """Capacity of one direction (pcu/h). 2/2 undivided roads share C0 between directions (50-50 split)."""
    n = ln.per_direction(along)
    if n <= 0:
        return 0.0
    rt = road_type(ln)
    k = FRICTION.index(friction) if friction in FRICTION else 2
    if urban:
        fsf = FCSF_URBAN[rt][k]
        fcs = city_size_factor(city_pop)
        if rt == "2UD":
            return 2900.0 * _interp(FCW_URBAN_2UD, ln.carriageway_m) * fsf * fcs / 2.0
        c0 = 1650.0 if rt == "D" else 1500.0
        return c0 * n * _interp(FCW_URBAN_LANE, ln.lane_width_m) * fsf * fcs
    fsf = FCSF_RURAL[rt][k]
    if rt == "2UD":
        return 3100.0 * _interp(FCW_RURAL_2UD, ln.carriageway_m) * fsf / 2.0
    c0 = 1900.0 if rt == "D" else 1700.0
    return c0 * n * _interp(FCW_RURAL_LANE, ln.lane_width_m) * fsf


def sat_flow_per_lane(ln: Lanes, friction: str) -> float:
    """Saturation flow of one lane at a signal (pcu/h of green): 600 x lane width, reduced by side friction
    (PKJI's FCsf for intersection approaches is close to the road factor; the urban table is used)."""
    k = FRICTION.index(friction) if friction in FRICTION else 2
    # A lane wider than 3.75 m does not discharge faster per lane; the spare width is where motorcycles
    # squeeze past (the lane engine's sublane model), so it is not counted here.
    return SAT_FLOW_PER_M * min(max(ln.lane_width_m, 2.5), 3.75) * FCSF_URBAN["D"][k] / FCSF_URBAN["D"][0]


# ---------------------------------------------------------------- side friction

class FrictionIndex:
    """Side-friction class at a point on a road, from data the pipeline has before the network is built:
    building density (catchment_grid.json, 250 m cells), PUV routes and stops (transport_osm.json) and
    market / school / commercial POIs (building_pois.json). A proxy for MKJI's weighted roadside events."""

    DENSITY_BREAKS = (20, 80, 200, 350)  # buildings per 250 m cell -> VL, L, M, H, VH

    def __init__(self, out_dir: Path):
        from scipy.spatial import cKDTree
        import numpy as np

        self.cell = None
        grid_p = out_dir / "catchment_grid.json"
        if grid_p.exists():
            g = json.loads(grid_p.read_text(encoding="utf-8"))
            cols = g["columns"]
            ci = {c: i for i, c in enumerate(cols)}
            cells = g["cells"]
            self.cell = cKDTree(np.array([[c[ci["lon"]], c[ci["lat"]]] for c in cells]))
            self.cell_total = np.array([c[ci["total_buildings"]] for c in cells], float)
            self.cell_comm = np.array([c[ci.get("commercial_buildings", ci["total_buildings"])] for c in cells], float)
        self.route_pts = None
        self.stop_pts = None
        tr_p = out_dir / "transport_osm.json"
        if tr_p.exists():
            t = json.loads(tr_p.read_text(encoding="utf-8"))
            pts = []
            for r in t.get("routes", []):
                for line in r.get("geometry") or []:
                    for p in line if line and isinstance(line[0], (list, tuple)) else [line]:
                        if isinstance(p, (list, tuple)) and len(p) >= 2:
                            pts.append((float(p[0]), float(p[1])))
            if pts:
                self.route_pts = cKDTree(np.array(pts))
            stops = [(s["lon"], s["lat"]) for s in t.get("stops", []) if "lon" in s]
            if stops:
                self.stop_pts = cKDTree(np.array(stops))
        self.poi_pts = None
        poi_p = out_dir / "building_pois.json"
        if poi_p.exists():
            pois = json.loads(poi_p.read_text(encoding="utf-8"))
            keep = [r["center"] for r in pois.values()
                    if r.get("center") and r.get("bclass") in ("school", "market", "commercial", "retail", "mall", "university")]
            if keep:
                self.poi_pts = cKDTree(np.array(keep))

    @staticmethod
    def _near(tree: Any, lon: float, lat: float, m: float) -> int:
        if tree is None:
            return 0
        return len(tree.query_ball_point((lon, lat), m / 111_000.0))

    def classify(self, lon: float, lat: float) -> tuple[str, dict[str, Any]]:
        k = 0
        density = 0.0
        if self.cell is not None:
            d, i = self.cell.query((lon, lat))
            if d < 0.004:  # within ~400 m of a grid cell centre
                density = float(self.cell_total[i])
                k = sum(density >= b for b in self.DENSITY_BREAKS)
        on_route = self._near(self.route_pts, lon, lat, 20.0) > 0
        stops = self._near(self.stop_pts, lon, lat, 100.0)
        pois = self._near(self.poi_pts, lon, lat, 60.0)
        if on_route and density >= self.DENSITY_BREAKS[0]:
            k += 1  # jeepneys and tricycles stop to load anywhere along their routes
        if stops or pois:
            k += 1
        k = min(k, 4)
        return FRICTION[k], {"density": density, "on_puv_route": on_route, "stops": stops, "pois": pois}


def load_overrides(slug: str) -> dict[int, dict[str, Any]]:
    p = REPO_ROOT / "overrides" / slug / "lanes.json"
    if not p.exists():
        return {}
    raw = json.loads(p.read_text(encoding="utf-8"))
    return {int(k): v for k, v in raw.get("ways", {}).items()}


# ---------------------------------------------------------------- per simulation edge

def way_pair_index(ways: list[dict[str, Any]]) -> dict[tuple[int, int], tuple[dict[str, Any], bool, tuple[float, float]]]:
    """(from OSM node, to OSM node) -> (way, along the way?, midpoint lon/lat) for both directions of every
    junction-to-junction piece, cut with osm_import.build_graph's rule (ends and nodes shared by 2+ ways)."""
    from collections import defaultdict

    ways = [w for w in ways if w.get("nodes") and len(w["nodes"]) == len(w.get("geometry") or [])]
    usage: dict[int, int] = defaultdict(int)
    for w in ways:
        for nid in set(w["nodes"]):
            usage[nid] += 1
        seen: set[int] = set()
        for nid in w["nodes"]:
            if nid in seen:
                usage[nid] += 1
            seen.add(nid)
    out: dict[tuple[int, int], tuple[dict[str, Any], bool, tuple[float, float]]] = {}
    for w in ways:
        nids = w["nodes"]
        cut = [i for i, nid in enumerate(nids) if i in (0, len(nids) - 1) or usage[nid] >= 2]
        for a, b in zip(cut, cut[1:]):
            u, v = nids[a], nids[b]
            if u == v:
                continue
            g = w["geometry"][(a + b) // 2]
            mid = (g["lon"], g["lat"])
            out.setdefault((u, v), (w, True, mid))
            out.setdefault((v, u), (w, False, mid))
    return out


EDGE_FIELDS = ("lanes", "lane_width_dm", "sat_flow", "friction", "capacity", "matched")


def edge_attributes(node_ids: list[str], src: Any, dst: Any, ways: list[dict[str, Any]], out_dir: Path, slug: str,
                    city_pop: float) -> dict[str, Any]:
    """Lanes in the edge's direction, lane width (dm), signal saturation flow per lane, side-friction class index
    and PKJI capacity for every simulation edge whose ends are OSM nodes (osm<id>). Unmatched edges (zone
    connectors, older-snapshot edges) get lanes 1, capacity NaN (callers keep their own)."""
    import numpy as np
    from shapely.geometry import Point

    import service_roads

    idx = way_pair_index(ways)
    urban_tree = service_roads.urban_areas(out_dir)
    fr = FrictionIndex(out_dir)
    ovr = load_overrides(slug)
    n = len(src)
    out = {"lanes": np.ones(n, np.uint8), "lane_width_dm": np.full(n, 30, np.uint8), "sat_flow": np.full(n, 1800, np.uint16),
           "friction": np.full(n, 2, np.uint8), "capacity": np.full(n, np.nan), "matched": np.zeros(n, bool)}
    osm = [int(s[3:]) if str(s).startswith("osm") and str(s)[3:].isdigit() else None for s in node_ids]
    cache: dict[int, tuple[Lanes, bool]] = {}
    fcache: dict[tuple[float, float], str] = {}
    for e in range(n):
        u, v = osm[int(src[e])], osm[int(dst[e])]
        if u is None or v is None or (u, v) not in idx:
            continue
        w, along, mid = idx[(u, v)]
        wid = int(w["id"])
        if wid not in cache:
            urban = bool(urban_tree and urban_tree[1] and len(urban_tree[0].query(Point(mid), predicate="within")))
            cache[wid] = (parse(w.get("tags", {}), urban, ovr.get(wid)), urban)
        ln, urban = cache[wid]
        key = (round(mid[0], 4), round(mid[1], 4))
        if key not in fcache:
            fcache[key] = fr.classify(*mid)[0]
        f = fcache[key]
        lanes_dir = ln.per_direction(along)
        if lanes_dir == 0:  # the edge runs against a one-way tag (simulation kept it): treat as one lane
            lanes_dir = 1
        out["lanes"][e] = min(lanes_dir, 255)
        out["lane_width_dm"][e] = min(int(round(ln.lane_width_m * 10)), 255)
        out["sat_flow"][e] = int(round(sat_flow_per_lane(ln, f)))
        out["friction"][e] = FRICTION.index(f)
        out["capacity"][e] = capacity(ln, along, urban, f, city_pop) or capacity(ln, not along, urban, f, city_pop)
        out["matched"][e] = True
    return out
