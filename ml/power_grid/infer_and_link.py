#!/usr/bin/env python3
"""Two-stage guided inference + CV-only geometric corridor linking across Negros Occidental.

Stage 1 (z17): Scans road/industrial/plant corridors with YOLO11m-seg -> simplified yard Polygons.
Stage 2 (z18): Wavefront & corridor scan from substations, plants & dangling OSM lines with YOLO11m -> Tower Points.
Stage 3      : Collinear corridor graph linker -> writes data/power/sources/ml_power_v1.geojson
               and rebuilds public/data/_region/power_grid.geojson.
"""
from __future__ import annotations

import argparse
import collections
import json
import math
import sys
from pathlib import Path
from typing import Any

from shapely import make_valid
from shapely.geometry import Polygon, mapping, shape
from shapely.ops import unary_union

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(REPO_ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "scripts"))

import build_power_grid as bpg  # noqa: E402
from ml.power_grid.corridor_linker import reconstruct_corridors  # noqa: E402
from ml.power_grid.geo_utils import (  # noqa: E402
    WindowSpec,
    bearing_deg,
    global_px_to_lonlat,
    lonlat_to_global_px,
    planar_dist_m,
    step_lonlat,
)
from ml.power_grid.imagery import DEFAULT_TILE_CACHE, ImageryProvider, build_imagery_provider  # noqa: E402

BUILD_ML = REPO_ROOT / "build" / "ml_power"
DEFAULT_OUT_SOURCE = REPO_ROOT / "data" / "power" / "sources" / "ml_power_v1.geojson"
MAJOR_ROADS = {"motorway", "trunk", "primary", "secondary", "tertiary"}


def _resolve_target_bbox(place_slug: str | None, bbox_str: str | None) -> tuple[float, float, float, float]:
    if bbox_str:
        parts = [float(x.strip()) for x in bbox_str.split(",")]
        if len(parts) != 4:
            raise ValueError("--bbox must be 'west,south,east,north'")
        return parts[0], parts[1], parts[2], parts[3]
    if place_slug:
        pjson = REPO_ROOT / "public" / "data" / place_slug / "place.json"
        if not pjson.exists():
            raise FileNotFoundError(f"Unknown place slug {place_slug!r} ({pjson} missing)")
        b = json.loads(pjson.read_text(encoding="utf-8"))["bbox"]
        return float(b[0]), float(b[1]), float(b[2]), float(b[3])
    reg = json.loads((REPO_ROOT / "regions" / "negros-occidental.json").read_text(encoding="utf-8"))
    b = reg["bbox"]
    return float(b[0]), float(b[1]), float(b[2]), float(b[3])


def build_guided_substation_windows(
    bbox: tuple[float, float, float, float],
    *,
    roads_json: Path = REPO_ROOT / "data" / "osm" / "negros-occidental" / "roads.json",
    worldcover_tif: Path = REPO_ROOT / "data" / "landcover" / "worldcover_2021_negros-occidental.tif",
    zoom: int = 17,
    size_px: int = 640,
    stride_px: int = 544,
    corridor_radius_m: float = 1500.0,
) -> list[WindowSpec]:
    """Generate z17 windows within `corridor_radius_m` of major roads, skipping open water & deep forest."""
    west, south, east, north = bbox
    seed_pts: list[tuple[float, float]] = []
    if roads_json.exists():
        rdata = json.loads(roads_json.read_text(encoding="utf-8"))
        for way in rdata.get("elements", []):
            hw = (way.get("tags") or {}).get("highway", "")
            if hw not in MAJOR_ROADS:
                continue
            geom = way.get("geometry") or []
            for pt in geom[::4]:
                lon, lat = float(pt["lon"]), float(pt["lat"])
                if west <= lon <= east and south <= lat <= north:
                    seed_pts.append((lon, lat))

    # Map seeds onto discrete stride_px global Web Mercator grid cells
    cells: set[tuple[int, int]] = set()
    gx_min, gy_north = lonlat_to_global_px(west, north, zoom)
    gx_max, gy_south = lonlat_to_global_px(east, south, zoom)

    if not seed_pts:
        # Fallback if roads.json missing: cover bbox grid
        for ix in range(int(gx_min // stride_px), int(gx_max // stride_px) + 1):
            for iy in range(int(gy_north // stride_px), int(gy_south // stride_px) + 1):
                cells.add((ix, iy))
    else:
        pad_px = int(math.ceil(corridor_radius_m / 1.19))
        for lon, lat in seed_pts:
            gx, gy = lonlat_to_global_px(lon, lat, zoom)
            for ix in range(int((gx - pad_px) // stride_px), int((gx + pad_px) // stride_px) + 1):
                for iy in range(int((gy - pad_px) // stride_px), int((gy + pad_px) // stride_px) + 1):
                    cx = ix * stride_px + 0.5 * size_px
                    cy = iy * stride_px + 0.5 * size_px
                    if gx_min <= cx <= gx_max and gy_north <= cy <= gy_south:
                        cells.add((ix, iy))

    specs: list[WindowSpec] = []
    for ix, iy in sorted(cells):
        clon, clat = global_px_to_lonlat(ix * stride_px + 0.5 * size_px, iy * stride_px + 0.5 * size_px, zoom)
        specs.append(WindowSpec(round(clon, 6), round(clat, 6), zoom=zoom, size_px=size_px))

    # Optional WorldCover land-mask filter: drop pure ocean (80) or 98%+ closed forest (10)
    if worldcover_tif.exists() and specs:
        try:
            import numpy as np
            import rasterio

            kept: list[WindowSpec] = []
            with rasterio.open(worldcover_tif) as src:
                for sp in specs:
                    w, s, e, n = sp.bounds_lonlat()
                    win = rasterio.windows.from_bounds(w, s, e, n, src.transform)
                    arr = src.read(1, window=win)
                    if arr.size == 0:
                        kept.append(sp)
                        continue
                    water_or_nodata = float(np.isin(arr, [0, 80]).mean())
                    forest_frac = float((arr == 10).mean())
                    if water_or_nodata >= 0.92 or forest_frac >= 0.97:
                        continue
                    kept.append(sp)
            specs = kept
        except Exception:
            pass

    return specs


def detect_substations(
    provider: ImageryProvider,
    windows: list[WindowSpec],
    weights_path: Path,
    existing_sub_geoms: list[Any],
    *,
    conf_thresh: float = 0.38,
    min_area_m2: float = 180.0,
    batch_size: int = 32,
) -> list[dict[str, Any]]:
    from ultralytics import YOLO

    model = YOLO(str(weights_path))
    raw_polys: list[tuple[Any, float]] = []

    batch_imgs = []
    batch_specs: list[WindowSpec] = []

    def _flush() -> None:
        if not batch_imgs:
            return
        results = model.predict(batch_imgs, conf=conf_thresh, verbose=False)
        for res, spec in zip(results, batch_specs):
            if res.masks is None or res.boxes is None:
                continue
            confs = res.boxes.conf.cpu().numpy().tolist()
            for xy_px, score in zip(res.masks.xy, confs):
                if len(xy_px) < 3:
                    continue
                ring = [spec.px_to_lonlat(float(px), float(py)) for px, py in xy_px]
                poly = Polygon(ring)
                if not poly.is_valid:
                    poly = make_valid(poly)
                if not poly.is_empty and poly.geom_type in ("Polygon", "MultiPolygon"):
                    raw_polys.append((poly, float(score)))
        batch_imgs.clear()
        batch_specs.clear()

    for sp in windows:
        rgb = provider.fetch_window_rgb(sp)
        if rgb is None:
            continue
        # Ultralytics expects BGR numpy arrays when passed raw arrays, or PIL Images (RGB)
        from PIL import Image

        batch_imgs.append(Image.fromarray(rgb))
        batch_specs.append(sp)
        if len(batch_imgs) >= batch_size:
            _flush()
    _flush()

    if not raw_polys:
        return []

    merged = unary_union([p for p, _ in raw_polys])
    pieces = list(merged.geoms) if hasattr(merged, "geoms") else [merged]
    features: list[dict[str, Any]] = []

    for idx, piece in enumerate(pieces):
        if piece.is_empty or piece.geom_type != "Polygon":
            continue
        c = piece.centroid
        area_m2 = piece.area * (111_320.0 * math.cos(math.radians(c.y))) * 110_570.0
        if area_m2 < min_area_m2:
            continue
        # Skip if overlapping or within ~30m of an already-mapped OSM substation
        if any(piece.distance(eg) < 0.00028 or piece.intersects(eg) for eg in existing_sub_geoms):
            continue
        overlapping_scores = [sc for p, sc in raw_polys if piece.intersects(p)]
        best_score = max(overlapping_scores) if overlapping_scores else conf_thresh
        simp = piece.simplify(0.000022, preserve_topology=True)
        features.append(
            {
                "type": "Feature",
                "geometry": mapping(simp),
                "properties": {
                    "id": f"ml/substation/{idx:04d}",
                    "kind": "substation",
                    "source": "ml_detected",
                    "confidence": "inferred",
                    "ml_score": round(best_score, 3),
                    "notes": f"YOLO11m-seg yard ({round(area_m2)} m²)",
                },
            }
        )
    return features


def detect_towers_wavefront(
    provider: ImageryProvider,
    seed_points: list[tuple[float, float]],
    bbox: tuple[float, float, float, float],
    weights_path: Path,
    *,
    zoom: int = 18,
    size_px: int = 640,
    stride_px: int = 512,
    conf_thresh: float = 0.16,
    max_windows: int = 20_000,
    batch_size: int = 32,
) -> list[dict[str, Any]]:
    from PIL import Image
    from ultralytics import YOLO

    west, south, east, north = bbox
    model = YOLO(str(weights_path))

    visited_cells: set[tuple[int, int]] = set()
    queue: collections.deque[WindowSpec] = collections.deque()

    def _enqueue(lon: float, lat: float) -> None:
        if not (west <= lon <= east and south <= lat <= north):
            return
        gx, gy = lonlat_to_global_px(lon, lat, zoom)
        cell = (int(round(gx / stride_px)), int(round(gy / stride_px)))
        if cell in visited_cells or len(visited_cells) >= max_windows:
            return
        visited_cells.add(cell)
        clon, clat = global_px_to_lonlat(cell[0] * stride_px, cell[1] * stride_px, zoom)
        queue.append(WindowSpec(round(clon, 6), round(clat, 6), zoom=zoom, size_px=size_px))

    for slon, slat in seed_points:
        _enqueue(slon, slat)
        for hdg in range(0, 360, 60):
            nlon, nlat = step_lonlat(slon, slat, float(hdg), 280.0)
            _enqueue(nlon, nlat)

    raw_dets: list[dict[str, Any]] = []
    known_strong: list[tuple[float, float]] = []

    while queue:
        batch_specs: list[WindowSpec] = []
        batch_imgs = []
        while queue and len(batch_imgs) < batch_size:
            sp = queue.popleft()
            rgb = provider.fetch_window_rgb(sp)
            if rgb is not None:
                batch_specs.append(sp)
                batch_imgs.append(Image.fromarray(rgb))
        if not batch_imgs:
            continue

        results = model.predict(batch_imgs, conf=conf_thresh, verbose=False)
        for res, spec in zip(results, batch_specs):
            if res.boxes is None or len(res.boxes) == 0:
                continue
            xyxy = res.boxes.xyxy.cpu().numpy()
            confs = res.boxes.conf.cpu().numpy()
            for (x0, y0, x1, y1), score in zip(xyxy, confs):
                cx = 0.5 * (float(x0) + float(x1))
                cy = 0.5 * (float(y0) + float(y1))
                dlon, dlat = spec.px_to_lonlat(cx, cy)
                sc = float(score)
                raw_dets.append({"lon": dlon, "lat": dlat, "conf": sc})
                if sc >= 0.32:
                    # Wavefront step: project outward along bearing from nearby strong tower, or 6-way ring
                    neighbors = [
                        (plon, plat)
                        for plon, plat in known_strong[-200:]
                        if 75.0 <= planar_dist_m(plon, plat, dlon, dlat) <= 550.0
                    ]
                    if neighbors:
                        for plon, plat in neighbors[-3:]:
                            hdg = bearing_deg(plon, plat, dlon, dlat)
                            for delta in (-15.0, 0.0, 15.0):
                                flon, flat = step_lonlat(dlon, dlat, (hdg + delta) % 360.0, 320.0)
                                _enqueue(flon, flat)
                    else:
                        for hdg in range(0, 360, 60):
                            flon, flat = step_lonlat(dlon, dlat, float(hdg), 310.0)
                            _enqueue(flon, flat)
                    known_strong.append((dlon, dlat))

    print(f"Wavefront scanned {len(visited_cells):,} z{zoom} windows -> {len(raw_dets):,} raw tower detections")
    return raw_dets


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--xyz-url", type=str, default=None)
    ap.add_argument("--xyz-dir", type=Path, default=None)
    ap.add_argument("--geotiff", type=Path, nargs="*", default=None)
    ap.add_argument("--cache-dir", type=Path, default=DEFAULT_TILE_CACHE)
    ap.add_argument("--place", type=str, default=None, help="Optional single LGU slug (e.g. bacolod) for fast pilot")
    ap.add_argument("--bbox", type=str, default=None, help="Optional 'west,south,east,north'")
    ap.add_argument("--substation-weights", type=Path, default=BUILD_ML / "substations_best.pt")
    ap.add_argument("--tower-weights", type=Path, default=BUILD_ML / "towers_best.pt")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT_SOURCE)
    ap.add_argument("--max-rps", type=float, default=12.0)
    ap.add_argument("--max-tower-windows", type=int, default=20_000)
    args = ap.parse_args()

    bbox = _resolve_target_bbox(args.place, args.bbox)
    provider = build_imagery_provider(
        xyz_url=args.xyz_url,
        xyz_dir=args.xyz_dir,
        geotiffs=args.geotiff,
        cache_dir=args.cache_dir,
        max_rps=args.max_rps,
    )

    served_path = REPO_ROOT / "public" / "data" / "_region" / "power_grid.geojson"
    served_fc = (
        json.loads(served_path.read_text(encoding="utf-8"))
        if served_path.exists()
        else {"features": []}
    )

    osm_towers: list[dict[str, Any]] = []
    osm_sub_geoms: list[Any] = []
    anchor_subs: list[dict[str, Any]] = []
    seed_points: list[tuple[float, float]] = []
    osm_edges: set[tuple[str, str]] = set()

    for feat in served_fc.get("features", []):
        props = feat.get("properties") or {}
        if props.get("marker_only") or props.get("source") == "ml_detected":
            continue
        geom = shape(feat["geometry"])
        kind = props.get("kind")
        if kind == "tower" and geom.geom_type == "Point":
            osm_towers.append({"id": props["id"], "lon": geom.x, "lat": geom.y})
        elif kind == "substation":
            osm_sub_geoms.append(geom)
            c = geom.centroid
            anchor_subs.append({"id": props["id"], "lon": c.x, "lat": c.y})
            seed_points.append((c.x, c.y))
        elif kind == "plant":
            c = geom.centroid
            seed_points.append((c.x, c.y))
        elif kind == "line" and geom.geom_type == "LineString":
            coords = list(geom.coords)
            if coords:
                seed_points.append((coords[0][0], coords[0][1]))
                seed_points.append((coords[-1][0], coords[-1][1]))

    new_substations: list[dict[str, Any]] = []
    if args.substation_weights.exists():
        sub_windows = build_guided_substation_windows(bbox)
        print(f"Stage 1: scanning {len(sub_windows):,} guided z17 windows for substations...")
        new_substations = detect_substations(provider, sub_windows, args.substation_weights, osm_sub_geoms)
        print(f"Detected {len(new_substations):,} candidate new substations")
        for sf in new_substations:
            c = shape(sf["geometry"]).centroid
            anchor_subs.append({"id": sf["properties"]["id"], "lon": c.x, "lat": c.y})
            seed_points.append((c.x, c.y))
    else:
        print(f"Substation checkpoint not found at {args.substation_weights}; skipping Stage 1")

    linked = {"towers": [], "lines": []}
    if args.tower_weights.exists():
        print(f"Stage 2: running z18 wavefront tower scan from {len(seed_points):,} seeds...")
        raw_tower_dets = detect_towers_wavefront(
            provider,
            seed_points,
            bbox,
            args.tower_weights,
            max_windows=args.max_tower_windows,
        )
        linked = reconstruct_corridors(
            raw_tower_dets,
            existing_osm_towers=osm_towers,
            anchor_substations=anchor_subs,
            existing_osm_edges=osm_edges,
        )
        print(
            f"Stage 3: reconstructed {len(linked['lines']):,} CV tower corridors and "
            f"{len(linked['towers']):,} supported towers"
        )
    else:
        print(f"Tower checkpoint not found at {args.tower_weights}; skipping Stage 2")

    out_features = [*new_substations, *linked["lines"], *linked["towers"]]
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps({"type": "FeatureCollection", "features": out_features}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {len(out_features):,} ML features -> {args.out}")

    bpg.build_power_grid(
        osm_power_path=REPO_ROOT / "data" / "osm" / "negros-occidental" / "power.json",
        sources_dir=REPO_ROOT / "data" / "power" / "sources",
        overrides_dir=REPO_ROOT / "overrides",
        out_path=REPO_ROOT / "public" / "data" / "_region" / "power_grid.geojson",
        meta_out_path=REPO_ROOT / "public" / "data" / "_region" / "power_grid_meta.json",
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
