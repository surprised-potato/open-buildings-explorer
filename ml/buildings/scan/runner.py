"""The scan worker: claims queued barangays from the state DB and scans each one.

For a barangay: tile its polygon at the model's ground resolution, fetch each window from the imagery
source, segment buildings, union the pieces across overlapping windows, keep footprints whose centroid
is in the barangay, compare with the Overture buildings already there, write a GeoJSON and the counts.
"""
from __future__ import annotations

import hashlib
import json
import os
import random
import signal
import time
import traceback
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import shapely
from shapely import STRtree
from shapely.affinity import translate
from shapely.geometry import mapping, shape

from ml.buildings.baseline import DEFAULT_PARQUET, baseline_in_polygon
from ml.buildings.scan import state
from ml.buildings.scan.compare import compare
from ml.buildings.scan.detectors import Detector
from ml.buildings.scan.geometry import (
    area_m2,
    mask_to_polygons,
    merge_polygons,
    plan_tiles,
    target_zoom,
    to_gpx,
    to_lonlat,
    window_for,
)
from ml.power_grid.geo_utils import meters_per_pixel
from ml.power_grid.imagery import GeotiffProvider, ImageryProvider, TileBlocked, XyzTileProvider

REPO_ROOT = state.REPO_ROOT
TILE_CACHE_ROOT = REPO_ROOT / "data" / "buildings" / "ml"
USER_AGENT = "OpenBuildingsExplorer-BuildingScan/1.0"

ESRI_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
GOOGLE_URL = "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}"  # plain satellite: Hybrid's labels would read as roofs


@dataclass
class ImagerySource:
    name: str
    provider: ImageryProvider
    max_zoom: int
    pause_between_s: tuple[float, float] = (0.0, 0.0)  # random pause after each barangay


@dataclass
class ImageryOptions:
    imagery: str = "esri"
    xyz_url: str | None = None
    geotiffs: list[Path] = field(default_factory=list)
    max_zoom: int | None = None
    rps: float | None = None
    jitter: float | None = None


def build_imagery(opts: ImageryOptions) -> ImagerySource:
    name = opts.imagery
    if name == "geotiff":
        if not opts.geotiffs:
            raise ValueError("--imagery geotiff needs --geotiff PATH [PATH ...]")
        return ImagerySource("geotiff", GeotiffProvider(opts.geotiffs), opts.max_zoom or 21)
    if name == "esri":
        # Shares the pilot's cache, which already holds Esri tiles for Valladolid.
        prov = XyzTileProvider(
            ESRI_URL,
            cache_dir=TILE_CACHE_ROOT / "tile_cache",
            max_rps=opts.rps or 8.0,
            jitter=opts.jitter if opts.jitter is not None else 0.0,
            user_agent=USER_AGENT,
            raise_on_block=True,
        )
        return ImagerySource("esri", prov, opts.max_zoom or 18)
    if name == "google":
        prov = XyzTileProvider(
            GOOGLE_URL,
            cache_dir=TILE_CACHE_ROOT / "tile_cache_google",
            max_rps=opts.rps or 2.0,
            jitter=opts.jitter if opts.jitter is not None else 0.5,
            user_agent=USER_AGENT,
            raise_on_block=True,
        )
        return ImagerySource("google", prov, opts.max_zoom or 20, pause_between_s=(5.0, 20.0))
    if name == "xyz":
        if not opts.xyz_url:
            raise ValueError("--imagery xyz needs --xyz-url")
        tag = hashlib.sha1(opts.xyz_url.encode()).hexdigest()[:8]
        prov = XyzTileProvider(
            opts.xyz_url,
            cache_dir=TILE_CACHE_ROOT / f"tile_cache_xyz_{tag}",
            max_rps=opts.rps or 4.0,
            jitter=opts.jitter if opts.jitter is not None else 0.0,
            user_agent=USER_AGENT,
            raise_on_block=True,
        )
        return ImagerySource(f"xyz:{tag}", prov, opts.max_zoom or 19)
    raise ValueError(f"unknown imagery '{name}'")


# ---------------------------------------------------------------------------------------------- one barangay


class Stop(Exception):
    """A stop was requested while a barangay was in progress."""


_polygons: dict[str, dict[str, Any]] = {}


def barangay_polygon(place: str, brgy_id: str):
    if place not in _polygons:
        _polygons[place] = {
            str(ft["properties"]["id"]): shape(ft["geometry"]) for ft in state.load_barangay_features(place)
        }
    geom = _polygons[place].get(brgy_id)
    if geom is None:
        raise KeyError(f"{place}/{brgy_id} not in {state.boundaries_path(place)}")
    return geom if geom.is_valid else geom.buffer(0)


def candidate_id(lon: float, lat: float) -> str:
    """Stable across re-scans as long as the footprint's centroid stays within ~1 m."""
    return f"c{lon:.5f}_{lat:.5f}"


def _even(n: float) -> int:
    n = int(round(n))
    return n + (n % 2)


@dataclass
class ScanResult:
    tiles_total: int
    tiles_skipped: int
    zoom: int
    detections: list[dict[str, Any]]
    baseline_count: int
    matched: int
    new: int
    unconfirmed: int
    new_area_m2: float
    seconds: float


def scan_barangay(
    poly,
    detector: Detector,
    imagery: ImagerySource,
    *,
    min_area_m2: float = 15.0,
    parquet: Path = DEFAULT_PARQUET,
    progress=lambda done, total, skipped: None,
    should_stop=lambda: False,
) -> ScanResult:
    t0 = time.monotonic()
    lat = poly.centroid.y
    zoom = target_zoom(detector.m_per_px, lat, imagery.max_zoom)
    mpp = meters_per_pixel(lat, zoom)
    src_px = max(64, _even(detector.tile_px * detector.m_per_px / mpp))
    overlap_px = _even(src_px * detector.overlap_frac)
    scale = src_px / detector.tile_px
    poly_g = to_gpx(poly, zoom)
    tiles = plan_tiles(poly_g, src_px, overlap_px)
    progress(0, len(tiles), 0)

    # Instance models (fine-tuned YOLO-seg) give one polygon per building: keep each where its centroid
    # falls in the tile's core (cores of neighbouring tiles meet exactly), so adjacent houses stay apart.
    # Mask models give pixels: union the pieces so a roof cut by a seam becomes one footprint.
    instance_mode = hasattr(detector, "predict_instances")
    half_ov = overlap_px / 2.0
    pieces = []
    instances: list[tuple[Any, float]] = []
    skipped = 0
    for i, (gx, gy) in enumerate(tiles):
        if should_stop():
            raise Stop()
        rgb = imagery.provider.fetch_window_rgb(window_for(gx, gy, src_px, zoom))
        if rgb is None:
            skipped += 1
        elif instance_mode:
            x0, y0, x1, y1 = gx + half_ov, gy + half_ov, gx + src_px - half_ov, gy + src_px - half_ov
            for poly_px, conf in detector.predict_instances(rgb):
                g = translate(poly_px, gx, gy)
                c = g.centroid
                if x0 <= c.x < x1 and y0 <= c.y < y1:
                    instances.append((g, conf))
        else:
            prob = detector.predict(rgb)
            pieces.extend(mask_to_polygons(prob >= detector.threshold, gx, gy, scale))
        progress(i + 1, len(tiles), skipped)

    if tiles and skipped == len(tiles):
        raise RuntimeError("no usable imagery for any tile")

    if instance_mode:
        merged = [(g.simplify(1.0, preserve_topology=True), conf) for g, conf in dedupe_instances(instances)]
    else:
        merged = [(p, None) for p in merge_polygons(pieces, simplify_px=1.0)]
    shapely.prepare(poly_g)
    kept = []
    for p, score in merged:
        c = p.centroid
        if not poly_g.contains(c):
            continue
        a = area_m2(p, lat, zoom)
        if a < min_area_m2:
            continue
        kept.append((to_lonlat(p, zoom), a, score))

    baseline = baseline_in_polygon(poly, parquet)
    cmp = compare([g for g, _, _ in kept], [b["geom"] for b in baseline])
    new_set = set(cmp.new)
    detections = []
    for i, (g, a, score) in enumerate(kept):
        c = g.centroid
        detections.append(
            {
                "cand_id": candidate_id(c.x, c.y),
                "geom": g,
                "area_m2": round(a, 1),
                "lon": c.x,
                "lat": c.y,
                "status": "new" if i in new_set else "matched",
                "best_iou": round(cmp.best_iou[i], 3),
                "score": None if score is None else round(score, 3),
            }
        )
    return ScanResult(
        tiles_total=len(tiles),
        tiles_skipped=skipped,
        zoom=zoom,
        detections=detections,
        baseline_count=len(baseline),
        matched=len(cmp.matched),
        new=len(cmp.new),
        unconfirmed=cmp.unconfirmed,
        new_area_m2=round(sum(d["area_m2"] for d in detections if d["status"] == "new"), 1),
        seconds=time.monotonic() - t0,
    )


def dedupe_instances(instances: list[tuple[Any, float]], iou: float = 0.5) -> list[tuple[Any, float]]:
    """Drop an instance that overlaps a higher-confidence one by IoU > `iou` (a building seen twice)."""
    order = sorted(range(len(instances)), key=lambda i: -instances[i][1])
    geoms = [instances[i][0] for i in order]
    if not geoms:
        return []
    tree = STRtree(geoms)
    removed = [False] * len(geoms)
    out = []
    for k, g in enumerate(geoms):
        if removed[k]:
            continue
        out.append((g, instances[order[k]][1]))
        for j in tree.query(g, predicate="intersects"):
            j = int(j)
            if j <= k or removed[j]:
                continue
            h = geoms[j]
            inter = g.intersection(h).area
            union = g.area + h.area - inter
            if union > 0 and inter / union > iou:
                removed[j] = True
    return out


def write_result_geojson(path: Path, row: dict[str, Any], poly, res: ScanResult, detector: Detector,
                         imagery: str) -> None:
    feats = [
        {
            "type": "Feature",
            "properties": {"kind": "barangay", "name": row["name"], "brgy_id": row["brgy_id"]},
            "geometry": mapping(poly.boundary),
        }
    ]
    for d in res.detections:
        feats.append(
            {
                "type": "Feature",
                "properties": {
                    "kind": "detection",
                    "status": d["status"],
                    "cand_id": d["cand_id"],
                    "area_m2": d["area_m2"],
                    "best_iou": d["best_iou"],
                    "score": d.get("score"),
                },
                "geometry": mapping(d["geom"]),
            }
        )
    fc = {
        "type": "FeatureCollection",
        "metadata": {
            "place": row["place"],
            "brgy_id": row["brgy_id"],
            "name": row["name"],
            "model": detector.name,
            "imagery": imagery,
            "zoom": res.zoom,
            "tiles": res.tiles_total,
            "tiles_skipped": res.tiles_skipped,
            "baseline_count": res.baseline_count,
            "detected": len(res.detections),
            "matched": res.matched,
            "new_candidates": res.new,
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        },
        "features": feats,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".geojson.tmp")
    tmp.write_text(json.dumps(fc), encoding="utf-8")
    tmp.replace(path)


# ---------------------------------------------------------------------------------------------- the loop


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def run_worker(
    *,
    gpu: int,
    detector_factory,
    imagery_opts: ImageryOptions,
    min_area_m2: float = 15.0,
    idle_wait_s: float = 0.0,
    db_path: Path = state.DEFAULT_DB,
) -> int:
    conn = state.connect(db_path)
    if conn.execute("SELECT COUNT(*) FROM barangays").fetchone()[0] == 0:
        state.seed(conn)
    state.register_worker(conn, gpu, os.getpid(), imagery_opts.imagery)
    stale = state.requeue_stale(conn)
    if stale:
        log(f"requeued {stale} barangay(s) left running by a dead worker")

    terminated = {"flag": False}

    def on_term(signum, _frame):
        terminated["flag"] = True

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)

    def should_stop() -> bool:
        return terminated["flag"] or state.stop_requested(conn, gpu)

    exit_message = "finished: queue empty"
    try:
        imagery = build_imagery(imagery_opts)
        state.worker_message(conn, gpu, "loading model…")
        detector = detector_factory(gpu)
        log(f"GPU {gpu}: {detector.describe()}; imagery {imagery.name} (max z{imagery.max_zoom})")
        state.worker_message(conn, gpu, detector.describe())
    except Exception as e:  # noqa: BLE001
        log(traceback.format_exc())
        state.unregister_worker(conn, gpu, f"failed to start: {e}")
        return 1

    try:
        while True:
            if should_stop():
                exit_message = "stopped"
                break
            row = state.claim_next(conn, gpu, imagery.name, detector.name)
            if row is None:
                if idle_wait_s > 0:
                    state.worker_message(conn, gpu, "idle: waiting for queued barangays")
                    time.sleep(idle_wait_s)
                    continue
                break
            row = dict(row)
            place, brgy = row["place"], row["brgy_id"]
            log(f"scanning {place} / {row['name']} ({brgy})")
            try:
                poly = barangay_polygon(place, brgy)
                res = scan_barangay(
                    poly,
                    detector,
                    imagery,
                    min_area_m2=min_area_m2,
                    progress=lambda d, t, s: state.set_progress(
                        conn, place, brgy, tiles_total=t, tiles_done=d, tiles_skipped=s, gpu=gpu
                    ),
                    should_stop=should_stop,
                )
            except Stop:
                state.release(conn, place, brgy)
                log(f"stopped during {row['name']}; it goes back to the front of the queue")
                exit_message = "stopped"
                break
            except TileBlocked as e:
                state.fail(conn, place, brgy, f"rate-limited: {e}")
                log(f"tile server refused us ({e}); stopping this worker")
                exit_message = f"rate-limited by {imagery.name}: {e}"
                break
            except Exception as e:  # noqa: BLE001
                log(traceback.format_exc())
                state.fail(conn, place, brgy, f"{type(e).__name__}: {e}")
                continue

            out = state.SCAN_DIR / place / f"{brgy}.geojson"
            write_result_geojson(out, row, poly, res, detector, imagery.name)
            state.finish(
                conn,
                place,
                brgy,
                baseline_count=res.baseline_count,
                detected=len(res.detections),
                matched=res.matched,
                new_candidates=res.new,
                unconfirmed=res.unconfirmed,
                new_area_m2=res.new_area_m2,
                out_path=str(out.relative_to(REPO_ROOT)),
                candidates=[d for d in res.detections if d["status"] == "new"],
            )
            log(
                f"done {row['name']}: {res.tiles_total} tiles ({res.tiles_skipped} skipped), "
                f"{len(res.detections)} detected, {res.matched} matched, {res.new} new, "
                f"baseline {res.baseline_count}, {res.seconds:.0f}s"
            )
            lo, hi = imagery.pause_between_s
            if hi > 0:
                pause = random.uniform(lo, hi)
                state.worker_message(conn, gpu, f"pausing {pause:.0f}s between barangays")
                end = time.monotonic() + pause
                while time.monotonic() < end and not should_stop():
                    time.sleep(0.5)
                state.worker_message(conn, gpu, detector.describe())
    finally:
        state.unregister_worker(conn, gpu, exit_message)
        log(f"worker GPU {gpu} exiting: {exit_message}")
    return 0


# ---------------------------------------------------------------------------------------------- export


def export_place(place: str, *, out_path: Path | None = None, db_path: Path = state.DEFAULT_DB) -> tuple[Path, int]:
    """New candidates of every scanned barangay in `place`, minus rejected ones, as one GeoJSON."""
    conn = state.connect(db_path)
    reviews = {
        (r["brgy_id"], r["cand_id"]): r["review"]
        for r in conn.execute("SELECT brgy_id, cand_id, review FROM candidates WHERE place=?", (place,))
    }
    feats = []
    for row in state.barangay_rows(conn, place):
        if row["status"] != "done" or not row["out_path"]:
            continue
        fc = json.loads((REPO_ROOT / row["out_path"]).read_text(encoding="utf-8"))
        meta = fc.get("metadata", {})
        for ft in fc["features"]:
            p = ft["properties"]
            if p.get("kind") != "detection" or p.get("status") != "new":
                continue
            review = reviews.get((row["brgy_id"], p["cand_id"]))
            if review == "reject":
                continue
            p = dict(p, brgy_id=row["brgy_id"], barangay=row["name"], review=review,
                     imagery=meta.get("imagery"), model=meta.get("model"))
            feats.append({"type": "Feature", "properties": p, "geometry": ft["geometry"]})
    out = out_path or (state.PUBLIC_DATA / place / "candidate_buildings.geojson")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}), encoding="utf-8")
    return out, len(feats)

