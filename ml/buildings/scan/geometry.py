"""Tiling a barangay into imagery windows and turning model masks back into footprints.

Everything between fetching and comparing happens in *global Web Mercator pixel* coordinates at the
scan zoom ("gpx"): planar, conformal, and the same grid the tiles come on. Footprints go back to WGS84
only at the end.
"""
from __future__ import annotations

import math
from typing import Iterable

import cv2
import numpy as np
import shapely
from shapely.geometry import Polygon, box
from shapely.ops import unary_union

from ml.power_grid.geo_utils import TILE_SIZE, WindowSpec, meters_per_pixel


def target_zoom(target_mpp: float, lat: float, max_zoom: int, min_zoom: int = 15) -> int:
    """Lowest zoom whose pixels are at least as fine as the model wants (5% slack), capped at `max_zoom`."""
    for z in range(min_zoom, max_zoom + 1):
        if meters_per_pixel(lat, z) <= target_mpp * 1.05:
            return z
    return max_zoom


def _lonlat_to_gpx_arr(coords: np.ndarray, zoom: int) -> np.ndarray:
    scale = TILE_SIZE * (2**zoom)
    lon = coords[:, 0]
    lat = np.clip(coords[:, 1], -85.05112878, 85.05112878)
    x = (lon + 180.0) / 360.0 * scale
    s = np.sin(np.radians(lat))
    y = (0.5 - np.log((1.0 + s) / (1.0 - s)) / (4.0 * math.pi)) * scale
    return np.column_stack([x, y])


def _gpx_to_lonlat_arr(coords: np.ndarray, zoom: int) -> np.ndarray:
    scale = TILE_SIZE * (2**zoom)
    lon = coords[:, 0] / scale * 360.0 - 180.0
    n = math.pi - 2.0 * math.pi * coords[:, 1] / scale
    lat = np.degrees(np.arctan(np.sinh(n)))
    return np.column_stack([lon, lat])


def to_gpx(geom, zoom: int):
    return shapely.transform(geom, lambda c: _lonlat_to_gpx_arr(c, zoom))


def to_lonlat(geom, zoom: int):
    return shapely.transform(geom, lambda c: _gpx_to_lonlat_arr(c, zoom))


def plan_tiles(poly_gpx, src_px: int, overlap_px: int) -> list[tuple[int, int]]:
    """Top-left corners (gpx) of `src_px` square windows, stepping `src_px - overlap_px`, that touch the polygon."""
    step = max(1, src_px - overlap_px)
    minx, miny, maxx, maxy = poly_gpx.bounds
    shapely.prepare(poly_gpx)
    x0 = int(math.floor(minx)) - overlap_px // 2
    y0 = int(math.floor(miny)) - overlap_px // 2
    out: list[tuple[int, int]] = []
    gy = y0
    while gy < maxy:
        gx = x0
        while gx < maxx:
            if poly_gpx.intersects(box(gx, gy, gx + src_px, gy + src_px)):
                out.append((gx, gy))
            gx += step
        gy += step
    return out


def window_for(gx0: int, gy0: int, src_px: int, zoom: int) -> WindowSpec:
    """The WindowSpec whose top-left global pixel is exactly (gx0, gy0). `src_px` must be even."""
    half = src_px // 2
    lon, lat = _gpx_to_lonlat_arr(np.array([[gx0 + half, gy0 + half]], dtype=np.float64), zoom)[0]
    spec = WindowSpec(center_lon=float(lon), center_lat=float(lat), zoom=zoom, size_px=src_px)
    return spec


def mask_to_polygons(
    mask: np.ndarray, gx0: float, gy0: float, scale: float, min_px: float = 4.0
) -> list[Polygon]:
    """Outer contours of a binary model-resolution mask, placed in gpx.

    `scale` is source pixels per mask pixel (the window was resized to the model's tile size).
    """
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    out: list[Polygon] = []
    for cnt in contours:
        if len(cnt) < 3 or cv2.contourArea(cnt) < min_px:
            continue
        pts = cnt.reshape(-1, 2).astype(np.float64)
        pts = (pts + 0.5) * scale
        pts[:, 0] += gx0
        pts[:, 1] += gy0
        poly = Polygon(pts)
        if not poly.is_valid:
            poly = poly.buffer(0)
        out.extend(explode(poly))
    return out


def explode(geom) -> list[Polygon]:
    if geom is None or geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    return [g for g in getattr(geom, "geoms", []) if g.geom_type == "Polygon" and not g.is_empty]


def merge_polygons(polys: Iterable[Polygon], simplify_px: float = 1.0) -> list[Polygon]:
    """Union per-tile pieces so a roof seen by two overlapping windows (or cut by a seam) becomes one."""
    polys = list(polys)
    if not polys:
        return []
    merged = explode(unary_union(polys))
    if simplify_px > 0:
        merged = [p.simplify(simplify_px, preserve_topology=True) for p in merged]
    return [p for p in merged if not p.is_empty and p.area > 0]


def area_m2(poly_gpx, lat: float, zoom: int) -> float:
    mpp = meters_per_pixel(lat, zoom)
    return float(poly_gpx.area) * mpp * mpp
