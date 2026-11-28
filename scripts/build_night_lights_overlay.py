"""Render HREA 2020 settlement lights as a transparent PNG for the "Night" basemap.

Input : data/hrea/2020/lightscore.tif (scripts/fetch_hrea.py; 1 arc-second, Float32 0-1, nodata -999999)
Method: warp to Web Mercator (EPSG:3857, 30 m, max resampling so small lit settlements survive), then colour each
        pixel by HREA's light score (probability the settlement is electrified): dim orange for low scores to
        warm white for 1. Pixels without a settlement or with a score below MIN_SCORE stay transparent, so the
        NASA Black Marble backdrop shows through.
Output: public/data/_region/night_lights_2020_<row>_<col>.png, split into parts of at most MAX_PX pixels a
        side (phones often cannot load larger images as WebGL textures), and night_lights_2020.json (each
        part's corner coordinates for a MapLibre image source, source and licence)
Run: uv run python -I scripts/build_night_lights_overlay.py
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT  # noqa: E402

SRC = REPO_ROOT / "data" / "hrea" / "2020" / "lightscore.tif"
OUT = REPO_ROOT / "public" / "data" / "_region"
NODATA = -999999.0
MIN_SCORE = 0.05
RES_M = 30
MAX_PX = 4096
# (score, r, g, b): dim orange -> amber -> warm white
RAMP = [(0.0, 124, 45, 18), (0.5, 251, 191, 36), (1.0, 255, 247, 214)]
R_EARTH = 6378137.0


def colourize(score: np.ndarray) -> np.ndarray:
    """(H, W) score with NaN for no data -> (H, W, 4) uint8 RGBA."""
    s = np.nan_to_num(score, nan=0.0)
    xs = [r[0] for r in RAMP]
    rgba = np.zeros(score.shape + (4,), dtype=np.uint8)
    for c in range(3):
        rgba[..., c] = np.round(np.interp(s, xs, [r[c + 1] for r in RAMP])).astype(np.uint8)
    show = ~np.isnan(score) & (s >= MIN_SCORE)
    rgba[..., 3] = np.where(show, np.round(90 + 165 * np.clip(s, 0, 1)), 0).astype(np.uint8)
    return rgba


def mercator_to_lonlat(x: float, y: float) -> tuple[float, float]:
    return math.degrees(x / R_EARTH), math.degrees(2 * math.atan(math.exp(y / R_EARTH)) - math.pi / 2)


def main() -> int:
    if not SRC.exists():
        raise SystemExit(f"Missing {SRC}; run scripts/fetch_hrea.py")
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="nightlights_") as d:
        warped = Path(d) / "w.tif"
        subprocess.run(["gdalwarp", "-q", "-t_srs", "EPSG:3857", "-tr", str(RES_M), str(RES_M), "-tap", "-r", "max",
                        "-srcnodata", str(NODATA), "-dstnodata", str(NODATA), "-ot", "Float32", str(SRC), str(warped)],
                       check=True)
        info = json.loads(subprocess.run(["gdalinfo", "-json", str(warped)], check=True, capture_output=True, text=True).stdout)
        w, h = info["size"]
        gt = info["geoTransform"]
        raw = Path(d) / "w.bin"
        subprocess.run(["gdal_translate", "-q", "-of", "ENVI", str(warped), str(raw)], check=True)
        a = np.fromfile(raw, dtype="<f4").reshape(h, w)
        score = np.where(a <= NODATA + 1, np.nan, np.clip(a, 0, 1)).astype(np.float32)
        rgba = colourize(score)
        rows = math.ceil(h / MAX_PX)
        cols = math.ceil(w / MAX_PX)
        th, tw = math.ceil(h / rows), math.ceil(w / cols)
        for old in OUT.glob("night_lights_2020*.png"):
            old.unlink()
        parts = []
        size = 0
        for r in range(rows):
            for c in range(cols):
                r0, c0 = r * th, c * tw
                part = rgba[r0:r0 + th, c0:c0 + tw]
                ph, pw = part.shape[:2]
                # 4-band raw (band sequential) -> PNG with GDAL, so no imaging library is needed
                bsq = Path(d) / f"rgba_{r}_{c}.bin"
                np.ascontiguousarray(part.transpose(2, 0, 1)).tofile(bsq)
                bsq.with_suffix(".hdr").write_text(
                    f"ENVI\nsamples = {pw}\nlines = {ph}\nbands = 4\nheader offset = 0\nfile type = ENVI Standard\n"
                    "data type = 1\ninterleave = bsq\nbyte order = 0\n", encoding="ascii")
                name = f"night_lights_2020_{r}_{c}.png"
                subprocess.run(["gdal_translate", "-q", "-of", "PNG", "-co", "ZLEVEL=9", str(bsq), str(OUT / name)], check=True)
                for extra in OUT.glob(name + ".aux.xml"):
                    extra.unlink()
                size += (OUT / name).stat().st_size
                x0, y0 = gt[0] + c0 * gt[1], gt[3] + r0 * gt[5]
                x1, y1 = x0 + pw * gt[1], y0 + ph * gt[5]
                west, north = mercator_to_lonlat(x0, y0)
                east, south = mercator_to_lonlat(x1, y1)
                parts.append({"file": name, "coordinates": [[west, north], [east, north], [east, south], [west, south]]})
    meta = {
        "source": "HREA v1.1 settlement light score 2020 (University of Michigan / World Bank Light Every Night, "
                  "from NASA/NOAA VIIRS-DNB), CC BY 4.0",
        "year": 2020,
        "parts": parts,
        "width": w,
        "height": h,
        "minScore": MIN_SCORE,
    }
    (OUT / "night_lights_2020.json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")
    lit = int((rgba[..., 3] > 0).sum())
    print(f"{w}x{h} px in {len(parts)} parts, {lit:,} lit pixels, {size / 1e6:.1f} MB -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
