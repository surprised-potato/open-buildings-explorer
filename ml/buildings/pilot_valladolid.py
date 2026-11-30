"""Pilot: Auto-detect missing buildings and split large Overture building blobs in Valladolid.

Reuses `ml.power_grid.imagery.XyzTileProvider` (Esri World Imagery by default) and
Ultralytics SAM 2.1 (`sam2.1_t.pt`) to:
  1. Split large baseline building blobs (>= min_blob_m2) when 2+ distinct roof masks
     are detected inside the footprint, partitioning the original polygon cleanly.
  2. Scan a grid around Valladolid Town Centre for missing building footprints not in
     the Overture baseline.

Usage:
    .venv/bin/python -m ml.buildings.pilot_valladolid --max-blobs 25 --scan-grid 3
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path
from typing import Any

import cv2
import duckdb
import numpy as np
from scipy.ndimage import distance_transform_edt
from shapely import STRtree
from shapely.geometry import Polygon, mapping, shape
from shapely.ops import unary_union
from ultralytics import SAM

from ml.power_grid.geo_utils import WindowSpec, meters_per_pixel
from ml.power_grid.imagery import XyzTileProvider

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PARQUET = REPO_ROOT / "data" / "overture" / "negros-occidental" / "buildings-building.parquet"
DEFAULT_PLACE_JSON = REPO_ROOT / "public" / "data" / "valladolid" / "place.json"
DEFAULT_WEIGHTS = REPO_ROOT / "ml" / "buildings" / "weights" / "sam2.1_t.pt"
DEFAULT_OUT_DIR = REPO_ROOT / "data" / "buildings" / "ml" / "valladolid"
DEFAULT_TILE_CACHE = REPO_ROOT / "data" / "buildings" / "ml" / "tile_cache"
DEFAULT_ESRI_URL = (
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
)


def load_place(place_json: Path) -> dict[str, Any]:
    with place_json.open("r", encoding="utf-8") as f:
        return json.load(f)


def load_baseline_buildings(
    parquet_path: Path,
    bbox: list[float],
) -> list[dict[str, Any]]:
    """Load Overture buildings inside [west, south, east, north] with geodesic area (m²)."""
    west, south, east, north = bbox
    con = duckdb.connect()
    con.execute("INSTALL spatial; LOAD spatial; SET geometry_always_xy = true;")
    rows = con.execute(
        """
        SELECT
          id,
          subtype,
          class,
          ST_Area_Spheroid(geometry) AS area_m2,
          ST_AsGeoJSON(geometry) AS geom_json,
          ST_X(ST_Centroid(geometry)) AS cx,
          ST_Y(ST_Centroid(geometry)) AS cy
        FROM read_parquet(?)
        WHERE bbox.xmin >= ? AND bbox.xmax <= ?
          AND bbox.ymin >= ? AND bbox.ymax <= ?
        """,
        [str(parquet_path), west, east, south, north],
    ).fetchall()
    out: list[dict[str, Any]] = []
    for bid, subtype, bclass, area_m2, geom_json, cx, cy in rows:
        geom = shape(json.loads(geom_json))
        if geom.is_empty or not geom.is_valid:
            geom = geom.buffer(0)
        if geom.is_empty:
            continue
        out.append(
            {
                "id": str(bid),
                "subtype": subtype,
                "class": bclass,
                "area_m2": float(area_m2),
                "geom": geom,
                "cx": float(cx),
                "cy": float(cy),
            }
        )
    return out


def polygon_to_px_mask(geom: Any, spec: WindowSpec) -> np.ndarray:
    """Rasterize a Shapely Polygon/MultiPolygon into a uint8 (H, W) binary mask."""
    mask = np.zeros((spec.size_px, spec.size_px), dtype=np.uint8)
    polys = [geom] if geom.geom_type == "Polygon" else list(getattr(geom, "geoms", []))
    for poly in polys:
        if poly.is_empty:
            continue
        ext = np.array([spec.lonlat_to_px(x, y) for x, y in poly.exterior.coords], dtype=np.int32)
        if len(ext) >= 3:
            cv2.fillPoly(mask, [ext], 1)
        for interior in poly.interiors:
            hole = np.array([spec.lonlat_to_px(x, y) for x, y in interior.coords], dtype=np.int32)
            if len(hole) >= 3:
                cv2.fillPoly(mask, [hole], 0)
    return mask


def px_mask_to_polygon(mask: np.ndarray, spec: WindowSpec, simplify_px: float = 1.5) -> Polygon | None:
    """Vectorize a binary pixel mask into a simplified WGS84 Shapely Polygon."""
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    polys: list[Polygon] = []
    for cnt in contours:
        if len(cnt) < 3 or cv2.contourArea(cnt) < 9.0:
            continue
        pts = cnt.reshape(-1, 2)
        lonlats = [spec.px_to_lonlat(float(px), float(py)) for px, py in pts]
        if len(lonlats) < 3:
            continue
        lonlats.append(lonlats[0])
        p = Polygon(lonlats)
        if not p.is_valid:
            p = p.buffer(0)
        if not p.is_empty and p.area > 0:
            polys.append(p)
    if not polys:
        return None
    best = max(polys, key=lambda g: g.area) if len(polys) > 1 else polys[0]
    if simplify_px > 0:
        mpp = meters_per_pixel(spec.center_lat, spec.zoom)
        deg_tol = (simplify_px * mpp) / 111_320.0
        best = best.simplify(deg_tol, preserve_topology=True)
    if best.geom_type == "MultiPolygon":
        best = max(best.geoms, key=lambda g: g.area)
    return best if isinstance(best, Polygon) and not best.is_empty else None


def deg_area_to_m2(geom: Any, lat: float) -> float:
    """Fast planar approximation of Shapely WGS84 polygon area in m²."""
    m_per_deg_lat = 110_570.0
    m_per_deg_lon = 111_320.0 * math.cos(math.radians(lat))
    return float(geom.area) * m_per_deg_lat * m_per_deg_lon


def choose_zoom_for_geom(geom: Any, size_px: int = 640, padding: float = 1.6, max_zoom: int = 18) -> int:
    """Pick highest available zoom (up to max_zoom) where the building fits in `size_px`."""
    minx, miny, maxx, maxy = geom.bounds
    mid_lat = 0.5 * (miny + maxy)
    w_m = (maxx - minx) * 111_320.0 * math.cos(math.radians(mid_lat))
    h_m = (maxy - miny) * 110_570.0
    span_m = max(w_m, h_m) * padding
    for z in range(max_zoom, 15, -1):
        if span_m <= size_px * meters_per_pixel(mid_lat, z):
            return z
    return 16


def extract_sam_masks(model: SAM, rgb: np.ndarray, points: list[list[float]] | None = None) -> list[np.ndarray]:
    """Run SAM 2.1 either in automatic mode or with a list of individual [x, y] point prompts."""
    if points is None:
        results = model.predict(rgb, verbose=False)
    else:
        batched_pts = [[[float(x), float(y)]] for x, y in points]
        batched_lbls = [[1] for _ in points]
        results = model.predict(rgb, points=batched_pts, labels=batched_lbls, verbose=False)
    if not results or results[0].masks is None:
        return []
    data = results[0].masks.data.cpu().numpy()
    return [(m > 0.5).astype(np.uint8) for m in data]


def deduplicate_masks(masks: list[np.ndarray], iou_thresh: float = 0.45) -> list[np.ndarray]:
    """Keep non-redundant masks sorted by area descending."""
    ordered = sorted(masks, key=lambda m: int(m.sum()), reverse=True)
    kept: list[np.ndarray] = []
    for m in ordered:
        m_bool = m > 0
        m_area = int(m_bool.sum())
        if m_area == 0:
            continue
        redundant = False
        for k in kept:
            inter = int(np.logical_and(m_bool, k > 0).sum())
            union = int(np.logical_or(m_bool, k > 0).sum())
            if union > 0 and (inter / union) >= iou_thresh:
                redundant = True
                break
            if inter / m_area >= 0.75:
                redundant = True
                break
        if not redundant:
            kept.append(m.astype(np.uint8))
    return kept


def split_blob_with_sam(
    model: SAM,
    provider: XyzTileProvider,
    blob: dict[str, Any],
    min_part_m2: float = 18.0,
    max_zoom: int = 18,
) -> tuple[list[dict[str, Any]], dict[str, Any]] | None:
    """Detect distinct roofs inside a large baseline building and partition its footprint."""
    geom = blob["geom"]
    zoom = choose_zoom_for_geom(geom, size_px=640, padding=1.5, max_zoom=max_zoom)
    spec = WindowSpec(center_lon=blob["cx"], center_lat=blob["cy"], zoom=zoom, size_px=640)
    rgb = provider.fetch_window_rgb(spec)
    if rgb is None and zoom > 17:
        zoom = 17
        spec = WindowSpec(center_lon=blob["cx"], center_lat=blob["cy"], zoom=zoom, size_px=640)
        rgb = provider.fetch_window_rgb(spec)
    if rgb is None:
        return None

    parent_mask = polygon_to_px_mask(geom, spec)
    parent_px = int(parent_mask.sum())
    if parent_px < 40:
        return None

    mpp = meters_per_pixel(blob["cy"], zoom)
    px_area_m2 = mpp * mpp

    # Sample an interior grid of points (~7 m spacing) inside the baseline polygon
    ys, xs = np.where(parent_mask > 0)
    step_px = max(10, int(round(7.0 / mpp)))
    grid_pts: list[list[float]] = []
    for gy in range(int(ys.min()), int(ys.max()) + 1, step_px):
        for gx in range(int(xs.min()), int(xs.max()) + 1, step_px):
            if parent_mask[gy, gx] > 0:
                grid_pts.append([float(gx), float(gy)])
    if len(grid_pts) > 36:
        stride = max(1, len(grid_pts) // 36)
        grid_pts = grid_pts[::stride][:36]

    raw_masks = extract_sam_masks(model, rgb)
    if grid_pts:
        raw_masks.extend(extract_sam_masks(model, rgb, points=grid_pts))

    # Keep only masks that predominantly lie inside the parent blob and represent a real roof
    inside_masks: list[np.ndarray] = []
    for m in raw_masks:
        m_area = int(m.sum())
        if m_area == 0:
            continue
        inter = np.logical_and(m > 0, parent_mask > 0)
        inter_px = int(inter.sum())
        if inter_px * px_area_m2 < min_part_m2:
            continue
        # Reject huge background masks that spill far outside the building
        if inter_px / m_area < 0.50:
            continue
        # Reject single-blob masks that cover almost the entire parent without splitting
        if inter_px / parent_px > 0.88:
            continue
        inside_masks.append(inter.astype(np.uint8))

    seeds = deduplicate_masks(inside_masks, iou_thresh=0.45)
    if len(seeds) < 2:
        return None

    # Require combined seeds to cover at least 25% of the parent blob
    combined = np.zeros_like(parent_mask, dtype=bool)
    for s in seeds:
        combined |= s > 0
    if int(combined.sum()) / parent_px < 0.25:
        return None

    # Partition 100% of parent_mask pixels to the nearest seed (zero gaps, zero overlaps)
    seed_dists = np.stack([distance_transform_edt(s == 0) for s in seeds], axis=0)
    nearest_idx = np.argmin(seed_dists, axis=0)

    children: list[dict[str, Any]] = []
    for idx in range(len(seeds)):
        part_mask = ((nearest_idx == idx) & (parent_mask > 0)).astype(np.uint8)
        if int(part_mask.sum()) * px_area_m2 < min_part_m2:
            continue
        poly = px_mask_to_polygon(part_mask, spec, simplify_px=1.2)
        if poly is None:
            continue
        clipped = poly.intersection(geom)
        if clipped.is_empty:
            continue
        if clipped.geom_type == "MultiPolygon":
            clipped = max(clipped.geoms, key=lambda g: g.area)
        if clipped.geom_type != "Polygon":
            continue
        part_m2 = deg_area_to_m2(clipped, blob["cy"])
        if part_m2 < min_part_m2:
            continue
        children.append(
            {
                "type": "Feature",
                "geometry": mapping(clipped),
                "properties": {
                    "parent_id": blob["id"],
                    "part_index": len(children) + 1,
                    "parent_area_m2": round(blob["area_m2"], 1),
                    "area_m2": round(part_m2, 1),
                    "confidence": "inferred",
                    "source": "sam2.1_t_split",
                },
            }
        )

    if len(children) < 2:
        return None

    for ch in children:
        ch["properties"]["part_count"] = len(children)

    parent_feat = {
        "type": "Feature",
        "geometry": mapping(geom),
        "properties": {
            "id": blob["id"],
            "area_m2": round(blob["area_m2"], 1),
            "detected_parts": len(children),
            "subtype": blob.get("subtype"),
            "class": blob.get("class"),
        },
    }
    return children, parent_feat


def scan_missing_buildings(
    model: SAM,
    provider: XyzTileProvider,
    center: list[float],
    baseline_geoms: list[Any],
    grid_n: int = 3,
    zoom: int = 18,
) -> list[dict[str, Any]]:
    """Scan an N x N grid of z18 chips around `center` for buildings missing from Overture."""
    tree = STRtree(baseline_geoms)
    c_lon, c_lat = center
    mpp = meters_per_pixel(c_lat, zoom)
    step_m = 640 * mpp * 0.85  # 15% overlap between adjacent chips
    d_lon = step_m / (111_320.0 * math.cos(math.radians(c_lat)))
    d_lat = step_m / 110_570.0
    half = (grid_n - 1) / 2.0

    candidates: list[tuple[Polygon, float, float, float]] = []
    for iy in range(grid_n):
        for ix in range(grid_n):
            lon = c_lon + (ix - half) * d_lon
            lat = c_lat + (iy - half) * d_lat
            spec = WindowSpec(center_lon=lon, center_lat=lat, zoom=zoom, size_px=640)
            rgb = provider.fetch_window_rgb(spec)
            if rgb is None:
                continue
            for m in extract_sam_masks(model, rgb):
                poly = px_mask_to_polygon(m, spec, simplify_px=1.5)
                if poly is None:
                    continue
                area_m2 = deg_area_to_m2(poly, lat)
                if area_m2 < 20.0 or area_m2 > 1500.0:
                    continue
                hull_area = poly.convex_hull.area
                mrr_area = poly.minimum_rotated_rectangle.area
                solidity = poly.area / hull_area if hull_area > 0 else 0.0
                rectangularity = poly.area / mrr_area if mrr_area > 0 else 0.0
                if solidity < 0.72 or rectangularity < 0.58:
                    continue
                # Check overlap against baseline Overture buildings
                overlaps_baseline = False
                for hit_idx in tree.query(poly):
                    base_g = baseline_geoms[hit_idx]
                    inter_a = poly.intersection(base_g).area
                    if inter_a <= 0:
                        continue
                    union_a = poly.area + base_g.area - inter_a
                    if (inter_a / union_a) >= 0.15 or (inter_a / poly.area) >= 0.25:
                        overlaps_baseline = True
                        break
                if not overlaps_baseline:
                    candidates.append((poly, area_m2, solidity, rectangularity))

    # Deduplicate overlapping detections across chip borders
    candidates.sort(key=lambda c: c[1], reverse=True)
    kept: list[tuple[Polygon, float, float, float]] = []
    for cand in candidates:
        poly = cand[0]
        if any(poly.intersects(k[0]) and poly.intersection(k[0]).area / min(poly.area, k[0].area) > 0.35 for k in kept):
            continue
        kept.append(cand)

    return [
        {
            "type": "Feature",
            "geometry": mapping(poly),
            "properties": {
                "area_m2": round(area_m2, 1),
                "solidity": round(solidity, 3),
                "rectangularity": round(rectangularity, 3),
                "confidence": "inferred",
                "source": "sam2.1_t_scan",
            },
        }
        for poly, area_m2, solidity, rectangularity in kept
    ]


def write_geojson(path: Path, features: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f)


def main() -> None:
    parser = argparse.ArgumentParser(description="Valladolid SAM 2.1 building detection & split pilot")
    parser.add_argument("--min-blob-m2", type=float, default=250.0)
    parser.add_argument("--max-blob-m2", type=float, default=2500.0)
    parser.add_argument("--max-blobs", type=int, default=25)
    parser.add_argument("--max-zoom", type=int, default=18)
    parser.add_argument("--scan-grid", type=int, default=3)
    parser.add_argument("--xyz-url", type=str, default=DEFAULT_ESRI_URL)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    args = parser.parse_args()

    t0 = time.time()
    place = load_place(DEFAULT_PLACE_JSON)
    print(f"Loading Overture baseline buildings for {place['name']}...")
    buildings = load_baseline_buildings(DEFAULT_PARQUET, place["bbox"])
    print(f"Loaded {len(buildings)} baseline buildings in {time.time() - t0:.1f}s")

    blobs = sorted(
        [b for b in buildings if args.min_blob_m2 <= b["area_m2"] <= args.max_blob_m2],
        key=lambda b: b["area_m2"],
        reverse=True,
    )[: args.max_blobs]
    print(
        f"Selected top {len(blobs)} blobs ({args.min_blob_m2:.0f}–{args.max_blob_m2:.0f} m²) for split detection"
    )

    provider = XyzTileProvider(args.xyz_url, cache_dir=DEFAULT_TILE_CACHE, max_rps=8.0)
    model = SAM(str(DEFAULT_WEIGHTS))

    split_children: list[dict[str, Any]] = []
    split_parents: list[dict[str, Any]] = []
    t_split = time.time()
    for i, blob in enumerate(blobs, 1):
        res = split_blob_with_sam(model, provider, blob, max_zoom=args.max_zoom)
        if res is not None:
            children, parent_feat = res
            split_children.extend(children)
            split_parents.append(parent_feat)
            print(
                f"  [{i}/{len(blobs)}] SPLIT {blob['id'][:12]}... ({blob['area_m2']:.0f} m²) -> {len(children)} parts"
            )
        else:
            print(f"  [{i}/{len(blobs)}] keep  {blob['id'][:12]}... ({blob['area_m2']:.0f} m²)")

    t_scan = time.time()
    print(f"Scanning {args.scan_grid}x{args.scan_grid} z18 grid around Valladolid Town Centre...")
    missing = scan_missing_buildings(
        model,
        provider,
        place["homeView"]["center"],
        [b["geom"] for b in buildings],
        grid_n=args.scan_grid,
    )
    print(f"Found {len(missing)} missing building candidates in {time.time() - t_scan:.1f}s")

    write_geojson(args.out_dir / "splits_parents.geojson", split_parents)
    write_geojson(args.out_dir / "splits_children.geojson", split_children)
    write_geojson(args.out_dir / "missing_buildings.geojson", missing)

    summary = {
        "place": place["slug"],
        "baseline_buildings": len(buildings),
        "blobs_inspected": len(blobs),
        "blobs_split": len(split_parents),
        "split_parts_emitted": len(split_children),
        "missing_buildings_emitted": len(missing),
        "elapsed_s": round(time.time() - t0, 1),
        "split_examples": [
            {
                "id": p["properties"]["id"],
                "area_m2": p["properties"]["area_m2"],
                "detected_parts": p["properties"]["detected_parts"],
            }
            for p in split_parents[:10]
        ],
    }
    with (args.out_dir / "summary.json").open("w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print("Done:", json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
