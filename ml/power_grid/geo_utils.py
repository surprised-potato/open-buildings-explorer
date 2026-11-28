"""Web Mercator window geometry, planar geodesy, and geographic holdout split helpers."""
from __future__ import annotations

import math
from dataclasses import dataclass

EARTH_RADIUS_M = 6_378_137.0
TILE_SIZE = 256


def assign_ph_split(lon: float, lat: float) -> str:
    """Assign a Philippine coordinate to disjoint train / val / test geographic splits.

    - test: Negros Island holdout (122.70..123.60 E, 9.00..11.10 N) — zero leakage!
    - val : Panay/Guimaras or Cebu (closest Visayas climate & terrain match)
    - train: Luzon, Mindanao, Samar/Leyte, Bohol, Palawan, Mindoro, etc.
    """
    if 122.70 <= lon <= 123.60 and 9.00 <= lat <= 11.10:
        return "test"
    if (121.80 <= lon < 122.70 and 10.35 <= lat <= 12.05) or (
        123.60 < lon <= 124.15 and 9.40 <= lat <= 11.35
    ):
        return "val"
    return "train"


def lonlat_to_global_px(lon: float, lat: float, zoom: int) -> tuple[float, float]:
    """Convert WGS84 (lon, lat) to global Web Mercator pixel coordinates at `zoom`."""
    scale = TILE_SIZE * (2**zoom)
    x = (lon + 180.0) / 360.0 * scale
    lat_clamped = max(-85.05112878, min(85.05112878, lat))
    sin_lat = math.sin(math.radians(lat_clamped))
    y = (0.5 - math.log((1.0 + sin_lat) / (1.0 - sin_lat)) / (4.0 * math.pi)) * scale
    return x, y


def global_px_to_lonlat(gx: float, gy: float, zoom: int) -> tuple[float, float]:
    """Convert global Web Mercator pixel coordinates at `zoom` back to WGS84 (lon, lat)."""
    scale = TILE_SIZE * (2**zoom)
    lon = (gx / scale) * 360.0 - 180.0
    n = math.pi - (2.0 * math.pi * gy) / scale
    lat = math.degrees(math.atan(math.sinh(n)))
    return lon, lat


def lonlat_to_tile(lon: float, lat: float, zoom: int) -> tuple[int, int]:
    gx, gy = lonlat_to_global_px(lon, lat, zoom)
    n = 2**zoom
    tx = max(0, min(n - 1, int(math.floor(gx / TILE_SIZE))))
    ty = max(0, min(n - 1, int(math.floor(gy / TILE_SIZE))))
    return tx, ty


def tile_bounds_lonlat(tx: int, ty: int, zoom: int) -> tuple[float, float, float, float]:
    west, north = global_px_to_lonlat(tx * TILE_SIZE, ty * TILE_SIZE, zoom)
    east, south = global_px_to_lonlat((tx + 1) * TILE_SIZE, (ty + 1) * TILE_SIZE, zoom)
    return west, south, east, north


def meters_per_pixel(lat: float, zoom: int) -> float:
    return (math.cos(math.radians(lat)) * 2.0 * math.pi * EARTH_RADIUS_M) / (TILE_SIZE * (2**zoom))


def planar_delta_m(lon1: float, lat1: float, lon2: float, lat2: float) -> tuple[float, float]:
    """Return (dx_east_m, dy_north_m) from (lon1, lat1) to (lon2, lat2)."""
    mid_lat = 0.5 * (lat1 + lat2)
    dx = (lon2 - lon1) * 111_320.0 * math.cos(math.radians(mid_lat))
    dy = (lat2 - lat1) * 110_570.0
    return dx, dy


def planar_dist_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    dx, dy = planar_delta_m(lon1, lat1, lon2, lat2)
    return math.hypot(dx, dy)


def bearing_deg(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Compass bearing in [0, 360) degrees clockwise from north."""
    dx, dy = planar_delta_m(lon1, lat1, lon2, lat2)
    return math.degrees(math.atan2(dx, dy)) % 360.0


def turn_angle_deg(bearing_in: float, bearing_out: float) -> float:
    """Smallest unsigned deflection angle in [0, 180] degrees between two bearings."""
    diff = abs((bearing_out - bearing_in + 180.0) % 360.0 - 180.0)
    return diff


def step_lonlat(lon: float, lat: float, heading_deg: float, dist_m: float) -> tuple[float, float]:
    """Move `dist_m` meters along `heading_deg` clockwise from north."""
    rad = math.radians(heading_deg)
    dx = dist_m * math.sin(rad)
    dy = dist_m * math.cos(rad)
    dlon = dx / (111_320.0 * math.cos(math.radians(lat)))
    dlat = dy / 110_570.0
    return lon + dlon, lat + dlat


@dataclass(frozen=True)
class WindowSpec:
    """A square `size_px x size_px` Web Mercator imagery chip centered on `(center_lon, center_lat)`."""

    center_lon: float
    center_lat: float
    zoom: int
    size_px: int = 640

    @property
    def origin_global_px(self) -> tuple[float, float]:
        cx, cy = lonlat_to_global_px(self.center_lon, self.center_lat, self.zoom)
        half = 0.5 * self.size_px
        return round(cx - half), round(cy - half)

    def lonlat_to_px(self, lon: float, lat: float) -> tuple[float, float]:
        ox, oy = self.origin_global_px
        gx, gy = lonlat_to_global_px(lon, lat, self.zoom)
        return gx - ox, gy - oy

    def px_to_lonlat(self, px: float, py: float) -> tuple[float, float]:
        ox, oy = self.origin_global_px
        return global_px_to_lonlat(ox + px, oy + py, self.zoom)

    def bounds_lonlat(self) -> tuple[float, float, float, float]:
        west, north = self.px_to_lonlat(0.0, 0.0)
        east, south = self.px_to_lonlat(float(self.size_px), float(self.size_px))
        return west, south, east, north

    def meters_per_px(self) -> float:
        return meters_per_pixel(self.center_lat, self.zoom)

    def yolo_bbox_around(self, lon: float, lat: float, box_size_m: float) -> tuple[float, float, float, float] | None:
        """Return normalized YOLO `(cx, cy, w, h)` in `[0, 1]` for a `box_size_m` square around `(lon, lat)`."""
        px, py = self.lonlat_to_px(lon, lat)
        mpp = self.meters_per_px()
        box_px = box_size_m / mpp
        half = 0.5 * box_px
        x0 = max(0.0, px - half)
        y0 = max(0.0, py - half)
        x1 = min(float(self.size_px), px + half)
        y1 = min(float(self.size_px), py + half)
        if x1 - x0 < 4.0 or y1 - y0 < 4.0:
            return None
        # Require the center itself to lie well inside the chip (avoid clipped edge slivers)
        margin = 6.0
        if not (margin <= px <= self.size_px - margin and margin <= py <= self.size_px - margin):
            return None
        return (
            ((x0 + x1) * 0.5) / self.size_px,
            ((y0 + y1) * 0.5) / self.size_px,
            (x1 - x0) / self.size_px,
            (y1 - y0) / self.size_px,
        )
