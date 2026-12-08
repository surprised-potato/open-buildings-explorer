"""Pluggable imagery adapter supporting local GeoTIFFs, local XYZ folders, and cached XYZ URLs."""
from __future__ import annotations

import io
import math
import random
import threading
import time
from pathlib import Path

import numpy as np
import requests
from PIL import Image

from ml.power_grid.geo_utils import TILE_SIZE, WindowSpec

DEFAULT_TILE_CACHE = Path(__file__).resolve().parents[2] / "data" / "power" / "ml" / "tile_cache"


def is_usable_chip(
    rgb: np.ndarray | None,
    *,
    min_std: float = 8.0,
    max_cloud_frac: float = 0.65,
) -> bool:
    """Reject blank, uniform 'no data' gray placeholder tiles, and heavily cloud-covered chips."""
    if rgb is None or rgb.ndim != 3 or rgb.shape[2] != 3:
        return False
    mean_val = float(rgb.mean())
    if mean_val < 6.0 or mean_val > 248.0:
        return False
    if float(rgb.std()) < min_std:
        return False
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    c_min = np.minimum(np.minimum(r, g), b)
    c_max = np.maximum(np.maximum(r, g), b)
    bright_neutral = (c_min > 225) & ((c_max.astype(np.int16) - c_min.astype(np.int16)) < 18)
    if float(bright_neutral.mean()) > max_cloud_frac:
        return False
    return True


class TileBlocked(RuntimeError):
    """The tile server refused us (HTTP 403/429): back off instead of hammering it."""


class ImageryProvider:
    def fetch_window_rgb(self, spec: WindowSpec) -> np.ndarray | None:
        raise NotImplementedError


class XyzTileProvider(ImageryProvider):
    """Fetches and stitches 256x256 Web Mercator tiles from a local directory or XYZ HTTP template."""

    def __init__(
        self,
        source: str,
        cache_dir: Path = DEFAULT_TILE_CACHE,
        max_rps: float = 12.0,
        timeout_s: float = 15.0,
        jitter: float = 0.0,
        user_agent: str = "NegrosPowerGridResearch/1.0",
        raise_on_block: bool = False,
    ) -> None:
        self.source = source.strip()
        self.is_remote = self.source.startswith(("http://", "https://"))
        self.local_root = Path(self.source) if not self.is_remote else None
        self.cache_dir = cache_dir
        self.min_interval = 1.0 / max(0.5, max_rps)
        self.timeout_s = timeout_s
        self.jitter = max(0.0, min(0.95, jitter))
        self.user_agent = user_agent
        self.raise_on_block = raise_on_block
        self.fetched = 0  # tiles downloaded (not served from the cache)
        self._rate_lock = threading.Lock()
        self._next_allowed = 0.0
        self._local = threading.local()

    def _session(self) -> requests.Session:
        sess = getattr(self._local, "session", None)
        if sess is None:
            sess = requests.Session()
            sess.headers.update({"User-Agent": self.user_agent})
            self._local.session = sess
        return sess

    def _throttle(self) -> None:
        with self._rate_lock:
            now = time.monotonic()
            wait = self._next_allowed - now
            if wait > 0:
                time.sleep(wait)
                now = time.monotonic()
            interval = self.min_interval
            if self.jitter:
                interval *= random.uniform(1.0 - self.jitter, 1.0 + self.jitter)
            self._next_allowed = now + interval

    def _load_single_tile(self, z: int, x: int, y: int) -> Image.Image | None:
        n = 2**z
        if x < 0 or x >= n or y < 0 or y >= n:
            return None

        if not self.is_remote and self.local_root is not None:
            for pattern in (
                self.local_root / str(z) / str(x) / f"{y}.jpg",
                self.local_root / str(z) / str(x) / f"{y}.png",
                self.local_root / str(z) / str(x) / f"{y}.webp",
                self.local_root / f"z{z}" / str(x) / f"{y}.jpg",
                self.local_root / f"z{z}" / str(x) / f"{y}.png",
            ):
                if pattern.exists():
                    with Image.open(pattern) as im:
                        return im.convert("RGB")
            return None

        cache_path = self.cache_dir / f"z{z}" / str(x) / f"{y}.jpg"
        if cache_path.exists():
            try:
                with Image.open(cache_path) as im:
                    return im.convert("RGB")
            except Exception:
                cache_path.unlink(missing_ok=True)

        tms_y = (n - 1) - y
        url = (
            self.source.replace("{z}", str(z))
            .replace("{x}", str(x))
            .replace("{y}", str(y))
            .replace("{-y}", str(tms_y))
        )
        self._throttle()
        try:
            resp = self._session().get(url, timeout=self.timeout_s)
        except Exception:
            return None
        if self.raise_on_block and resp.status_code in (403, 429):
            raise TileBlocked(f"HTTP {resp.status_code} from tile server")
        try:
            if resp.status_code != 200 or not resp.content:
                return None
            self.fetched += 1
            im = Image.open(io.BytesIO(resp.content)).convert("RGB")
            if im.size != (TILE_SIZE, TILE_SIZE):
                im = im.resize((TILE_SIZE, TILE_SIZE), Image.Resampling.BILINEAR)
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = cache_path.with_suffix(".jpg.tmp")
            im.save(tmp, format="JPEG", quality=92)
            tmp.replace(cache_path)
            return im
        except Exception:
            return None

    def fetch_window_rgb(self, spec: WindowSpec) -> np.ndarray | None:
        ox, oy = spec.origin_global_px
        tx0 = int(math.floor(ox / TILE_SIZE))
        ty0 = int(math.floor(oy / TILE_SIZE))
        tx1 = int(math.floor((ox + spec.size_px - 1) / TILE_SIZE))
        ty1 = int(math.floor((oy + spec.size_px - 1) / TILE_SIZE))

        canvas_w = (tx1 - tx0 + 1) * TILE_SIZE
        canvas_h = (ty1 - ty0 + 1) * TILE_SIZE
        canvas = Image.new("RGB", (canvas_w, canvas_h))

        for tx in range(tx0, tx1 + 1):
            for ty in range(ty0, ty1 + 1):
                tile_im = self._load_single_tile(spec.zoom, tx, ty)
                if tile_im is None:
                    return None
                canvas.paste(tile_im, ((tx - tx0) * TILE_SIZE, (ty - ty0) * TILE_SIZE))

        crop_x = int(round(ox - tx0 * TILE_SIZE))
        crop_y = int(round(oy - ty0 * TILE_SIZE))
        cropped = canvas.crop((crop_x, crop_y, crop_x + spec.size_px, crop_y + spec.size_px))
        arr = np.asarray(cropped, dtype=np.uint8)
        return arr if is_usable_chip(arr) else None


class GeotiffProvider(ImageryProvider):
    """Reads 640x640 Web Mercator windows directly from local orthophoto GeoTIFF(s)."""

    def __init__(self, tif_paths: list[Path]) -> None:
        self.tif_paths = [Path(p) for p in tif_paths if Path(p).exists()]
        if not self.tif_paths:
            raise FileNotFoundError("No existing GeoTIFF files supplied to GeotiffProvider")

    def fetch_window_rgb(self, spec: WindowSpec) -> np.ndarray | None:
        import rasterio
        from rasterio.enums import Resampling
        from rasterio.transform import from_bounds
        from rasterio.vrt import WarpedVRT
        from rasterio.warp import transform_bounds

        west, south, east, north = spec.bounds_lonlat()
        merc_bounds = transform_bounds("EPSG:4326", "EPSG:3857", west, south, east, north)
        dst_transform = from_bounds(*merc_bounds, spec.size_px, spec.size_px)

        for tif in self.tif_paths:
            with rasterio.open(tif) as src:
                src_wgs = transform_bounds(src.crs, "EPSG:4326", *src.bounds)
                if east < src_wgs[0] or west > src_wgs[2] or north < src_wgs[1] or south > src_wgs[3]:
                    continue
                with WarpedVRT(
                    src,
                    crs="EPSG:3857",
                    transform=dst_transform,
                    width=spec.size_px,
                    height=spec.size_px,
                    resampling=Resampling.bilinear,
                ) as vrt:
                    bands = [1, 2, 3] if vrt.count >= 3 else [1, 1, 1]
                    data = vrt.read(bands)
                    rgb = np.transpose(data, (1, 2, 0))
                    if rgb.dtype != np.uint8:
                        rgb = np.clip(rgb, 0, 255).astype(np.uint8)
                    if is_usable_chip(rgb):
                        return rgb
        return None


def build_imagery_provider(
    *,
    xyz_url: str | None = None,
    xyz_dir: Path | None = None,
    geotiffs: list[Path] | None = None,
    cache_dir: Path = DEFAULT_TILE_CACHE,
    max_rps: float = 12.0,
) -> ImageryProvider:
    if geotiffs:
        return GeotiffProvider(geotiffs)
    if xyz_dir is not None:
        return XyzTileProvider(str(xyz_dir), cache_dir=cache_dir, max_rps=max_rps)
    if xyz_url:
        return XyzTileProvider(xyz_url, cache_dir=cache_dir, max_rps=max_rps)
    raise ValueError("Provide one of --xyz-url, --xyz-dir, or --geotiff")
