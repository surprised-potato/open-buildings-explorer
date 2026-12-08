"""Tests for the barangay building scanner (no network, no model file).

    uv run --extra ml python -m unittest ml.buildings.scan.test_scan -v
"""
from __future__ import annotations

import tempfile
import time
import unittest
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon, box

from ml.buildings.scan import state
from ml.buildings.scan.compare import compare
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


class GeometryTests(unittest.TestCase):
    def test_target_zoom_matches_model_resolution(self):
        lat = 10.45
        z = target_zoom(0.40, lat, max_zoom=20)
        self.assertLessEqual(meters_per_pixel(lat, z), 0.40 * 1.05)
        self.assertGreater(meters_per_pixel(lat, z - 1), 0.40 * 1.05)
        self.assertEqual(target_zoom(0.05, lat, max_zoom=18), 18)  # capped by the source

    def test_lonlat_gpx_round_trip(self):
        poly = box(122.84, 10.44, 122.85, 10.45)
        back = to_lonlat(to_gpx(poly, 18), 18)
        self.assertAlmostEqual(back.symmetric_difference(poly).area, 0.0, places=14)

    def test_tiles_cover_polygon_with_overlap(self):
        poly = to_gpx(Polygon([(122.840, 10.440), (122.852, 10.441), (122.846, 10.452)]), 18)
        src, ov = 300, 40
        tiles = plan_tiles(poly, src, ov)
        cover = merge_polygons([box(x, y, x + src, y + src) for x, y in tiles], simplify_px=0)
        self.assertTrue(cover[0].buffer(1e-6).contains(poly))
        xs = sorted({x for x, _ in tiles})
        self.assertEqual(xs[1] - xs[0], src - ov)
        # windows that only touch the bbox, not the triangle, are skipped
        n_bbox = len(range(0, int(poly.bounds[2] - poly.bounds[0]) + src, src - ov)) ** 2
        self.assertLess(len(tiles), n_bbox)

    def test_window_for_has_exact_origin(self):
        spec = window_for(123456 * 256 + 17, 98765 * 256 + 3, 320, 18)
        self.assertEqual(spec.origin_global_px, (123456 * 256 + 17, 98765 * 256 + 3))

    def test_roof_cut_by_seam_becomes_one_polygon(self):
        # A 40x20 px roof spanning x=80..120; window A covers x 0..100, window B covers x 60..160.
        a = np.zeros((100, 100), np.uint8)
        a[40:60, 80:100] = 1
        b = np.zeros((100, 100), np.uint8)
        b[40:60, 20:60] = 1  # x 80..120 in global terms
        pieces = mask_to_polygons(a, 0, 0, 1.0) + mask_to_polygons(b, 60, 0, 1.0)
        merged = merge_polygons(pieces, simplify_px=0)
        self.assertEqual(len(merged), 1)
        minx, _, maxx, _ = merged[0].bounds
        self.assertAlmostEqual(minx, 80.5, delta=1)
        self.assertAlmostEqual(maxx, 119.5, delta=1)

    def test_mask_scale_and_area(self):
        m = np.zeros((64, 64), np.uint8)
        m[10:30, 10:30] = 1  # 20x20 model px, 2 source px each -> about 38x38 source px
        (p,) = mask_to_polygons(m, 1000, 2000, 2.0)
        self.assertGreater(p.bounds[0], 1000)
        lat, z = 10.45, 19
        self.assertAlmostEqual(area_m2(p, lat, z), p.area * meters_per_pixel(lat, z) ** 2)


class CompareTests(unittest.TestCase):
    def test_matched_new_unconfirmed(self):
        known = [box(0, 0, 10, 10), box(20, 0, 30, 10), box(50, 50, 60, 60)]
        dets = [
            box(1, 1, 11, 11),  # same roof, shifted: IoU 0.68
            box(20, 0, 24, 10),  # a third of a known roof: IoU 0.4
            box(26, 0, 40, 10),  # mostly off the known roof: 4/14 overlap, IoU 0.2 -> matched by IoU
            box(100, 100, 108, 108),  # nothing there: new
            box(9.5, 0, 15, 10),  # 0.5 of 5.5 overlap, IoU 0.035: new
        ]
        cmp = compare(dets, known)
        self.assertEqual(cmp.matched, [0, 1, 2])
        self.assertEqual(cmp.new, [3, 4])
        self.assertEqual(cmp.unconfirmed, 1)

    def test_no_baseline_everything_new(self):
        cmp = compare([box(0, 0, 1, 1)], [])
        self.assertEqual(cmp.new, [0])
        self.assertEqual(cmp.unconfirmed, 0)


class StateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = state.connect(Path(self.tmp.name) / "s.sqlite")
        rows = [("p1", "a", "Alpha"), ("p1", "b", "Bravo"), ("p2", "c", "Charlie")]
        for place, bid, name in rows:
            self.conn.execute(
                "INSERT INTO barangays (place, brgy_id, name, area_km2, published_count) VALUES (?,?,?,1.0,10)",
                (place, bid, name),
            )
        state.register_worker(self.conn, 0, 4242, "esri")

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def status(self, bid):
        return self.conn.execute("SELECT status FROM barangays WHERE brgy_id=?", (bid,)).fetchone()[0]

    def test_queue_claim_finish(self):
        self.assertEqual(state.queue(self.conn, place="p1"), 2)
        self.assertEqual(state.queue(self.conn, place="p1"), 0)  # already queued
        row = state.claim_next(self.conn, 0, "esri", "m")
        self.assertEqual(row["status"], "running")
        state.set_progress(self.conn, row["place"], row["brgy_id"], tiles_total=4, tiles_done=4, gpu=0)
        state.finish(
            self.conn, row["place"], row["brgy_id"], baseline_count=10, detected=12, matched=9,
            new_candidates=3, unconfirmed=1, new_area_m2=120.0, out_path="x.geojson",
            candidates=[{"cand_id": f"c{i}", "area_m2": 40.0, "lon": 0.0, "lat": 0.0} for i in range(3)],
        )
        self.assertEqual(self.status(row["brgy_id"]), "done")
        s = state.summary(self.conn)
        self.assertEqual((s["total"], s["done"], s["queued"], s["new_candidates"]), (3, 1, 1, 3))
        # re-scan keeps reviews of candidates that come back
        state.set_review(self.conn, "p1", row["brgy_id"], "c1", "accept")
        self.assertEqual(state.queue(self.conn, place="p1", brgy_ids=[row["brgy_id"]]), 0)
        self.assertEqual(state.queue(self.conn, place="p1", brgy_ids=[row["brgy_id"]], rescan=True), 1)
        while (r := state.claim_next(self.conn, 0, "esri", "m")) is not None:
            state.finish(
                self.conn, r["place"], r["brgy_id"], baseline_count=1, detected=1, matched=0, new_candidates=1,
                unconfirmed=0, new_area_m2=1.0, out_path="y",
                candidates=[{"cand_id": "c1", "area_m2": 1.0, "lon": 0.0, "lat": 0.0}],
            )
        review = self.conn.execute(
            "SELECT review FROM candidates WHERE brgy_id=? AND cand_id='c1'", (row["brgy_id"],)
        ).fetchone()[0]
        self.assertEqual(review, "accept")

    def test_stale_running_row_is_requeued(self):
        state.queue(self.conn, place="p2")
        row = state.claim_next(self.conn, 0, "esri", "m")
        self.assertEqual(state.requeue_stale(self.conn), 0)  # fresh heartbeat
        self.assertEqual(state.requeue_stale(self.conn, now=time.time() + 600), 1)
        self.assertEqual(self.status(row["brgy_id"]), "queued")

    def test_stop_request_and_release(self):
        state.queue(self.conn, place="p1")
        row = state.claim_next(self.conn, 0, "esri", "m")
        self.assertFalse(state.stop_requested(self.conn, 0))
        state.request_stop(self.conn, 0)
        self.assertTrue(state.stop_requested(self.conn, 0))
        state.release(self.conn, row["place"], row["brgy_id"])
        nxt = state.claim_next(self.conn, 0, "esri", "m")
        self.assertEqual(nxt["brgy_id"], row["brgy_id"])  # released row goes to the front
        state.unregister_worker(self.conn, 0, "stopped")
        self.assertFalse(state.stop_requested(self.conn, 0))

    def test_unqueue(self):
        state.queue(self.conn)
        self.assertEqual(state.unqueue(self.conn, place="p2"), 1)
        self.assertEqual(self.status("c"), "pending")


class FakeDetector:
    """Marks bright pixels as buildings: enough to drive the whole pipeline without a model."""

    name = "fake"
    m_per_px = 0.40
    tile_px = 128
    overlap_frac = 0.15
    threshold = 0.5

    def predict(self, rgb):
        import cv2

        rgb = cv2.resize(rgb, (self.tile_px, self.tile_px), interpolation=cv2.INTER_AREA)
        return (rgb.mean(axis=2) > 200).astype(np.float32)

    def describe(self):
        return "fake"


class FakeImagery:
    """Dark ground with two bright 'roofs' painted at fixed lon/lat boxes."""

    def __init__(self, roofs, zoom):
        self.roofs = [to_gpx(r, zoom) for r in roofs]

    def fetch_window_rgb(self, spec):
        n = spec.size_px
        img = np.full((n, n, 3), 40, np.uint8)
        img += np.random.default_rng(0).integers(0, 20, (n, n, 3), dtype=np.uint8)
        ox, oy = spec.origin_global_px
        for r in self.roofs:
            x0, y0, x1, y1 = r.bounds
            xa, xb = int(max(0, x0 - ox)), int(min(n, x1 - ox))
            ya, yb = int(max(0, y0 - oy)), int(min(n, y1 - oy))
            if xa < xb and ya < yb:
                img[ya:yb, xa:xb] = 230
        return img


class ScanBarangayTests(unittest.TestCase):
    def test_end_to_end_with_fake_model(self):
        from unittest import mock

        from ml.buildings.scan import runner

        lat0 = 10.45
        brgy = box(122.840, lat0, 122.843, lat0 + 0.003)  # ~330 m square
        zoom = target_zoom(FakeDetector.m_per_px, lat0, 19)
        m = 1 / 111_320.0
        known = box(122.8410, lat0 + 0.0010, 122.8410 + 12 * m, lat0 + 0.0010 + 10 * m)
        new_roof = box(122.8420, lat0 + 0.0020, 122.8420 + 9 * m, lat0 + 0.0020 + 8 * m)
        imagery = runner.ImagerySource("fake", FakeImagery([known, new_roof], zoom), max_zoom=19)
        progress = []
        with mock.patch.object(runner, "baseline_in_polygon", return_value=[{"geom": known}]):
            res = runner.scan_barangay(
                brgy, FakeDetector(), imagery, progress=lambda d, t, s: progress.append((d, t, s))
            )
        self.assertGreater(res.tiles_total, 1)
        self.assertEqual(progress[-1], (res.tiles_total, res.tiles_total, 0))
        self.assertEqual((len(res.detections), res.matched, res.new, res.baseline_count), (2, 1, 1, 1))
        new = [d for d in res.detections if d["status"] == "new"][0]
        self.assertAlmostEqual(new["area_m2"], 9 * 8 * 1.0, delta=25)
        self.assertTrue(new_roof.buffer(2 * m).contains(new["geom"].centroid))

    def test_stop_mid_scan(self):
        from ml.buildings.scan import runner

        brgy = box(122.840, 10.45, 122.843, 10.453)
        imagery = runner.ImagerySource("fake", FakeImagery([], 19), max_zoom=19)
        with self.assertRaises(runner.Stop):
            runner.scan_barangay(brgy, FakeDetector(), imagery, should_stop=lambda: True)


if __name__ == "__main__":
    unittest.main()
