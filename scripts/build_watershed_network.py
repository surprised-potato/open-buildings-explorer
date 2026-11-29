#!/usr/bin/env python3
"""Build province-wide watershed network, reach hydrology graph, and 90m bare-earth grids.

Inputs:
  data/dem/fabdem_negros-occidental.tif          Primary 30 m bare-earth DTM
  data/dem/gedtm30_negros-occidental.tif         Cross-check 30 m bare-earth DTM
  data/landcover/worldcover_2021_negros-occidental.tif
  data/rainfall/chirps_negros-occidental_climatology.npz
  data/osm/negros-occidental/waterways.geojson
  public/data/_region/boundaries.geojson

Outputs (public/data/_region/watershed/):
  streams.pmtiles          Stream reach vector tiles (z8-z15)
  subcatchments.pmtiles    Sub-catchment & major basin polygons (z7-z14)
  reach_graph.json         Compact reach adjacency + hydrology + CHIRPS + WorldCover
  fabdem_90m.bin           1620x2100 Int16 decimeter FABDEM grid (~6.8 MB)
  gedtm30_90m.bin          1620x2100 Int16 decimeter GEDTM-30 grid (~6.8 MB)
  grid_meta.json           Grid dimensions, bbox, scale, nodata

Run:
  uv run python scripts/build_watershed_network.py
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import tempfile
from collections import defaultdict, deque
from pathlib import Path

import numpy as np
import rasterio
from rasterio.features import rasterize, shapes
from rasterio.transform import Affine
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, load_region  # noqa: E402

NODATA_F32 = -9999.0
NODATA_I16 = -32768
HYDRO_W, HYDRO_H = 2430, 3150  # ~60 m grid for fast, clean province hydrology
GRID90_W, GRID90_H = 1620, 2100  # ~90 m grid (~6.8 MB Int16) for client Dam Designer
STREAM_THRESHOLD_CELLS = 700  # ~2.5 km^2 drainage area at 60 m

# Whitebox D8 pointer bitmask -> (dr, dc)
D8_OFFSETS: dict[int, tuple[int, int]] = {
    1: (-1, 1),   # NE
    2: (0, 1),    # E
    4: (1, 1),    # SE
    8: (1, 0),    # S
    16: (1, -1),  # SW
    32: (0, -1),  # W
    64: (-1, -1), # NW
    128: (-1, 0), # N
}

DAYS_IN_MONTH = np.array([31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], dtype=np.float64)


def run_cmd(cmd: list[str]) -> str:
    res = subprocess.run(cmd, check=False, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}\n{res.stderr.strip()}")
    return res.stdout


def build_90m_grid(src_tif: Path, out_bin: Path, bbox: tuple[float, float, float, float], tmp_dir: Path) -> None:
    west, south, east, north = bbox
    raw_bin = tmp_dir / f"{out_bin.stem}_f32.bin"
    run_cmd([
        "gdalwarp", "-overwrite",
        "-t_srs", "EPSG:4326",
        "-te", str(west), str(south), str(east), str(north),
        "-ts", str(GRID90_W), str(GRID90_H),
        "-r", "bilinear",
        "-ot", "Float32",
        "-dstnodata", str(NODATA_F32),
        "-of", "ENVI",
        str(src_tif), str(raw_bin),
    ])
    g = np.fromfile(raw_bin, dtype=np.float32)
    is_nd = (g == NODATA_F32) | ~np.isfinite(g)
    scaled = np.round(np.clip(np.where(is_nd, 0.0, g) * 10.0, -32000.0, 32000.0)).astype("<i2")
    scaled[is_nd] = NODATA_I16
    out_bin.write_bytes(scaled.tobytes())


def sample_chirps_at(
    lon: float,
    lat: float,
    arr_12: np.ndarray,
    bbox: tuple[float, float, float, float],
) -> np.ndarray:
    west, south, east, north = bbox
    _, h, w = arr_12.shape
    col = int(np.clip((lon - west) / (east - west) * w, 0, w - 1))
    row = int(np.clip((north - lat) / (north - south) * h, 0, h - 1))
    return arr_12[:, row, col]


# Reference forested volcanic upland baseflow index (Maragandang 2 / Imbang DPWH gauge, ~99% forest)
REF_ALPHA_BF = 0.576


def runoff_ratio_and_baseflow(tree_f: float, crop_f: float, built_f: float) -> tuple[float, float]:
    """Runoff coefficient and baseflow retention factor calibrated to the Imbang/Maragandang DPWH gauge.

    Calibration target (Maragandang 2 FS, 10 km^2 forested catchment, Imbang DPWH bedrock gauge R^2=0.952):
      - Observed Q_mean = 0.493 m^3/s (49.3 L/s/km^2) vs ERA5-Land ~3,012 mm/yr -> C_runoff_forest = 0.414
      - Lower forest cover (e.g. Malogo basin) increases flashy wet-season runoff and lowers dry-season baseflow.
    """
    other_f = max(0.0, 1.0 - tree_f - crop_f - built_f)
    c_runoff = 0.414 * tree_f + 0.380 * crop_f + 0.620 * built_f + 0.395 * other_f
    alpha_bf = float(np.clip(0.22 + 0.36 * tree_f - 0.14 * built_f, 0.12, 0.58))
    return float(np.clip(c_runoff, 0.28, 0.72)), alpha_bf


def monthly_to_fdc(q_monthly: np.ndarray, alpha_bf: float) -> dict[str, float]:
    """Compute calibrated Flow Duration Curve percentiles (Q30, Q50, Q80, Q95) from 12-month discharge.

    Anchored to the validated Imbang / Maragandang 2 DPWH daily FDC ratios at forested baseline
    (Q30/Qmean=1.156, Q50/Qmean=0.872, Q80/Qmean=0.568, Q95/Qmean=0.345), modulated by each
    catchment's land-cover baseflow retention (alpha_bf) and local seasonal spread.
    """
    q_mean = float(np.mean(q_monthly))
    if q_mean <= 0:
        return {"q_mean": 0.0, "q30": 0.0, "q50": 0.0, "q80": 0.0, "q95": 0.0}

    # Shift relative to forested Maragandang reference: deforested/urban catchments are flashier
    # (higher Q30, steeper drop at Q80/Q95), matching DPWH Malogo vs Imbang comparison.
    flash = float(np.clip(REF_ALPHA_BF - alpha_bf, -0.15, 0.45))
    # Mild modulation by local monthly seasonality ratio
    cv_mon = float(np.std(q_monthly) / max(1e-6, q_mean))
    seas_adj = float(np.clip((cv_mon - 0.42) * 0.25, -0.12, 0.15))

    r30 = 1.156 + 0.42 * flash + 0.35 * seas_adj
    r50 = 0.872 - 0.14 * flash - 0.10 * seas_adj
    r80 = max(0.20, 0.568 - 0.48 * flash - 0.22 * seas_adj)
    r95 = max(0.08, 0.345 - 0.44 * flash - 0.20 * seas_adj)

    q30 = q_mean * r30
    q50 = min(q30 * 0.95, q_mean * r50)
    q80 = min(q50 * 0.90, q_mean * r80)
    q95 = min(q80 * 0.85, q_mean * r95)
    return {
        "q_mean": round(q_mean, 4),
        "q30": round(q30, 4),
        "q50": round(q50, 4),
        "q80": round(q80, 4),
        "q95": round(q95, 4),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--threshold", type=int, default=STREAM_THRESHOLD_CELLS)
    args = ap.parse_args()

    import whitebox

    reg = load_region(args.region)
    bbox = tuple(float(x) for x in reg["bbox"])
    west, south, east, north = bbox

    fabdem_tif = REPO_ROOT / "data" / "dem" / f"fabdem_{args.region}.tif"
    gedtm_tif = REPO_ROOT / "data" / "dem" / f"gedtm30_{args.region}.tif"
    lc_tif = REPO_ROOT / "data" / "landcover" / f"worldcover_2021_{args.region}.tif"
    chirps_npz = REPO_ROOT / "data" / "rainfall" / f"chirps_{args.region}_climatology.npz"
    osm_ww = REPO_ROOT / "data" / "osm" / args.region / "waterways.geojson"
    bounds_path = REPO_ROOT / "public" / "data" / "_region" / "boundaries.geojson"
    out_dir = REPO_ROOT / "public" / "data" / "_region" / "watershed"
    out_dir.mkdir(parents=True, exist_ok=True)

    for p in (fabdem_tif, gedtm_tif, lc_tif, chirps_npz):
        if not p.exists():
            raise SystemExit(f"Missing required input: {p}")

    chirps = np.load(chirps_npz)
    c_mean = chirps["monthly_mean"]
    c_p10 = chirps["monthly_p10"]
    c_p90 = chirps["monthly_p90"]
    c_bbox = tuple(float(x) for x in chirps["bbox"])

    # Load LGU polygons for tagging reaches
    lgu_polys: list[tuple[str, object]] = []
    if bounds_path.exists():
        b_fc = json.loads(bounds_path.read_text(encoding="utf-8"))
        for f in b_fc.get("features", []):
            props = f.get("properties") or {}
            if props.get("level") == "city" and props.get("lgu"):
                lgu_polys.append((str(props["lgu"]), shape(f["geometry"])))
    lgu_tree = STRtree([g for _, g in lgu_polys]) if lgu_polys else None

    # Load named OSM rivers/streams for stream burning + naming
    ww_geoms = []
    named_rivers: list[tuple[str, object]] = []
    if osm_ww.exists():
        ww_fc = json.loads(osm_ww.read_text(encoding="utf-8"))
        for f in ww_fc.get("features", []):
            props = f.get("properties") or {}
            gtype = (f.get("geometry") or {}).get("type")
            if gtype != "LineString":
                continue
            ww_type = props.get("waterway")
            if ww_type in ("river", "stream"):
                geom = shape(f["geometry"])
                ww_geoms.append((geom, 1 if ww_type == "river" else 2))
                name = props.get("name")
                if name and isinstance(name, str) and name.strip():
                    named_rivers.append((name.strip(), geom))
    river_tree = STRtree([g for _, g in named_rivers]) if named_rivers else None
    print(f"Loaded {len(ww_geoms)} OSM waterways ({len(named_rivers)} named), {len(lgu_polys)} LGUs", flush=True)

    with tempfile.TemporaryDirectory(prefix="watershed_") as tmp:
        tmp_dir = Path(tmp)

        print("1/6 Building 90 m client grids (FABDEM & GEDTM-30)...", flush=True)
        build_90m_grid(fabdem_tif, out_dir / "fabdem_90m.bin", bbox, tmp_dir)
        build_90m_grid(gedtm_tif, out_dir / "gedtm30_90m.bin", bbox, tmp_dir)
        (out_dir / "grid_meta.json").write_text(json.dumps({
            "width": GRID90_W,
            "height": GRID90_H,
            "bbox": [west, south, east, north],
            "scale": 0.1,
            "nodata": NODATA_I16,
            "cell_m": round(111320.0 * (north - south) / GRID90_H, 1),
            "fabdem_file": "data/_region/watershed/fabdem_90m.bin",
            "gedtm30_file": "data/_region/watershed/gedtm30_90m.bin",
        }, indent=2) + "\n", encoding="utf-8")

        print(f"2/6 Preparing 60 m FABDEM ({HYDRO_W}x{HYDRO_H}) + OSM stream burn...", flush=True)
        dem60_path = tmp_dir / "fabdem_60m.tif"
        run_cmd([
            "gdalwarp", "-overwrite",
            "-t_srs", "EPSG:4326",
            "-te", str(west), str(south), str(east), str(north),
            "-ts", str(HYDRO_W), str(HYDRO_H),
            "-r", "bilinear",
            "-ot", "Float32",
            "-dstnodata", str(NODATA_F32),
            str(fabdem_tif), str(dem60_path),
        ])

        with rasterio.open(dem60_path) as src:
            dem60 = src.read(1)
            transform60: Affine = src.transform
            profile60 = src.profile.copy()

        # Mask ocean/nodata <= 0.1 m as nodata so Whitebox terminates streams cleanly at the coast
        land_mask = (dem60 != NODATA_F32) & np.isfinite(dem60) & (dem60 > 0.1)
        dem_burned = np.where(land_mask, dem60, NODATA_F32).astype(np.float32)

        if ww_geoms:
            river_mask = rasterize(
                [(g, 2.5 if kind == 1 else 1.2) for g, kind in ww_geoms],
                out_shape=(HYDRO_H, HYDRO_W),
                transform=transform60,
                fill=0.0,
                dtype="float32",
            )
            dem_burned = np.where(land_mask, np.maximum(0.15, dem_burned - river_mask), NODATA_F32)

        burned_path = tmp_dir / "dem_burned.tif"
        profile60.update(nodata=NODATA_F32, dtype="float32")
        with rasterio.open(burned_path, "w", **profile60) as dst:
            dst.write(dem_burned, 1)

        print("3/6 Running Whitebox hydrology (breach, D8, accumulation, streams, subbasins)...", flush=True)
        wbt = whitebox.WhiteboxTools()
        wbt.set_verbose_mode(False)
        wbt.set_working_dir(str(tmp_dir))

        breached_path = tmp_dir / "dem_breached.tif"
        d8_ptr_path = tmp_dir / "d8_ptr.tif"
        d8_acc_path = tmp_dir / "d8_acc.tif"
        streams_path = tmp_dir / "streams.tif"
        strahler_path = tmp_dir / "strahler.tif"
        links_path = tmp_dir / "links.tif"
        subbasins_path = tmp_dir / "subbasins.tif"
        basins_path = tmp_dir / "basins.tif"

        wbt.breach_depressions_least_cost(str(burned_path), str(breached_path), dist=40, fill=True)
        wbt.d8_pointer(str(breached_path), str(d8_ptr_path))
        wbt.d8_flow_accumulation(str(d8_ptr_path), str(d8_acc_path), out_type="cells", pntr=True)
        wbt.extract_streams(str(d8_acc_path), str(streams_path), threshold=float(args.threshold))
        wbt.strahler_stream_order(str(d8_ptr_path), str(streams_path), str(strahler_path))
        wbt.stream_link_identifier(str(d8_ptr_path), str(streams_path), str(links_path))
        wbt.subbasins(str(d8_ptr_path), str(streams_path), str(subbasins_path))
        wbt.basins(str(d8_ptr_path), str(basins_path))

        print("4/6 Aligning WorldCover 10m and building reach hydrology graph...", flush=True)
        lc60_path = tmp_dir / "lc_60m.tif"
        run_cmd([
            "gdalwarp", "-overwrite",
            "-t_srs", "EPSG:4326",
            "-te", str(west), str(south), str(east), str(north),
            "-ts", str(HYDRO_W), str(HYDRO_H),
            "-r", "mode",
            str(lc_tif), str(lc60_path),
        ])

        with rasterio.open(d8_ptr_path) as s:
            d8_ptr = s.read(1)
        with rasterio.open(d8_acc_path) as s:
            d8_acc = s.read(1)
        with rasterio.open(strahler_path) as s:
            strahler = s.read(1)
        with rasterio.open(links_path) as s:
            links = s.read(1)
        with rasterio.open(subbasins_path) as s:
            subbasins = s.read(1)
        with rasterio.open(basins_path) as s:
            basins = s.read(1)
        with rasterio.open(lc60_path) as s:
            lc60 = s.read(1)

        # Open 30 m FABDEM & GEDTM-30 for exact endpoint elevation sampling
        fab_src = rasterio.open(fabdem_tif)
        ged_src = rasterio.open(gedtm_tif)

        def sample_30m(src, lon: float, lat: float) -> float:
            val = float(next(src.sample([(lon, lat)]))[0])
            if not np.isfinite(val) or val == NODATA_F32 or val < -100:
                return 0.0
            return val

        mid_lat = 0.5 * (south + north)
        cell_dy_m = 111320.0 * (north - south) / HYDRO_H
        cell_dx_m = 111320.0 * math.cos(math.radians(mid_lat)) * (east - west) / HYDRO_W
        cell_area_km2 = (cell_dx_m * cell_dy_m) / 1e6

        # Group stream pixels by link_id
        stream_rows, stream_cols = np.where(links > 0)
        link_pixels: dict[int, list[tuple[int, int, float]]] = defaultdict(list)
        for r, c in zip(stream_rows.tolist(), stream_cols.tolist()):
            lid = int(links[r, c])
            link_pixels[lid].append((r, c, float(d8_acc[r, c])))

        # Vectorized land-cover & area aggregation per subbasin link_id
        max_lid = int(links.max()) if links.size else 0
        sb_valid = (subbasins > 0) & (subbasins <= max_lid)
        sb_ids = subbasins[sb_valid].astype(np.int32)
        sb_lc = lc60[sb_valid]
        sb_total_px = np.bincount(sb_ids, minlength=max_lid + 1)
        sb_tree_px = np.bincount(sb_ids[sb_lc == 10], minlength=max_lid + 1)
        sb_crop_px = np.bincount(sb_ids[sb_lc == 40], minlength=max_lid + 1)
        sb_built_px = np.bincount(sb_ids[sb_lc == 50], minlength=max_lid + 1)

        reaches: dict[int, dict] = {}
        stream_features: list[dict] = []

        for lid, pix in link_pixels.items():
            # Sort from upstream (lowest acc) to downstream (highest acc)
            pix.sort(key=lambda t: t[2])
            r0, c0, _ = pix[0]
            r1, c1, acc1 = pix[-1]

            # Build ordered polyline by tracing D8 from headwater cell of this link
            coords: list[list[float]] = []
            seen: set[tuple[int, int]] = set()
            cr, cc = r0, c0
            length_m = 0.0
            downstream_id: int | None = None
            while 0 <= cr < HYDRO_H and 0 <= cc < HYDRO_W and (cr, cc) not in seen:
                seen.add((cr, cc))
                lon, lat = transform60 * (cc + 0.5, cr + 0.5)
                coords.append([round(lon, 5), round(lat, 5)])
                p = int(d8_ptr[cr, cc])
                off = D8_OFFSETS.get(p)
                if not off:
                    break
                nr, nc = cr + off[0], cc + off[1]
                if not (0 <= nr < HYDRO_H and 0 <= nc < HYDRO_W):
                    break
                step_m = math.hypot(off[1] * cell_dx_m, off[0] * cell_dy_m)
                next_lid = int(links[nr, nc])
                if next_lid != lid:
                    if next_lid > 0:
                        downstream_id = next_lid
                        nlon, nlat = transform60 * (nc + 0.5, nr + 0.5)
                        coords.append([round(nlon, 5), round(nlat, 5)])
                        length_m += step_m
                    break
                length_m += step_m
                cr, cc = nr, nc

            if len(coords) < 2:
                lon1, lat1 = transform60 * (c1 + 0.5, r1 + 0.5)
                coords.append([round(lon1, 5), round(lat1, 5)])
                length_m = max(length_m, cell_dx_m)

            # Simplify long polylines lightly for compact tiles
            ls = LineString(coords).simplify(0.00025, preserve_topology=True)
            if ls.is_empty or len(ls.coords) < 2:
                ls = LineString(coords)

            start_lon, start_lat = coords[0]
            end_lon, end_lat = coords[-1]
            mid_lon, mid_lat_pt = coords[len(coords) // 2]

            z_start = sample_30m(fab_src, start_lon, start_lat)
            z_end = sample_30m(fab_src, end_lon, end_lat)
            gz_start = sample_30m(ged_src, start_lon, start_lat)
            gz_end = sample_30m(ged_src, end_lon, end_lat)
            head_m = max(0.0, z_start - z_end)
            gedtm_head_m = max(0.0, gz_start - gz_end)

            local_px = int(sb_total_px[lid]) if lid < len(sb_total_px) else 0
            local_area_km2 = local_px * cell_area_km2
            total_area_km2 = acc1 * cell_area_km2
            denom = max(1, local_px)
            tree_f = float(sb_tree_px[lid]) / denom
            crop_f = float(sb_crop_px[lid]) / denom
            built_f = float(sb_built_px[lid]) / denom

            # CHIRPS monthly rainfall (mm/mo) for local sub-catchment
            rain_mean = sample_chirps_at(mid_lon, mid_lat_pt, c_mean, c_bbox)
            rain_p10 = sample_chirps_at(mid_lon, mid_lat_pt, c_p10, c_bbox)
            rain_p90 = sample_chirps_at(mid_lon, mid_lat_pt, c_p90, c_bbox)

            # River name match (within ~400 m)
            rname = None
            if river_tree is not None:
                pt = Point(mid_lon, mid_lat_pt)
                idx = river_tree.nearest(pt)
                if idx is not None:
                    cand_name, cand_geom = named_rivers[int(idx)]
                    if cand_geom.distance(pt) < 0.004:
                        rname = cand_name

            # LGU match
            lgu = None
            if lgu_tree is not None:
                pt = Point(mid_lon, mid_lat_pt)
                for idx in lgu_tree.query(pt):
                    slug, geom = lgu_polys[int(idx)]
                    if geom.contains(pt):
                        lgu = slug
                        break

            reaches[lid] = {
                "id": lid,
                "dn": downstream_id,
                "basin": int(basins[r1, c1]) if basins[r1, c1] > 0 else 0,
                "ord": int(strahler[r1, c1]) if strahler[r1, c1] > 0 else 1,
                "name": rname,
                "lgu": lgu,
                "len_m": round(length_m, 1),
                "z0": round(z_start, 1),
                "z1": round(z_end, 1),
                "gz0": round(gz_start, 1),
                "gz1": round(gz_end, 1),
                "head_m": round(head_m, 1),
                "head_diff_m": round(abs(head_m - gedtm_head_m), 1),
                "slope_pct": round(100.0 * head_m / max(60.0, length_m), 2),
                "loc_km2": round(local_area_km2, 3),
                "tot_km2": round(total_area_km2, 3),
                "lc": [round(tree_f, 3), round(crop_f, 3), round(built_f, 3)],
                "p_mean": [round(float(x), 1) for x in rain_mean],
                "p_dry": [round(float(x), 1) for x in rain_p10],
                "p_wet": [round(float(x), 1) for x in rain_p90],
                "start": [round(start_lon, 5), round(start_lat, 5)],
                "end": [round(end_lon, 5), round(end_lat, 5)],
                "mid": [round(mid_lon, 5), round(mid_lat_pt, 5)],
                "_geom": mapping(ls),
            }

        fab_src.close()
        ged_src.close()

        # Topological sort (upstream -> downstream) to accumulate area, land cover, and monthly discharge
        indeg: dict[int, int] = {lid: 0 for lid in reaches}
        upstream_map: dict[int, list[int]] = defaultdict(list)
        for lid, rec in reaches.items():
            dn = rec["dn"]
            if dn is not None and dn in reaches:
                indeg[dn] += 1
                upstream_map[dn].append(lid)

        q_order: deque[int] = deque([lid for lid, d in indeg.items() if d == 0])
        topo: list[int] = []
        while q_order:
            u = q_order.popleft()
            topo.append(u)
            dn = reaches[u]["dn"]
            if dn is not None and dn in indeg:
                indeg[dn] -= 1
                if indeg[dn] == 0:
                    q_order.append(dn)

        # Accumulate local monthly runoff (m^3/s) + baseflow routing downstream
        cum_area: dict[int, float] = {}
        cum_tree: dict[int, float] = {}
        cum_crop: dict[int, float] = {}
        cum_built: dict[int, float] = {}
        cum_q_mon: dict[int, np.ndarray] = {}

        for lid in topo:
            rec = reaches[lid]
            loc_a = max(0.05, rec["loc_km2"])
            tf, cf, bf = rec["lc"]
            c_run, alpha_bf = runoff_ratio_and_baseflow(tf, cf, bf)
            rain_m = np.array(rec["p_mean"], dtype=np.float64)  # mm/month
            # Raw monthly runoff volume -> m^3/s: (mm * 1e-3 m) * (km^2 * 1e6 m^2) / (days * 86400 s)
            raw_q = (rain_m * c_run * loc_a * 1000.0) / (DAYS_IN_MONTH * 86400.0)
            # 1-month circular baseflow smoothing for dry-season retention
            routed_q = (1.0 - alpha_bf) * raw_q + alpha_bf * np.roll(raw_q, 1)

            tot_a = loc_a
            tot_t = tf * loc_a
            tot_c = cf * loc_a
            tot_b = bf * loc_a
            tot_q = routed_q.copy()

            for up in upstream_map.get(lid, []):
                tot_a += cum_area[up]
                tot_t += cum_tree[up]
                tot_c += cum_crop[up]
                tot_b += cum_built[up]
                tot_q += cum_q_mon[up]

            cum_area[lid] = tot_a
            cum_tree[lid] = tot_t
            cum_crop[lid] = tot_c
            cum_built[lid] = tot_b
            cum_q_mon[lid] = tot_q

            basin_tf = tot_t / max(0.05, tot_a)
            basin_cf = tot_c / max(0.05, tot_a)
            basin_bf = tot_b / max(0.05, tot_a)
            _, basin_alpha = runoff_ratio_and_baseflow(basin_tf, basin_cf, basin_bf)
            fdc = monthly_to_fdc(tot_q, basin_alpha)

            rec["tot_km2"] = round(tot_a, 2)
            rec["q_mon"] = [round(float(x), 3) for x in tot_q]
            rec.update(fdc)
            # Propagate named river downstream if unnamed
            if not rec["name"]:
                up_names = [reaches[up]["name"] for up in upstream_map.get(lid, []) if reaches[up]["name"]]
                if up_names:
                    rec["name"] = up_names[0]

            stream_features.append({
                "type": "Feature",
                "properties": {
                    "id": lid,
                    "basin": rec["basin"],
                    "ord": rec["ord"],
                    "name": rec["name"] or "",
                    "lgu": rec["lgu"] or "",
                    "q50": rec["q50"],
                    "q80": rec["q80"],
                    "q95": rec["q95"],
                    "head_m": rec["head_m"],
                    "slope_pct": rec["slope_pct"],
                    "tot_km2": rec["tot_km2"],
                },
                "geometry": rec.pop("_geom"),
            })

        print(f"5/6 Exporting {len(stream_features)} stream reaches & sub-catchment PMTiles...", flush=True)
        streams_gj = tmp_dir / "streams.geojson"
        streams_gj.write_text(json.dumps({"type": "FeatureCollection", "features": stream_features}), encoding="utf-8")
        streams_pmt = out_dir / "streams.pmtiles"
        streams_pmt.unlink(missing_ok=True)
        run_cmd([
            "ogr2ogr", "-f", "PMTiles",
            "-nln", "streams",
            "-dsco", "MINZOOM=8",
            "-dsco", "MAXZOOM=14",
            "-t_srs", "EPSG:4326",
            str(streams_pmt), str(streams_gj),
        ])

        # Polygonize subbasins (each reach's local catchment) and dissolve major basins
        sb_int = np.where((subbasins > 0) & (subbasins <= max_lid), subbasins, 0).astype(np.int32)
        sb_by_id: dict[int, list] = defaultdict(list)
        for geom, val in shapes(sb_int, mask=(sb_int > 0), transform=transform60):
            iv = int(val)
            if iv in reaches:
                sb_by_id[iv].append(shape(geom))

        sub_features: list[dict] = []
        basin_geoms: dict[int, list] = defaultdict(list)
        for lid, geoms in sb_by_id.items():
            g = unary_union(geoms) if len(geoms) > 1 else geoms[0]
            g = g.simplify(0.0005, preserve_topology=True)
            if g.is_empty:
                continue
            rec = reaches[lid]
            sub_features.append({
                "type": "Feature",
                "properties": {
                    "id": lid,
                    "basin": rec["basin"],
                    "lgu": rec["lgu"] or "",
                    "name": rec["name"] or "",
                    "tot_km2": rec["tot_km2"],
                    "q50": rec["q50"],
                },
                "geometry": mapping(g),
            })
            if rec["basin"] > 0:
                basin_geoms[rec["basin"]].append(g)

        sub_gj = tmp_dir / "subcatchments.geojson"
        sub_gj.write_text(json.dumps({"type": "FeatureCollection", "features": sub_features}), encoding="utf-8")
        sub_pmt = out_dir / "subcatchments.pmtiles"
        sub_pmt.unlink(missing_ok=True)
        run_cmd([
            "ogr2ogr", "-f", "PMTiles",
            "-nln", "subcatchments",
            "-dsco", "MINZOOM=7",
            "-dsco", "MAXZOOM=13",
            "-t_srs", "EPSG:4326",
            str(sub_pmt), str(sub_gj),
        ])

        print("6/6 Writing reach_graph.json...", flush=True)
        graph_out = {
            "meta": {
                "region": args.region,
                "primary_dem": "FABDEM v1-2 (30 m bare-earth DTM, CC BY-NC-SA 4.0)",
                "crosscheck_dem": "GEDTM-30 (30 m bare-earth DTM, CC BY 4.0)",
                "rainfall": "Copernicus ERA5-Land daily climatology (2005-2024)",
                "calibration": "Imbang/Maragandang DPWH-BRS daily FDC (R^2=0.952, 10 km^2 Maragandang 2 FS) & PAGASA La Granja",
                "landcover": "ESA WorldCover 2021 (10 m)",
                "threshold_km2": round(args.threshold * cell_area_km2, 2),
                "reach_count": len(reaches),
            },
            "reaches": [reaches[lid] for lid in sorted(reaches.keys())],
        }
        (out_dir / "reach_graph.json").write_text(json.dumps(graph_out, separators=(",", ":")), encoding="utf-8")

    total_mb = sum(p.stat().st_size for p in out_dir.rglob("*") if p.is_file()) / 1e6
    print(f"Watershed network built: {len(reaches)} reaches, {total_mb:.1f} MB in {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
