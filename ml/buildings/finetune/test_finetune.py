"""Tests for the fine-tuning utility (no network, no GPU, no weights).

    uv run --extra ml python -m unittest ml.buildings.finetune.test_finetune -v
"""
from __future__ import annotations

import tempfile
import unittest
import unittest.mock
from pathlib import Path

import numpy as np
import shapely
import shapely.geometry
from shapely.geometry import box

from ml.buildings.finetune import chips
from ml.buildings.finetune.evaluate import match, predict_chip, read_yolo_polygons
from ml.buildings.finetune.labels import GOOGLE, MICROSOFT, OSM, Footprints, completeness, label_mask
from ml.buildings.finetune.train import read_results
from ml.buildings.scan.geometry import target_zoom
from ml.buildings.scan.runner import ImagerySource, dedupe_instances, scan_barangay
from ml.power_grid.build_chips import _polygon_to_yolo_seg
from ml.power_grid.geo_utils import WindowSpec


def footprints(items):
    geoms = np.array([g for g, _, _ in items], dtype=object)
    cent = shapely.centroid(geoms)
    return Footprints(
        geoms=geoms,
        dataset=np.array([d for _, d, _ in items], dtype=object),
        confidence=np.array([np.nan if c is None else c for _, _, c in items], dtype=float),
        cx=shapely.get_x(cent),
        cy=shapely.get_y(cent),
    )


class LabelTests(unittest.TestCase):
    def test_label_rules(self):
        fp = footprints([
            (box(0, 0, 1, 1), OSM, None),  # kept
            (box(0.1, 0, 1.1, 1), GOOGLE, 0.9),  # duplicates the OSM roof -> OSM wins
            (box(5, 5, 6, 6), GOOGLE, 0.9),  # kept
            (box(8, 8, 9, 9), GOOGLE, 0.6),  # below confidence
            (box(10, 10, 11, 11), MICROSOFT, None),  # never a label
        ])
        self.assertEqual(label_mask(fp, 0.75).tolist(), [True, False, True, False, False])

    def test_completeness(self):
        self.assertEqual(completeness(0, 0), 1.0)
        self.assertAlmostEqual(completeness(3, 4), 0.75)


class SplitTests(unittest.TestCase):
    def test_default_split_is_disjoint(self):
        for pilot in (False, True):
            cfg = chips.default_config("x", pilot=pilot)
            chips.check_split(cfg)
            self.assertFalse(set(cfg.train) & (set(cfg.val) | set(cfg.test)))
        full = chips.default_config("x")
        self.assertEqual(len(full.places()), 32)

    def test_overlap_rejected(self):
        cfg = chips.DatasetConfig("x", train=["a", "b"], val=["c"], test=["b"])
        with self.assertRaises(ValueError):
            chips.check_split(cfg)


class BarangaySplitTests(unittest.TestCase):
    def test_stable_and_proportioned(self):
        ids = [f"b{i}" for i in range(20)]
        a = chips.barangay_splits("bacolod", ids, 0.15, 0.10)
        b = chips.barangay_splits("bacolod", list(reversed(ids)), 0.15, 0.10)
        self.assertEqual(a, b)  # order of input does not matter
        counts = {k: list(a.values()).count(k) for k in ("train", "val", "test")}
        self.assertEqual(counts, {"test": 3, "val": 2, "train": 15})
        small = chips.barangay_splits("candoni", ["x", "y", "z"], 0.15, 0.10)
        self.assertEqual(sorted(small.values()), ["test", "train", "val"])  # at least one of each

    def test_extend_keeps_config(self):
        with tempfile.TemporaryDirectory() as d, unittest.mock.patch.object(chips, "DATASETS_DIR", Path(d)):
            cfg = chips.starter_config("negros")
            self.assertEqual(cfg.split_by, "barangay")
            self.assertIn("candoni", cfg.lgus)
            (Path(d) / "negros").mkdir()
            import json
            from dataclasses import asdict

            (Path(d) / "negros" / "config.json").write_text(json.dumps(asdict(cfg)))
            again = chips.load_config("negros")
            self.assertEqual(again.lgus, cfg.lgus)
            self.assertEqual(again.places(), cfg.lgus)

    def test_chips_of_different_splits_never_overlap(self):
        # two side-by-side barangays densely covered with OSM roofs, one train and one test
        west, south = 122.95, 10.66
        a_poly = box(west, south, west + 0.01, south + 0.01)
        b_poly = box(west + 0.01, south, west + 0.02, south + 0.01)
        feats = [{"properties": {"id": i, "name": i}, "geometry": shapely.geometry.mapping(g)}
                 for i, g in (("a", a_poly), ("b", b_poly))]
        roofs = [(box(x, y, x + 0.00008, y + 0.00008), OSM, None)
                 for x in np.arange(west, west + 0.02, 0.0004) for y in np.arange(south, south + 0.01, 0.0004)]
        fp = footprints(roofs)
        cfg = chips.DatasetConfig("t", split_by="barangay", lgus=["x"], per_lgu=40, neg_frac=0.0)
        import random

        with unittest.mock.patch.object(chips.state, "load_barangay_features", return_value=feats), \
                unittest.mock.patch.object(chips, "barangay_splits", return_value={"a": "train", "b": "test"}):
            plans, _ = chips.plan_place(cfg, "x", fp, np.ones(len(fp), bool), random.Random(0))
        train = [p for p in plans if p.split == "train"]
        test = [p for p in plans if p.split == "test"]
        self.assertTrue(train and test)
        hx, hy = chips.chip_half_deg(south, cfg.zoom, cfg.chip_px)
        for p in train:
            for q in test:
                self.assertTrue(abs(p.lon - q.lon) > 2 * hx or abs(p.lat - q.lat) > 2 * hy)


class YoloLabelTests(unittest.TestCase):
    def test_round_trip(self):
        spec = WindowSpec(122.95, 10.66, zoom=19, size_px=640)
        west, south, east, north = spec.bounds_lonlat()
        w, h = east - west, north - south
        roof = box(west + 0.2 * w, south + 0.3 * h, west + 0.4 * w, south + 0.5 * h)
        line = _polygon_to_yolo_seg(roof, spec)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.txt"
            p.write_text("\n".join(line))
            (poly,) = read_yolo_polygons(p, 640)
        x0, y0, x1, y1 = poly.bounds
        self.assertAlmostEqual(x0, 128, delta=1.5)
        self.assertAlmostEqual(x1, 256, delta=1.5)
        self.assertAlmostEqual(y0, 320, delta=1.5)  # y grows downward in the image
        self.assertAlmostEqual(y1, 448, delta=1.5)


class MatchTests(unittest.TestCase):
    def test_tp_and_merged(self):
        labels = [box(0, 0, 10, 10), box(12, 0, 22, 10), box(50, 50, 60, 60)]
        preds = [box(0, 0, 22, 10), box(51, 51, 60, 60), box(80, 80, 90, 90)]
        tp, merged = match(preds, labels)
        self.assertEqual((tp, merged), (1, 1))  # the blob covers two roofs but matches neither at IoU 0.5


class FakeInstanceDetector:
    """Every bright blob becomes one instance (like a YOLO-seg model)."""

    name = "fake-inst"
    m_per_px = 0.30
    tile_px = 160
    overlap_frac = 0.2
    threshold = 0.5

    def predict_instances(self, rgb):
        import cv2
        from shapely.geometry import Polygon

        mask = (rgb.mean(axis=2) > 200).astype(np.uint8)
        cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        return [(Polygon(c.reshape(-1, 2) + 0.5), 0.9) for c in cnts if len(c) >= 3 and cv2.contourArea(c) > 4]

    def describe(self):
        return self.name


class InstanceScanTests(unittest.TestCase):
    def test_adjacent_houses_stay_apart_and_seams_do_not_duplicate(self):
        from ml.buildings.scan.test_scan import FakeImagery
        from unittest import mock

        from ml.buildings.scan import runner

        lat0 = 10.45
        m = 1 / 111_320.0
        brgy = box(122.840, lat0, 122.8425, lat0 + 0.0025)
        # two houses 1 m apart, and one long building that crosses several tiles
        a = box(122.8410, lat0 + 0.0010, 122.8410 + 8 * m, lat0 + 0.0010 + 8 * m)
        b = box(122.8410 + 9 * m, lat0 + 0.0010, 122.8410 + 17 * m, lat0 + 0.0010 + 8 * m)
        long_ = box(122.8402, lat0 + 0.0020, 122.8402 + 120 * m, lat0 + 0.0020 + 10 * m)
        zoom = target_zoom(FakeInstanceDetector.m_per_px, lat0, 19)
        imagery = ImagerySource("fake", FakeImagery([a, b, long_], zoom), max_zoom=19)
        with mock.patch.object(runner, "baseline_in_polygon", return_value=[]):
            res = scan_barangay(brgy, FakeInstanceDetector(), imagery)
        cents = [d["geom"].centroid for d in res.detections]
        self.assertTrue(any(a.buffer(m).contains(c) for c in cents))
        self.assertTrue(any(b.buffer(m).contains(c) for c in cents))
        # the long building is cut by tile edges into pieces, but no piece is reported twice
        pieces = [d for d in res.detections if long_.buffer(m).contains(d["geom"].centroid)]
        self.assertGreaterEqual(len(pieces), 1)
        areas = sorted(round(p["area_m2"]) for p in pieces)
        self.assertEqual(len(areas), len(set(zip(areas, [round(p["lon"], 6) for p in pieces]))))
        self.assertTrue(all(d["score"] == 0.9 for d in res.detections))

    def test_dedupe_keeps_higher_score(self):
        g1, g2, g3 = box(0, 0, 10, 10), box(1, 0, 11, 10), box(20, 0, 30, 10)
        out = dedupe_instances([(g1, 0.5), (g2, 0.9), (g3, 0.4)])
        self.assertEqual([s for _, s in out], [0.9, 0.4])


class FakeMaskDetector:
    name = "fake-mask"
    m_per_px = 0.5
    tile_px = 64
    overlap_frac = 0.25
    threshold = 0.5

    def predict(self, rgb):
        return (rgb.mean(axis=2) > 200).astype(np.float32)


class PredictChipTests(unittest.TestCase):
    def test_semantic_model_at_coarser_resolution(self):
        img = np.full((160, 160, 3), 30, np.uint8)
        img[40:80, 60:120] = 230  # a 40x60 px roof at 0.25 m/px
        polys = predict_chip(FakeMaskDetector(), img, chip_mpp=0.25)
        self.assertEqual(len(polys), 1)
        self.assertIsNone(polys[0][1])  # mask models have no per-building score
        x0, y0, x1, y1 = polys[0][0].bounds
        self.assertAlmostEqual(x0, 60, delta=3)
        self.assertAlmostEqual(x1, 120, delta=3)
        self.assertAlmostEqual(y1 - y0, 40, delta=4)


class ThresholdTests(unittest.TestCase):
    def test_score_filters_by_confidence(self):
        from ml.buildings.finetune.evaluate import _score

        labels = [box(0, 0, 10, 10), box(20, 0, 30, 10)]
        preds = [(box(0, 0, 10, 10), 0.9), (box(20, 0, 30, 10), 0.08), (box(50, 50, 60, 60), 0.05)]
        low = _score([(preds, labels)], 0.05)
        high = _score([(preds, labels)], 0.5)
        self.assertEqual((low["true_positives"], low["predictions"]), (2, 3))
        self.assertEqual((high["true_positives"], high["predictions"]), (1, 1))
        self.assertGreater(low["f1"], high["f1"])


class ResultsCsvTests(unittest.TestCase):
    def test_parse(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "results.csv"
            p.write_text(
                "                  epoch,      train/seg_loss,  metrics/mAP50(M)\n"
                "                      1,             2.5,              0.31\n"
                "                      2,             2.1,              0.42\n"
            )
            rows = read_results(Path(d))
        self.assertEqual([r["epoch"] for r in rows], [1.0, 2.0])
        self.assertEqual(rows[-1]["metrics/mAP50(M)"], 0.42)


if __name__ == "__main__":
    unittest.main()
