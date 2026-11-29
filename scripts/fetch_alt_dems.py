#!/usr/bin/env python3
"""Fetch and build alternative bare-earth 30 m DEMs (FABDEM v1-2 and GEDTM-30) for Negros Occidental.

Outputs:
  data/dem/fabdem_negros-occidental.tif          Master Float32 GeoTIFF (EPSG:4326, meters)
  data/dem/gedtm30_negros-occidental.tif         Master Float32 GeoTIFF (EPSG:4326, meters)
  public/data/_region/dem/<id>/
    terrarium/{z}/{x}/{y}.png                    Mapzen Terrarium RGB tiles (z10-z12)
    relief.png                                   EPSG:3857 hypsometric relief
    slope.png                                    EPSG:3857 slope (computed in UTM 51N)
    dem_grid.bin                                 Int16 decimeter elevation grid for offline sampling
  public/data/_region/terrain.json               Updated with `variants` catalogue for the DEM picker

Run:
  uv run python scripts/fetch_alt_dems.py
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_dem  # noqa: E402
from place import REPO_ROOT, load_region  # noqa: E402

NODATA_F32 = -9999.0
NODATA_I16 = -32768
ORIGIN_SHIFT = 20037508.342789244
GRID_W, GRID_H = 720, 933  # ~200 m province-wide sampling grid (~1.34 MB)
OVERLAY_MAX_W = 1800

GEDTM30_COG = (
    "/vsicurl/https://s3.opengeohub.org/global/edtm/"
    "gedtm_rf_m_30m_s_20060101_20151231_go_epsg.4326.3855_v20250611.tif"
)


def fabdem_urls(bbox: tuple[float, float, float, float]) -> list[str]:
    """Hugging Face Fondazione LINKS FABDEM v1-2 COG URLs covering bbox."""
    west, south, east, north = bbox
    urls: list[str] = []
    for lat in range(math.floor(south), math.floor(north) + 1):
        for lon in range(math.floor(west), math.floor(east) + 1):
            g_lat = (lat // 10) * 10
            g_lon = (lon // 10) * 10
            ns0 = f"{'N' if g_lat >= 0 else 'S'}{abs(g_lat):02d}"
            ew0 = f"{'E' if g_lon >= 0 else 'W'}{abs(g_lon):03d}"
            ns1 = f"{'N' if g_lat + 10 >= 0 else 'S'}{abs(g_lat + 10):02d}"
            ew1 = f"{'E' if g_lon + 10 >= 0 else 'W'}{abs(g_lon + 10):03d}"
            group = f"{ns0}{ew0}-{ns1}{ew1}_FABDEM_V1-2"
            t_ns = f"{'N' if lat >= 0 else 'S'}{abs(lat):02d}"
            t_ew = f"{'E' if lon >= 0 else 'W'}{abs(lon):03d}"
            tile = f"{t_ns}{t_ew}_FABDEM_V1-2.tif"
            urls.append(
                f"/vsicurl/https://huggingface.co/buckets/links-ads/fabdem/resolve/tiles/{group}/{tile}"
            )
    return urls


def run_cmd(cmd: list[str]) -> str:
    res = subprocess.run(cmd, check=False, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}\n{res.stderr.strip()}")
    return res.stdout


def fetch_fabdem(bbox: tuple[float, float, float, float], out_tif: Path, ref_size: tuple[int, int]) -> None:
    if out_tif.exists():
        print(f"  Using cached {out_tif.name}")
        return
    out_tif.parent.mkdir(parents=True, exist_ok=True)
    urls = fabdem_urls(bbox)
    west, south, east, north = bbox
    w, h = ref_size
    print(f"  Streaming {len(urls)} FABDEM v1-2 tiles -> {out_tif.name} ({w}x{h})...", flush=True)
    run_cmd([
        "gdalwarp",
        "-overwrite",
        "--config", "GDAL_HTTP_MULTIRANGE", "YES",
        "--config", "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES",
        "-t_srs", "EPSG:4326",
        "-te", str(west), str(south), str(east), str(north),
        "-ts", str(w), str(h),
        "-r", "bilinear",
        "-ot", "Float32",
        "-dstnodata", str(NODATA_F32),
        "-co", "COMPRESS=DEFLATE",
        "-co", "PREDICTOR=3",
        "-co", "TILED=YES",
        *urls,
        str(out_tif),
    ])


def fetch_gedtm30(bbox: tuple[float, float, float, float], out_tif: Path, ref_size: tuple[int, int]) -> None:
    if out_tif.exists():
        print(f"  Using cached {out_tif.name}")
        return
    out_tif.parent.mkdir(parents=True, exist_ok=True)
    west, south, east, north = bbox
    w, h = ref_size
    print(f"  Streaming GEDTM-30 COG -> {out_tif.name} ({w}x{h})...", flush=True)
    with tempfile.TemporaryDirectory(prefix="gedtm30_") as tmp:
        raw_clip = Path(tmp) / "raw_clip.tif"
        # Clip first with gdal_translate -unscale so any Int16 scale factor (e.g. 0.1) is applied cleanly.
        run_cmd([
            "gdal_translate",
            "--config", "GDAL_HTTP_MULTIRANGE", "YES",
            "--config", "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES",
            "-projwin", str(west - 0.02), str(north + 0.02), str(east + 0.02), str(south - 0.02),
            "-unscale",
            "-ot", "Float32",
            GEDTM30_COG,
            str(raw_clip),
        ])
        run_cmd([
            "gdalwarp",
            "-overwrite",
            "-t_srs", "EPSG:4326",
            "-te", str(west), str(south), str(east), str(north),
            "-ts", str(w), str(h),
            "-r", "bilinear",
            "-ot", "Float32",
            "-dstnodata", str(NODATA_F32),
            "-co", "COMPRESS=DEFLATE",
            "-co", "PREDICTOR=3",
            "-co", "TILED=YES",
            str(raw_clip),
            str(out_tif),
        ])


def build_terrarium_z10_z12(dem_tif: Path, out_tiles_dir: Path, tmp_dir: Path,
                            bbox: tuple[float, float, float, float], max_zoom: int = 12) -> int:
    """Generate Mapzen Terrarium RGB tiles for z10..max_zoom."""
    if out_tiles_dir.exists():
        shutil.rmtree(out_tiles_dir)
    out_tiles_dir.mkdir(parents=True, exist_ok=True)

    west, south, east, north = bbox
    tile_count = 0
    for z in range(10, max_zoom + 1):
        x_min, y_min = fetch_dem.lonlat_to_tile(west, north, z)
        x_max, y_max = fetch_dem.lonlat_to_tile(east, south, z)
        nx = x_max - x_min + 1
        ny = y_max - y_min + 1
        tile_span = (2.0 * ORIGIN_SHIFT) / (2**z)

        mx_min = -ORIGIN_SHIFT + x_min * tile_span
        mx_max = -ORIGIN_SHIFT + (x_max + 1) * tile_span
        my_max = ORIGIN_SHIFT - y_min * tile_span
        my_min = ORIGIN_SHIFT - (y_max + 1) * tile_span

        width = nx * 256
        height = ny * 256
        bin_path = tmp_dir / f"terrarium_z{z}.bin"
        run_cmd([
            "gdalwarp",
            "-overwrite",
            "-t_srs", "EPSG:3857",
            "-te", str(mx_min), str(my_min), str(mx_max), str(my_max),
            "-ts", str(width), str(height),
            "-r", "bilinear",
            "-ot", "Float32",
            "-dstnodata", str(NODATA_F32),
            "-of", "ENVI",
            str(dem_tif),
            str(bin_path),
        ])
        arr = np.fromfile(bin_path, dtype=np.float32).reshape((height, width))
        for ty in range(y_min, y_max + 1):
            r0 = (ty - y_min) * 256
            for tx in range(x_min, x_max + 1):
                c0 = (tx - x_min) * 256
                tile_arr = arr[r0 : r0 + 256, c0 : c0 + 256]
                fetch_dem.encode_terrarium_png(tile_arr, out_tiles_dir / str(z) / str(tx) / f"{ty}.png")
                tile_count += 1
    return tile_count


def build_variant_assets(
    variant_id: str,
    dem_tif: Path,
    bbox: tuple[float, float, float, float],
    out_dir: Path,
    max_zoom: int = 12,
) -> dict:
    """Build terrarium tiles, relief.png, slope.png, and dem_grid.bin for one DEM variant."""
    out_dir.mkdir(parents=True, exist_ok=True)
    west, south, east, north = bbox
    rel_dir = f"data/_region/dem/{variant_id}"

    with rasterio.open(dem_tif) as src:
        arr = src.read(1)
        valid = arr[(arr != NODATA_F32) & np.isfinite(arr) & (arr > -50.0) & (arr < 5000.0)]
        stats = {
            "min_m": round(float(np.min(valid)), 2) if valid.size else 0.0,
            "max_m": round(float(np.max(valid)), 2) if valid.size else 0.0,
            "mean_m": round(float(np.mean(valid)), 2) if valid.size else 0.0,
            "p95_m": round(float(np.percentile(valid, 95)), 2) if valid.size else 0.0,
        }
        print(f"  [{variant_id}] elevation stats: {stats}", flush=True)

    with tempfile.TemporaryDirectory(prefix=f"dem_{variant_id}_") as tmp:
        tmp_dir = Path(tmp)

        print(f"  [{variant_id}] 1/4 Building Terrarium tiles z10-z{max_zoom}...", flush=True)
        tile_count = build_terrarium_z10_z12(dem_tif, out_dir / "terrarium", tmp_dir, bbox, max_zoom=max_zoom)

        print(f"  [{variant_id}] 2/4 Building relief.png...", flush=True)
        dem_3857 = tmp_dir / "dem_3857.tif"
        run_cmd([
            "gdalwarp",
            "-overwrite",
            "-t_srs", "EPSG:3857",
            "-ts", str(OVERLAY_MAX_W), "0",
            "-r", "bilinear",
            "-ot", "Float32",
            "-dstnodata", str(NODATA_F32),
            str(dem_tif),
            str(dem_3857),
        ])
        relief_ramp = tmp_dir / "relief_ramp.txt"
        fetch_dem.write_color_table(relief_ramp, [
            "-9999 0 0 0 0",
            "0.0 0 0 0 0",
            "0.2 14 116 144 215",
            "3.0 6 182 212 215",
            "10.0 16 185 129 215",
            "25.0 132 204 22 215",
            "75.0 234 179 8 225",
            "180.0 234 88 12 230",
            "350.0 185 28 28 235",
            "600.0 248 250 252 240",
        ])
        relief_png = out_dir / "relief.png"
        run_cmd([
            "gdaldem", "color-relief",
            str(dem_3857), str(relief_ramp), str(relief_png),
            "-of", "PNG", "-alpha",
        ])
        relief_png.with_name(relief_png.name + ".aux.xml").unlink(missing_ok=True)
        relief_coords = fetch_dem.get_3857_wgs84_corners(dem_3857)

        print(f"  [{variant_id}] 3/4 Building slope.png...", flush=True)
        dem_utm = tmp_dir / "dem_utm51n.tif"
        slope_utm = tmp_dir / "slope_utm51n.tif"
        slope_3857 = tmp_dir / "slope_3857.tif"
        run_cmd([
            "gdalwarp",
            "-overwrite",
            "-t_srs", "EPSG:32651",
            "-r", "bilinear",
            "-ot", "Float32",
            "-dstnodata", str(NODATA_F32),
            str(dem_tif),
            str(dem_utm),
        ])
        run_cmd(["gdaldem", "slope", str(dem_utm), str(slope_utm), "-compute_edges"])
        run_cmd([
            "gdalwarp",
            "-overwrite",
            "-t_srs", "EPSG:3857",
            "-ts", str(OVERLAY_MAX_W), "0",
            "-r", "bilinear",
            "-ot", "Float32",
            "-dstnodata", str(NODATA_F32),
            str(slope_utm),
            str(slope_3857),
        ])
        slope_ramp = tmp_dir / "slope_ramp.txt"
        fetch_dem.write_color_table(slope_ramp, [
            "-9999 0 0 0 0",
            "0 15 23 42 0",
            "1 56 189 248 110",
            "3 250 204 21 175",
            "8 249 115 22 210",
            "15 225 29 72 230",
            "45 255 255 255 240",
        ])
        slope_png = out_dir / "slope.png"
        run_cmd([
            "gdaldem", "color-relief",
            str(slope_3857), str(slope_ramp), str(slope_png),
            "-of", "PNG", "-alpha",
        ])
        slope_png.with_name(slope_png.name + ".aux.xml").unlink(missing_ok=True)
        slope_coords = fetch_dem.get_3857_wgs84_corners(slope_3857)

        print(f"  [{variant_id}] 4/4 Building Int16 decimeter grid ({GRID_W}x{GRID_H})...", flush=True)
        grid_bin_f32 = tmp_dir / "grid_f32.bin"
        run_cmd([
            "gdalwarp",
            "-overwrite",
            "-t_srs", "EPSG:4326",
            "-te", str(west), str(south), str(east), str(north),
            "-ts", str(GRID_W), str(GRID_H),
            "-r", "bilinear",
            "-ot", "Float32",
            "-dstnodata", str(NODATA_F32),
            "-of", "ENVI",
            str(dem_tif),
            str(grid_bin_f32),
        ])
        g = np.fromfile(grid_bin_f32, dtype=np.float32)
        is_nodata = (g == NODATA_F32) | ~np.isfinite(g)
        scaled = np.round(np.clip(np.where(is_nodata, 0.0, g) * 10.0, -32000.0, 32000.0)).astype("<i2")
        scaled[is_nodata] = NODATA_I16
        (out_dir / "dem_grid.bin").write_bytes(scaled.tobytes())

    size_mb = sum(p.stat().st_size for p in out_dir.rglob("*") if p.is_file()) / 1e6
    print(f"  [{variant_id}] Done: {tile_count} tiles, {size_mb:.1f} MB total", flush=True)
    return {
        "terrarium": {
            "tiles_template": f"{rel_dir}/terrarium/{{z}}/{{x}}/{{y}}.png",
            "minzoom": 10,
            "maxzoom": max_zoom,
            "bounds": [west, south, east, north],
            "tile_count": tile_count,
        },
        "relief": {"file": f"{rel_dir}/relief.png", "coordinates": relief_coords},
        "slope": {"file": f"{rel_dir}/slope.png", "coordinates": slope_coords},
        "grid": {
            "file": f"{rel_dir}/dem_grid.bin",
            "width": GRID_W,
            "height": GRID_H,
            "bbox": [west, south, east, north],
            "scale": 0.1,
            "nodata": NODATA_I16,
        },
        "stats": stats,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--only", choices=["fabdem", "gedtm30"], default=None)
    args = ap.parse_args()

    reg = load_region(args.region)
    bbox = tuple(float(x) for x in reg["bbox"])
    cop_tif = REPO_ROOT / "data" / "dem" / f"copernicus_glo30_{args.region}.tif"
    if not cop_tif.exists():
        raise SystemExit(f"Missing {cop_tif}")
    with rasterio.open(cop_tif) as src:
        ref_size = (src.width, src.height)

    region_dir = REPO_ROOT / "public" / "data" / "_region"
    terrain_json_path = region_dir / "terrain.json"
    terrain_meta = json.loads(terrain_json_path.read_text(encoding="utf-8"))
    variants = dict(terrain_meta.get("variants") or {})

    # Always keep the Copernicus GLO-30 entry up to date
    variants["copernicus"] = {
        "id": "copernicus",
        "label": "Copernicus GLO-30",
        "shortLabel": "GLO-30",
        "kind": "DSM",
        "resolutionM": 30,
        "license": "Copernicus (open)",
        "description": "30 m Digital Surface Model (includes buildings & tree canopy; TanDEM-X 2011–2015).",
    }

    targets = [args.only] if args.only else ["fabdem", "gedtm30"]
    for vid in targets:
        out_tif = REPO_ROOT / "data" / "dem" / f"{vid}_{args.region}.tif"
        print(f"\n=== {vid.upper()} ===", flush=True)
        if vid == "fabdem":
            fetch_fabdem(bbox, out_tif, ref_size)
            assets = build_variant_assets("fabdem", out_tif, bbox, region_dir / "dem" / "fabdem")
            variants["fabdem"] = {
                "id": "fabdem",
                "label": "FABDEM v1-2",
                "shortLabel": "FABDEM",
                "kind": "DTM",
                "resolutionM": 30,
                "license": "CC BY-NC-SA 4.0",
                "description": "30 m bare-earth DTM: Copernicus GLO-30 with forest canopy and buildings removed via ML (Univ. of Bristol).",
                **assets,
            }
        elif vid == "gedtm30":
            fetch_gedtm30(bbox, out_tif, ref_size)
            assets = build_variant_assets("gedtm30", out_tif, bbox, region_dir / "dem" / "gedtm30")
            variants["gedtm30"] = {
                "id": "gedtm30",
                "label": "GEDTM-30",
                "shortLabel": "GEDTM-30",
                "kind": "DTM",
                "resolutionM": 30,
                "license": "CC BY 4.0",
                "description": "30 m bare-earth ensemble DTM calibrated with ICESat-2 & GEDI lidar (OpenGeoHub / OpenLandMap).",
                **assets,
            }

    terrain_meta["variants"] = variants
    terrain_json_path.write_text(json.dumps(terrain_meta, indent=2) + "\n", encoding="utf-8")
    print(f"\nUpdated {terrain_json_path} with variants: {list(variants.keys())}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
