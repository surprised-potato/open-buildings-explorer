"""Province-wide map tiles: one de-duplicated buildings set with per-building data baked in, plus roads, base,
overlays and boundaries, so the app can show every LGU at once and load only the tiles in view.

Why: each LGU's own tiles include about 300 m of its neighbours (Bacolod's hold 23,171 Talisay buildings),
and the app used to colour buildings by looping over whole per-LGU tables with setFeatureState. Here each
building is written once, by the LGU that owns it (the one whose per-building tables list it; those never
overlap), with its data as plain tile attributes the map can style directly.

Inputs : public/data/<place>/<prefix>_{buildings,roads,base}.pmtiles, building_labels.geojson,
         building_population{,_worldpop}.bin + building_population.json, building_first_seen.bin,
         building_electrification.bin, building_zonal.bin, building_hazard.bin, building_socio.bin,
         facility_capacity.json, boundaries.geojson,
         new_building_sites.geojson, hazards.geojson, transit_routes.geojson
Outputs: public/data/_region/
         buildings_<k>.pmtiles  latitude bands of equal building count (GitHub Pages takes files under 100 MB),
                            layer buildings (z14-15, stretched by the map beyond; original attributes + lgu, brgy, res,
                            res_wp, fy, el, zv, zt, hz)
         mass.pmtiles       mass (100 m cells, z11-13), mass_lo (400 m cells, z8-10), labels (z15),
                            heat (100 m cell centres, z12-14) and heat_lo (400 m, z8-11) with NOSEPT sums per cell:
                            hh, poor, car, moto, nopipe, nosan (households), pup (school pupils), bed (hospital beds), kwh (estimated electricity, kWh per year)
         roads.pmtiles      roads (all classes, z12-16), roads_major (trunk to tertiary, z8-11)
         base.pmtiles       base (water and land use, z10-15)
         overlays.pmtiles   new_sites, hazards, transit (z10-16)
         boundaries.geojson every LGU outline and barangay, simplified, with the analytics fields
         tiles.json         file list, layer zooms, places (slug, name, bbox, centre), attribute codes
Run: uv run python scripts/build_region_tiles.py [--region negros-occidental] [--only buildings,roads,...]
"""
from __future__ import annotations

import argparse
import json
import math
import struct
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path
from typing import Any, Iterable

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

PUBLIC = REPO_ROOT / "public" / "data"
OUT = PUBLIC / "_region"
R_EARTH = 6378137.0
MASS_M = 100.0
MASS_LO_FACTOR = 4
MAJOR_ROADS = {"motorway", "trunk", "primary", "secondary", "tertiary"}
LAYER_ZOOMS = {
    "buildings": (14, 15), "labels": (15, 15), "mass": (11, 13), "mass_lo": (8, 10),
    "heat": (12, 14), "heat_lo": (8, 11),
    "roads": (12, 16), "roads_major": (8, 11), "base": (10, 15),
    "new_sites": (10, 16), "hazards": (10, 16), "transit": (10, 16), "campuses": (10, 16),
}
MAGICS = {"BPOP": 0x504F5042, "BFSN": 0x4E534642, "BELE": 0x454C4542, "BZVL": 0x4C565A42, "BZHD": 0x44485A42,
          "BSOC": 0x434F5342, "BPWR": 0x52575042}
ZONAL_VALUE_UNIT = 5
# Per-cell sums for the heat / heat_lo point layers: households, poor households, cars, motorcycles, households
# without piped water / basic sanitation, school pupils, hospital beds, estimated electricity use (kWh per year).
HEAT_FIELDS = ("hh", "poor", "car", "moto", "nopipe", "nosan", "pup", "bed", "kwh")
# Not used by the app; dropped to keep the buildings file under GitHub's 100 MB per-file limit.
DROP_PROPS = {"mvt_id", "roof_shape", "roof_color", "facade_color", "orig_name", "orig_bclass", "subtype",
              # POI details come from building_pois.json, not the tiles
              "poi_names", "poi_tags", "poi_match_distance_m", "primary_source"}


# ---------------------------------------------------------------- per-building tables
def read_ids(buf: bytes, magic: int) -> tuple[np.ndarray, int]:
    m, _, n, _ = struct.unpack_from("<4I", buf, 0)
    if m != magic:
        raise ValueError(f"bad magic {m:#x}, expected {magic:#x}")
    return np.frombuffer(buf, dtype="u1", count=16 * n, offset=16).reshape(n, 16), n


def table_columns(path: Path, kind: str) -> tuple[np.ndarray, dict[str, np.ndarray]] | None:
    """(ids (n,16) u1, {column: values}) for one per-building binary, or None when missing."""
    if not path.exists():
        return None
    buf = path.read_bytes()
    ids, n = read_ids(buf, MAGICS[kind])
    o = 16 + 16 * n
    if kind == "BPOP":
        return ids, {"res": np.frombuffer(buf, "<u2", n, o) / 10.0, "brgy": np.frombuffer(buf, "<u2", n, o + 2 * n)}
    if kind == "BFSN":
        return ids, {"fy": np.frombuffer(buf, "u1", n, o)}
    if kind == "BELE":
        return ids, {"el": np.frombuffer(buf, "u1", n, o)}
    if kind == "BZHD":
        return ids, {"hz": np.frombuffer(buf, "u1", n, o)}
    if kind == "BPWR":
        # f32 weight, u8 sales class, u8 flags (scripts/estimate_building_power.py)
        return ids, {"w": np.frombuffer(buf, "<f4", n, o), "cls": np.frombuffer(buf, "u1", n, o + 4 * n)}
    if kind == "BSOC":
        # households x10 (u16), then after cars and motorcycles (u16 each) u8 x250: poverty, none, moto, car, ...
        hh = np.frombuffer(buf, "<u2", n, o)
        pov = np.frombuffer(buf, "u1", n, o + 6 * n)
        car = np.frombuffer(buf, "u1", n, o + 9 * n)
        return ids, {"hh": hh, "pv": np.round(pov / 2.5).astype(int), "cs": np.round(car / 2.5).astype(int),
                     "_hh": hh / 10.0, "_car": np.frombuffer(buf, "<u2", n, o + 2 * n) / 100.0,
                     "_moto": np.frombuffer(buf, "<u2", n, o + 4 * n) / 100.0, "_pov": pov / 250.0,
                     "_pipe": np.frombuffer(buf, "u1", n, o + 10 * n) / 250.0,
                     "_san": np.frombuffer(buf, "u1", n, o + 11 * n) / 250.0}
    if kind == "BZVL":
        values = np.frombuffer(buf, "<u2", n, o).astype(np.int64) * ZONAL_VALUE_UNIT
        o += 2 * n
        o += (4 - o % 4) % 4
        return ids, {"zv": values, "zt": np.frombuffer(buf, "u1", n, o)}
    raise ValueError(kind)


def lookup_rows(ids: np.ndarray, keys: np.ndarray) -> np.ndarray:
    """Row of each key in sorted ids, -1 when absent."""
    if not len(ids) or not len(keys):
        return np.full(len(keys), -1)
    tv = np.ascontiguousarray(ids).view("V16").ravel()
    kv = np.ascontiguousarray(keys).view("V16").ravel()
    pos = np.clip(np.searchsorted(tv, kv), 0, len(tv) - 1)
    return np.where(tv[pos] == kv, pos, -1)


def uuid_key(fid: str) -> bytes | None:
    hexs = fid.replace("-", "")
    if len(hexs) != 32:
        return None
    try:
        return bytes.fromhex(hexs)
    except ValueError:
        return None


_POWER_FACTORS: dict[str, list[float]] | None = None


def power_factors() -> dict[str, list[float]]:
    """LGU slug -> kWh-per-weight factors by sales class (residential, commercial, industrial, public), from
    _region/power_use.json (scripts/calibrate_power_use.py); empty when that file has not been built."""
    global _POWER_FACTORS
    if _POWER_FACTORS is None:
        path = PUBLIC / "_region" / "power_use.json"
        _POWER_FACTORS = {}
        if path.exists():
            d = json.loads(path.read_text(encoding="utf-8"))
            for slug, v in (d.get("lgus") or {}).items():
                f = (d.get("utilities", {}).get(v.get("utility")) or {}).get("factors")
                if f:
                    _POWER_FACTORS[slug] = [float(x) for x in f]
    return _POWER_FACTORS


class PlaceData:
    """Per-building values of one LGU, looked up by building id."""

    def __init__(self, slug: str):
        d = PUBLIC / slug
        self.slug = slug
        meta_path = d / "building_population.json"
        self.barangays: list[str] = json.loads(meta_path.read_text(encoding="utf-8"))["barangays"] if meta_path.exists() else []
        self.tables = {
            "psa": table_columns(d / "building_population.bin", "BPOP"),
            "wp": table_columns(d / "building_population_worldpop.bin", "BPOP"),
            "fy": table_columns(d / "building_first_seen.bin", "BFSN"),
            "el": table_columns(d / "building_electrification.bin", "BELE"),
            "zv": table_columns(d / "building_zonal.bin", "BZVL"),
            "hz": table_columns(d / "building_hazard.bin", "BZHD"),
            "soc": table_columns(d / "building_socio.bin", "BSOC"),
            "pw": table_columns(d / "building_power.bin", "BPWR"),
        }
        # kWh per year of a building = weight x factor[sales class] of the utility serving this LGU
        self.kwh_factors = power_factors().get(slug)
        # School pupils (on the school's main building) and hospital beds, from facility_capacity.json
        self.pupils: dict[bytes, float] = {}
        self.beds: dict[bytes, float] = {}
        cap_path = d / "facility_capacity.json"
        if cap_path.exists():
            cap = json.loads(cap_path.read_text(encoding="utf-8"))
            for bid, s in (cap.get("schools") or {}).items():
                k = uuid_key(bid)
                if k and s.get("total"):
                    self.pupils[k] = self.pupils.get(k, 0.0) + float(s["total"])
            for bid, h in (cap.get("hospitals") or {}).items():
                k = uuid_key(bid)
                if k and h.get("beds"):
                    self.beds[k] = self.beds.get(k, 0.0) + float(h["beds"])

    def owned_ids(self) -> np.ndarray:
        t = self.tables["psa"]
        return t[0] if t else np.zeros((0, 16), dtype="u1")

    def attributes(self, keys: np.ndarray) -> list[dict[str, Any]]:
        """Baked attributes for (n,16) keys, omitting what the tables don't have.

        Keys starting with '_' feed the mass grid only and are stripped before the building tiles are written."""
        out: list[dict[str, Any]] = [{} for _ in range(len(keys))]
        for name, t in self.tables.items():
            if t is None:
                continue
            ids, cols = t
            rows = lookup_rows(ids, keys)
            for i in np.flatnonzero(rows >= 0):
                r = rows[i]
                if name == "psa":
                    out[i]["res"] = round(float(cols["res"][r]), 1)
                    b = int(cols["brgy"][r])
                    if b != 0xFFFF and b < len(self.barangays):
                        out[i]["brgy"] = self.barangays[b]
                elif name == "wp":
                    out[i]["res_wp"] = round(float(cols["res"][r]), 1)
                elif name == "soc":
                    if int(cols["hh"][r]) > 0:  # only where people live
                        out[i]["cs"] = int(cols["cs"][r])
                        out[i]["pv"] = int(cols["pv"][r])
                        for c in ("_hh", "_car", "_moto", "_pov", "_pipe", "_san"):
                            out[i][c] = float(cols[c][r])
                        # Per-building counts behind the heatmap, so buildings can be coloured by the same metric
                        hh = float(cols["_hh"][r])
                        for k, v in (("poor", hh * float(cols["_pov"][r])), ("car", float(cols["_car"][r])),
                                     ("moto", float(cols["_moto"][r])), ("nopipe", hh * (1.0 - float(cols["_pipe"][r]))),
                                     ("nosan", hh * (1.0 - float(cols["_san"][r])))):
                            if round(v, 1) > 0:
                                out[i][k] = round(v, 1)
                elif name == "pw":
                    if self.kwh_factors and float(cols["w"][r]) > 0:
                        kwh = float(cols["w"][r]) * self.kwh_factors[int(cols["cls"][r]) & 3]
                        out[i]["_kwh"] = kwh
                        if kwh >= 1:
                            out[i]["kwh"] = int(float(f"{kwh:.2g}"))  # two significant figures: few distinct values
                elif name == "zv":
                    if int(cols["zv"][r]) > 0:
                        out[i]["zv"] = int(cols["zv"][r])
                    out[i]["zt"] = int(cols["zt"][r])
                else:
                    out[i][name] = int(cols[name][r])
        if self.pupils or self.beds:
            for i in range(len(keys)):
                k = keys[i].tobytes()
                if k in self.pupils:
                    out[i]["_pupils"] = self.pupils[k]
                    out[i]["pup"] = int(self.pupils[k])
                if k in self.beds:
                    out[i]["_beds"] = self.beds[k]
                    out[i]["bed"] = int(self.beds[k])
        return out


# ---------------------------------------------------------------- geometry helpers
def mercator(lon: float, lat: float) -> tuple[float, float]:
    return math.radians(lon) * R_EARTH, math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R_EARTH


def inv_mercator(x: float, y: float) -> tuple[float, float]:
    return math.degrees(x / R_EARTH), math.degrees(2 * math.atan(math.exp(y / R_EARTH)) - math.pi / 2)


def cell_polygon(cx: int, cy: int, size: float) -> dict[str, Any]:
    x0, y0 = cx * size, cy * size
    corners = [inv_mercator(x0, y0), inv_mercator(x0 + size, y0), inv_mercator(x0 + size, y0 + size),
               inv_mercator(x0, y0 + size)]
    ring = [[round(a, 6), round(b, 6)] for a, b in corners]
    return {"type": "Polygon", "coordinates": [ring + [ring[0]]]}


def _empty_cell() -> dict[str, Any]:
    return {"n": 0, "area": 0.0, "hsum": 0.0, "hn": 0, "res": 0.0, "res_wp": 0.0, "lit": 0, "scored": 0,
            "socw": 0.0, "csw": 0.0, "pvw": 0.0, **dict.fromkeys(HEAT_FIELDS, 0.0), "cls": Counter(), "lgu": Counter()}


class MassGrid:
    """Buildings summed on a Web Mercator grid (cell size in projected metres, about 1.5% larger on the ground here)."""

    def __init__(self, size: float):
        self.size = size
        self.cells: dict[tuple[int, int], dict[str, Any]] = {}

    def add(self, lon: float, lat: float, area_m2: float, height: float | None, attrs: dict[str, Any], bclass: str | None,
            lgu: str | None) -> None:
        x, y = mercator(lon, lat)
        key = (int(x // self.size), int(y // self.size))
        c = self.cells.get(key)
        if c is None:
            c = self.cells[key] = _empty_cell()
        c["n"] += 1
        c["area"] += area_m2
        if height:
            c["hsum"] += height * area_m2
            c["hn"] += area_m2
        c["res"] += attrs.get("res", 0.0)
        c["res_wp"] += attrs.get("res_wp", 0.0)
        if "cs" in attrs and attrs.get("res", 0.0) > 0:
            w = attrs["res"]
            c["socw"] += w
            c["csw"] += w * attrs["cs"]
            c["pvw"] += w * attrs["pv"]
        hh = attrs.get("_hh", 0.0)
        if hh > 0:
            c["hh"] += hh
            c["poor"] += hh * attrs["_pov"]
            c["car"] += attrs["_car"]
            c["moto"] += attrs["_moto"]
            c["nopipe"] += hh * (1.0 - attrs["_pipe"])
            c["nosan"] += hh * (1.0 - attrs["_san"])
        c["pup"] += attrs.get("_pupils", 0.0)
        c["bed"] += attrs.get("_beds", 0.0)
        c["kwh"] += attrs.get("_kwh", 0.0)
        el = attrs.get("el")
        if el in (2, 3, 4, 5):
            c["scored"] += 1
            c["lit"] += el == 2
        if bclass:
            c["cls"][bclass] += 1
        if lgu:
            c["lgu"][lgu] += 1

    def coarsen(self, factor: int) -> "MassGrid":
        g = MassGrid(self.size * factor)
        for (cx, cy), c in self.cells.items():
            key = (cx // factor, cy // factor)
            t = g.cells.get(key)
            if t is None:
                t = g.cells[key] = _empty_cell()
            for k in ("n", "area", "hsum", "hn", "res", "res_wp", "lit", "scored", "socw", "csw", "pvw", *HEAT_FIELDS):
                t[k] += c[k]
            t["cls"].update(c["cls"])
            t["lgu"].update(c["lgu"])
        return g

    def features(self) -> Iterable[dict[str, Any]]:
        for (cx, cy), c in self.cells.items():
            lat = inv_mercator(0, (cy + 0.5) * self.size)[1]
            ground = (self.size * math.cos(math.radians(lat))) ** 2
            props = {
                "n": c["n"],
                "cov": round(min(100.0, 100 * c["area"] / ground), 1),
                "h": round(c["hsum"] / c["hn"], 1) if c["hn"] else 4.0,
                "res": round(c["res"], 1),
                "res_wp": round(c["res_wp"], 1),
                "cls": c["cls"].most_common(1)[0][0] if c["cls"] else "unknown",
                "lgu": c["lgu"].most_common(1)[0][0] if c["lgu"] else None,
            }
            if c["scored"]:
                props["lit"] = round(c["lit"] / c["scored"], 2)
            if c["socw"] > 0:
                props["cs"] = round(c["csw"] / c["socw"])
                props["pv"] = round(c["pvw"] / c["socw"])
            yield {"type": "Feature", "geometry": cell_polygon(cx, cy, self.size), "properties": props}

    def heat_points(self) -> Iterable[dict[str, Any]]:
        """Cell centres with the NOSEPT sums (HEAT_FIELDS) for the kernel-density heatmap; zero fields are omitted
        and empty cells skipped."""
        for (cx, cy), c in self.cells.items():
            props = {k: round(c[k]) for k in HEAT_FIELDS if round(c[k]) > 0}
            if not props:
                continue
            lon, lat = inv_mercator((cx + 0.5) * self.size, (cy + 0.5) * self.size)
            yield {"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(lon, 6), round(lat, 6)]},
                   "properties": props}


# ---------------------------------------------------------------- extraction
def extract(pmtiles: Path, layer: str, zoom: int, tmp: Path) -> Path:
    out = tmp / f"{pmtiles.stem}_{layer}.geojsonl"
    subprocess.run(["ogr2ogr", "-f", "GeoJSONSeq", "-oo", f"ZOOM_LEVEL={zoom}", "-oo", "CLIP=NO", str(out), str(pmtiles), layer],
                   check=True)
    return out


def stitched(path: Path) -> dict[str, tuple[dict[str, Any], Any]]:
    """id -> (properties, merged geometry) from a tile extract (features cut at tile edges are unioned)."""
    from shapely.geometry import shape
    from shapely.ops import linemerge, unary_union

    parts: dict[str, list[Any]] = {}
    props: dict[str, dict[str, Any]] = {}
    with path.open(encoding="utf-8") as fh:
        for k, line in enumerate(fh):
            if not line.strip():
                continue
            f = json.loads(line)
            p = {a: v for a, v in (f.get("properties") or {}).items() if a not in DROP_PROPS and v is not None}
            fid = str(p.get("id") or f"anon-{path.stem}-{k}")
            parts.setdefault(fid, []).append(shape(f["geometry"]))
            props.setdefault(fid, p)
    out = {}
    for fid, gs in parts.items():
        g = gs[0] if len(gs) == 1 else unary_union(gs)
        if g.geom_type == "MultiLineString":
            g = linemerge(g)
        if g.is_empty:
            continue
        out[fid] = (props[fid], g)
    return out


def write_feature(fh, geom: Any, props: dict[str, Any]) -> None:
    from shapely.geometry import mapping

    fh.write(json.dumps({"type": "Feature", "geometry": mapping(geom), "properties": props}, separators=(",", ":")))
    fh.write("\n")


def to_pmtiles(layers: dict[str, Path], out: Path) -> None:
    """GeoJSONSeq files -> one PMTiles file with a layer each, at the zooms in LAYER_ZOOMS."""
    with tempfile.TemporaryDirectory(prefix="regiontiles_") as d:
        gpkg = Path(d) / "layers.gpkg"
        for name, src in layers.items():
            subprocess.run(["ogr2ogr", "-f", "GPKG", "-update" if gpkg.exists() else "-overwrite", "-nln", name,
                            "-nlt", "GEOMETRY", "-unsetFid", str(gpkg), str(src)], check=True)
        conf = {n: {"target_name": n, "minzoom": LAYER_ZOOMS[n][0], "maxzoom": LAYER_ZOOMS[n][1]} for n in layers}
        zmin = min(LAYER_ZOOMS[n][0] for n in layers)
        zmax = max(LAYER_ZOOMS[n][1] for n in layers)
        tmp_out = out.with_suffix(".part.pmtiles")
        tmp_out.unlink(missing_ok=True)
        subprocess.run(["ogr2ogr", "-f", "PMTiles", str(tmp_out), str(gpkg),
                        "-dsco", f"MINZOOM={zmin}", "-dsco", f"MAXZOOM={zmax}", "-dsco", f"CONF={json.dumps(conf)}",
                        "-dsco", "MAX_SIZE=4000000", "-dsco", "MAX_FEATURES=1000000", "-dsco", f"NAME={out.stem}"],
                       check=True)
        tmp_out.replace(out)


def count_at_zoom(pmtiles: Path, layer: str, zoom: int) -> int:
    """Unique ids of a layer at one zoom (to check that no feature was dropped)."""
    proc = subprocess.run(["ogr2ogr", "-f", "GeoJSONSeq", "-oo", f"ZOOM_LEVEL={zoom}", "-oo", "CLIP=NO", "/vsistdout/",
                           str(pmtiles), layer], check=True, capture_output=True, text=True)
    ids = set()
    for line in proc.stdout.splitlines():
        if line.strip():
            ids.add(json.loads(line)["properties"].get("id"))
    return len(ids)


# ---------------------------------------------------------------- builders
def place_list(region: str) -> list[dict[str, Any]]:
    out = []
    for p in load_region(region)["places"]:
        prefix = p.get("file_prefix", p["slug"])
        if (PUBLIC / p["slug"] / f"{prefix}_buildings.pmtiles").exists():
            out.append({**p, "file_prefix": prefix})
    return out


def lgu_outlines(places: list[dict[str, Any]]) -> list[tuple[str, Any]]:
    from shapely.geometry import shape

    out = []
    for p in places:
        fc = json.loads((PUBLIC / p["slug"] / "boundaries.geojson").read_text(encoding="utf-8"))
        city = [f for f in fc["features"] if f["properties"].get("level") == "city"]
        if city:
            out.append((p["slug"], shape(city[0]["geometry"]).buffer(0)))
    return out


def build_buildings(places: list[dict[str, Any]], tmp: Path, shards: int = 2) -> dict[str, Any]:
    from shapely import points
    from shapely.strtree import STRtree

    outlines = lgu_outlines(places)
    otree = STRtree([g for _, g in outlines])
    data = {p["slug"]: PlaceData(p["slug"]) for p in places}
    owner: dict[bytes, str] = {}
    for slug, pdata in data.items():
        for row in pdata.owned_ids():
            owner[row.tobytes()] = slug
    print(f"{len(owner):,} buildings owned by an LGU table")

    bpath, lpath = tmp / "buildings.geojsonl", tmp / "labels.geojsonl"
    mass = MassGrid(MASS_M)
    seen: set[str] = set()
    labels_seen: set[str] = set()
    written = Counter()
    unowned = 0
    lats: list[float] = []  # centroid latitude of each written building, in file order (for the shards)
    with bpath.open("w", encoding="utf-8") as bf, lpath.open("w", encoding="utf-8") as lf:
        for p in places:
            slug = p["slug"]
            t0 = time.time()
            feats = stitched(extract(PUBLIC / slug / f"{p['file_prefix']}_buildings.pmtiles", "buildings", 16, tmp))
            keep_ids, keep_keys, keep_owned = [], [], []
            for fid in feats:
                if fid in seen:
                    continue
                key = uuid_key(fid)
                own = owner.get(key) if key else None
                if own is not None and own != slug:
                    continue  # written when its owner LGU is processed
                keep_ids.append(fid)
                keep_keys.append(np.frombuffer(key, "u1") if key else np.zeros(16, "u1"))
                keep_owned.append(own is not None)
            keys = np.vstack(keep_keys) if keep_keys else np.zeros((0, 16), "u1")
            attrs = data[slug].attributes(keys)
            lgus: list[str | None] = [slug if o else None for o in keep_owned]
            orphans = [i for i, o in enumerate(keep_owned) if not o]
            if orphans:
                reps = [feats[keep_ids[i]][1].representative_point() for i in orphans]
                hit, poly = otree.query(points([r.x for r in reps], [r.y for r in reps]), predicate="within")
                for h, g in zip(hit.tolist(), poly.tolist()):
                    lgus[orphans[h]] = outlines[g][0]
                unowned += len(orphans)
            for fid, a, lgu in zip(keep_ids, attrs, lgus):
                props, geom = feats[fid]
                out_props = {**props, **{k: v for k, v in a.items() if not k.startswith("_")}}
                if lgu:
                    out_props["lgu"] = lgu
                write_feature(bf, geom, out_props)
                seen.add(fid)
                written[lgu or "none"] += 1
                c = geom.centroid
                lats.append(c.y)
                area = geom.area * (111_320.0 ** 2) * math.cos(math.radians(c.y))
                mass.add(c.x, c.y, area, props.get("effective_height") or props.get("height"), a, props.get("bclass"), lgu)
            lab = PUBLIC / slug / "building_labels.geojson"
            if lab.exists():
                for f in json.loads(lab.read_text(encoding="utf-8"))["features"]:
                    lid = str(f["properties"].get("id") or json.dumps(f["geometry"]["coordinates"]))
                    if lid in labels_seen:
                        continue
                    labels_seen.add(lid)
                    lf.write(json.dumps(f, separators=(",", ":")) + "\n")
            print(f"  {slug}: {len(keep_ids):,} written ({time.time() - t0:.0f}s)", flush=True)

    mpath, mlpath = tmp / "mass.geojsonl", tmp / "mass_lo.geojsonl"
    hpath, hlpath = tmp / "heat.geojsonl", tmp / "heat_lo.geojsonl"
    for grid, path, hp in ((mass, mpath, hpath), (mass.coarsen(MASS_LO_FACTOR), mlpath, hlpath)):
        with path.open("w", encoding="utf-8") as fh:
            for f in grid.features():
                fh.write(json.dumps(f, separators=(",", ":")) + "\n")
        with hp.open("w", encoding="utf-8") as fh:
            for f in grid.heat_points():
                fh.write(json.dumps(f, separators=(",", ":")) + "\n")
    # Buildings in latitude bands of equal count, one file each: GitHub Pages rejects files over 100 MB.
    edges = np.quantile(np.array(lats), np.linspace(0, 1, shards + 1)[1:-1]) if shards > 1 else np.array([])
    band = np.searchsorted(edges, np.array(lats), side="right")
    shard_paths = [tmp / f"buildings_{k}.geojsonl" for k in range(shards)]
    outs = [OUT / f"buildings_{k}.pmtiles" for k in range(shards)]
    fhs = [sp.open("w", encoding="utf-8") for sp in shard_paths]
    with bpath.open(encoding="utf-8") as fh:
        for line, k in zip(fh, band):
            fhs[int(k)].write(line)
    for f in fhs:
        f.close()
    for sp, out in zip(shard_paths, outs):
        to_pmtiles({"buildings": sp}, out)
    for old in OUT.glob("buildings_*.pmtiles"):
        if old not in outs:
            old.unlink()
    (OUT / "buildings.pmtiles").unlink(missing_ok=True)
    # Mass cells and labels in their own file (one source for the zoomed-out view and the labels).
    to_pmtiles({"mass": mpath, "mass_lo": mlpath, "heat": hpath, "heat_lo": hlpath, "labels": lpath},
               OUT / "mass.pmtiles")
    zmin, zmax = LAYER_ZOOMS["buildings"]
    at_max = sum(count_at_zoom(o, "buildings", zmax) for o in outs)
    at_min = sum(count_at_zoom(o, "buildings", zmin) for o in outs)
    total = len(seen)
    sizes = [round(o.stat().st_size / 1e6) for o in outs]
    print(f"buildings: {total:,} unique ({unowned:,} outside every LGU table); {at_max:,} in the z{zmax} tiles, "
          f"{at_min:,} at z{zmin}; {len(mass.cells):,} mass cells; shards {sizes} MB")
    # A handful of tiny buildings may simplify away in the tiles; more than 1 in 10,000 means a real loss.
    if at_max < total * 0.9999 or at_min < total * 0.9999:
        raise SystemExit(f"buildings were dropped from the tiles (z{zmax}: {total - at_max}, z{zmin}: {total - at_min}); "
                         "raise MAX_SIZE / MAX_FEATURES")
    if max(sizes) > 95:
        raise SystemExit(f"a buildings shard is {max(sizes)} MB; rerun with more --shards (GitHub's limit is 100 MB per file)")
    return {"buildings": total, "droppedAtMinZoom": total - at_min, "shards": [o.name for o in outs],
            "bands": [round(float(e), 5) for e in edges], "unowned": unowned, "byLgu": dict(written), "massCells": len(mass.cells),
            "labels": len(labels_seen)}


def build_lines(places: list[dict[str, Any]], tmp: Path, kind: str, zoom: int) -> dict[str, Any]:
    """Roads or base: stitched by id across LGUs, written once."""
    seen: set[str] = set()
    paths = {kind: tmp / f"{kind}.geojsonl"}
    if kind == "roads":
        paths["roads_major"] = tmp / "roads_major.geojsonl"
    fhs = {k: v.open("w", encoding="utf-8") for k, v in paths.items()}
    try:
        for p in places:
            src = PUBLIC / p["slug"] / f"{p['file_prefix']}_{kind}.pmtiles"
            if not src.exists():
                continue
            for fid, (props, geom) in stitched(extract(src, kind, zoom, tmp)).items():
                if fid in seen:
                    continue
                seen.add(fid)
                write_feature(fhs[kind], geom, props)
                if kind == "roads" and props.get("rclass") in MAJOR_ROADS:
                    write_feature(fhs["roads_major"], geom, props)
    finally:
        for fh in fhs.values():
            fh.close()
    out = OUT / f"{kind}.pmtiles"
    to_pmtiles(paths, out)
    print(f"{kind}: {len(seen):,} features, {out.stat().st_size / 1e6:.0f} MB")
    return {"features": len(seen)}


def build_overlays(places: list[dict[str, Any]], tmp: Path) -> dict[str, Any]:
    files = {"new_sites": "new_building_sites.geojson", "hazards": "hazards.geojson", "transit": "transit_routes.geojson",
             "campuses": "campuses.geojson"}
    paths, counts = {}, {}
    for layer, name in files.items():
        path = tmp / f"{layer}.geojsonl"
        n = 0
        with path.open("w", encoding="utf-8") as fh:
            for p in places:
                src = PUBLIC / p["slug"] / name
                if not src.exists():
                    continue
                for f in json.loads(src.read_text(encoding="utf-8")).get("features", []):
                    if not f.get("geometry"):
                        continue
                    props = {**(f.get("properties") or {}), "lgu": p["slug"]}
                    # vector tiles hold scalars only: keep lists / dicts (campus evidence, name alternatives) as JSON text
                    f["properties"] = {k: json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v for k, v in props.items()}
                    fh.write(json.dumps(f, separators=(",", ":")) + "\n")
                    n += 1
        if n:
            paths[layer] = path
            counts[layer] = n
    out = OUT / "overlays.pmtiles"
    to_pmtiles(paths, out)
    print(f"overlays: {counts}, {out.stat().st_size / 1e6:.1f} MB")
    return counts


def build_boundaries(places: list[dict[str, Any]]) -> dict[str, Any]:
    from shapely.geometry import mapping, shape

    feats = []
    for p in places:
        fc = json.loads((PUBLIC / p["slug"] / "boundaries.geojson").read_text(encoding="utf-8"))
        for f in fc["features"]:
            g = shape(f["geometry"]).simplify(0.00008, preserve_topology=True)
            props = {**f["properties"], "lgu": p["slug"], "lgu_name": p.get("display_name", p["slug"])}
            feats.append({"type": "Feature", "geometry": json.loads(json.dumps(mapping(g))), "properties": props})
    for f in feats:  # 6 decimals is about 0.1 m
        f["geometry"] = _round_coords(f["geometry"])
    out = OUT / "boundaries.geojson"
    out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")), encoding="utf-8")
    print(f"boundaries: {len(feats):,} features, {out.stat().st_size / 1e6:.1f} MB")
    return {"features": len(feats)}


def _round_coords(geom: dict[str, Any]) -> dict[str, Any]:
    def r(c: Any) -> Any:
        return [round(c[0], 6), round(c[1], 6)] if isinstance(c[0], (int, float)) else [r(x) for x in c]

    return {**geom, "coordinates": r(geom["coordinates"])}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--only", default="buildings,roads,base,overlays,boundaries")
    ap.add_argument("--shards", type=int, default=2, help="buildings files (latitude bands); each must stay under 100 MB")
    args = ap.parse_args()
    parts = set(args.only.split(","))
    places = place_list(args.region)
    OUT.mkdir(parents=True, exist_ok=True)
    manifest_path = OUT / "tiles.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    stats = manifest.get("stats", {})
    with tempfile.TemporaryDirectory(prefix="regiontiles_") as d:
        tmp = Path(d)
        if "buildings" in parts:
            stats["buildings"] = build_buildings(places, tmp, args.shards)
        if "roads" in parts:
            stats["roads"] = build_lines(places, tmp, "roads", 16)
        if "base" in parts:
            stats["base"] = build_lines(places, tmp, "base", 15)
        if "overlays" in parts:
            stats["overlays"] = build_overlays(places, tmp)
        if "boundaries" in parts:
            stats["boundaries"] = build_boundaries(places)
    manifest = {
        "region": args.region,
        "files": {"buildings": (stats.get("buildings") or {}).get("shards", ["buildings_0.pmtiles"])[0], "mass": "mass.pmtiles",
                  "roads": "roads.pmtiles", "base": "base.pmtiles",
                  "overlays": "overlays.pmtiles", "boundaries": "boundaries.geojson"},
        "buildingShards": (stats.get("buildings") or {}).get("shards", []),
        "layers": {k: {"minzoom": v[0], "maxzoom": v[1]} for k, v in LAYER_ZOOMS.items()},
        "places": [{"slug": p["slug"], "name": p.get("display_name", p["name"]), "bbox": p.get("bbox"),
                    "center": p.get("center")} for p in places],
        "attributes": {
            "lgu": "owner LGU slug", "brgy": "barangay name", "res": "residents, census-matched",
            "res_wp": "residents, WorldPop", "fy": "first-seen code (0 none, 1 by 2016, 2..8 = 2017..2023)",
            "el": "electricity class (0 no data, 1 after 2020, 2 lit, 3 uncertain, 4 dark, 5 dark remote, 6 remote unscored)",
            "cs": "estimated % of households with a car (building_socio.bin)", "pv": "estimated % poverty likelihood",
            "zv": "BIR zonal value PHP/m2", "zt": "zonal match tier", "hz": "bits 0-2 surge advisory, bit 3 low-lying",
        },
        "stats": stats,
    }
    manifest_path.write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
