import json
import random
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.power_grid.corridor_linker import reconstruct_corridors  # noqa: E402
from ml.power_grid.curate_detection import curate_power_feature  # noqa: E402
from ml.power_grid.geo_utils import WindowSpec, assign_ph_split, planar_dist_m  # noqa: E402
from ml.power_grid.imagery import is_usable_chip  # noqa: E402


class PowerMlPipelineTests(unittest.TestCase):
    def test_window_spec_roundtrip_and_splits(self):
        spec = WindowSpec(122.9509, 10.6765, zoom=18, size_px=640)
        px, py = spec.lonlat_to_px(122.9512, 10.6768)
        lon2, lat2 = spec.px_to_lonlat(px, py)
        self.assertLess(planar_dist_m(122.9512, 10.6768, lon2, lat2), 0.25)

        yb = spec.yolo_bbox_around(122.9509, 10.6765, 24.0)
        self.assertIsNotNone(yb)
        assert yb is not None
        self.assertAlmostEqual(yb[0], 0.5, places=2)
        self.assertAlmostEqual(yb[1], 0.5, places=2)

        # Disjoint geographic splits
        self.assertEqual(assign_ph_split(122.95, 10.67), "test")   # Bacolod (Negros)
        self.assertEqual(assign_ph_split(122.56, 10.72), "val")    # Iloilo (Panay)
        self.assertEqual(assign_ph_split(123.89, 10.31), "val")    # Cebu
        self.assertEqual(assign_ph_split(121.00, 14.60), "train")  # Luzon

    def test_usable_chip_rejects_blank_gray_and_cloudy(self):
        rng = np.random.default_rng(42)
        good = rng.integers(25, 200, size=(640, 640, 3), dtype=np.uint8)
        self.assertTrue(is_usable_chip(good))

        gray_placeholder = np.full((640, 640, 3), 204, dtype=np.uint8)
        self.assertFalse(is_usable_chip(gray_placeholder))

        cloudy = np.full((640, 640, 3), 240, dtype=np.uint8)
        cloudy[:50, :50] = 40
        self.assertFalse(is_usable_chip(cloudy))

    def test_curate_approve_and_reject_with_marker_suffix(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            osm_path = tmp / "power.json"
            osm_path.write_text(json.dumps({"nodes": [], "ways": [], "areas": []}), encoding="utf-8")
            sources_dir = tmp / "sources"
            sources_dir.mkdir()
            overrides_dir = tmp / "overrides"
            ml_dir = tmp / "ml"
            served_geo = tmp / "power_grid.geojson"
            served_meta = tmp / "power_grid_meta.json"

            (sources_dir / "ml_power_v1.geojson").write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "geometry": {
                                    "type": "Polygon",
                                    "coordinates": [
                                        [
                                            [122.95, 10.67],
                                            [122.951, 10.67],
                                            [122.951, 10.671],
                                            [122.95, 10.67],
                                        ]
                                    ],
                                },
                                "properties": {
                                    "id": "ml/substation/0001",
                                    "kind": "substation",
                                    "source": "ml_detected",
                                    "confidence": "inferred",
                                },
                            },
                            {
                                "type": "Feature",
                                "geometry": {"type": "Point", "coordinates": [122.96, 10.68]},
                                "properties": {
                                    "id": "ml/tower/0099",
                                    "kind": "tower",
                                    "source": "ml_detected",
                                    "confidence": "inferred",
                                },
                            },
                        ],
                    }
                ),
                encoding="utf-8",
            )

            # Approve via #marker ID -> strips #marker and promotes polygon to power_manual.geojson
            res_app = curate_power_feature(
                "ml/substation/0001#marker",
                "approve",
                osm_power_path=osm_path,
                sources_dir=sources_dir,
                overrides_dir=overrides_dir,
                ml_dir=ml_dir,
                served_geojson_path=served_geo,
                served_meta_path=served_meta,
            )
            self.assertEqual(res_app["action"], "approve")
            manual = json.loads((overrides_dir / "_region" / "power_manual.geojson").read_text(encoding="utf-8"))
            self.assertEqual(len(manual["features"]), 1)
            self.assertEqual(manual["features"][0]["properties"]["confidence"], "verified")

            # Reject tower -> suppressed & logged to hard_negatives_feedback.json
            curate_power_feature(
                "ml/tower/0099",
                "reject",
                osm_power_path=osm_path,
                sources_dir=sources_dir,
                overrides_dir=overrides_dir,
                ml_dir=ml_dir,
                served_geojson_path=served_geo,
                served_meta_path=served_meta,
            )
            fb = json.loads((ml_dir / "hard_negatives_feedback.json").read_text(encoding="utf-8"))
            self.assertEqual(len(fb), 1)
            self.assertEqual(fb[0]["id"], "ml/tower/0099")

            final_fc = json.loads(served_geo.read_text(encoding="utf-8"))
            final_ids = {f["properties"]["id"] for f in final_fc["features"]}
            self.assertNotIn("ml/tower/0099", final_ids)
            self.assertIn("manual/approved_ml_substation_0001", final_ids)

    def test_real_negros_corridor_recovery_with_dropouts_and_clutter(self):
        """Feed real Negros HV line vertices with 10% missed towers + 30% random urban clutter."""
        served = REPO_ROOT / "public" / "data" / "_region" / "power_grid.geojson"
        fc = json.loads(served.read_text(encoding="utf-8"))

        # Pick multi-tower Negros HV corridors (>= 8 vertices, span lengths in 80..520 m)
        corridors = []
        for f in fc["features"]:
            p = f["properties"]
            if p.get("kind") == "line" and p.get("voltage_tier") in ("138", "230+"):
                coords = f["geometry"]["coordinates"]
                if len(coords) >= 10:
                    corridors.append(coords)
            if len(corridors) >= 6:
                break
        self.assertGreaterEqual(len(corridors), 3)

        rng = random.Random(12345)
        true_pts: list[tuple[float, float]] = []
        dets: list[dict] = []

        for c_idx, coords in enumerate(corridors):
            # Deduplicate vertices closer than 70 m
            clean = [coords[0]]
            for pt in coords[1:]:
                if planar_dist_m(clean[-1][0], clean[-1][1], pt[0], pt[1]) >= 75.0:
                    clean.append(pt)
            if len(clean) < 6:
                continue
            for idx, (lon, lat) in enumerate(clean):
                true_pts.append((lon, lat))
                # Drop 10% of interior towers (never two adjacent) to test 1-skip gap bridging
                if 1 < idx < len(clean) - 2 and idx % 10 == 4:
                    continue
                dets.append({"id": f"ml/t/{c_idx}_{idx}", "lon": lon, "lat": lat, "conf": 0.72})

        # Inject 35% random false-positive clutter detections across the bbox
        n_clutter = max(25, int(0.35 * len(true_pts)))
        clutter_ids: set[str] = set()
        for k in range(n_clutter):
            lon = rng.uniform(122.90, 123.35)
            lat = rng.uniform(10.10, 10.90)
            if all(planar_dist_m(lon, lat, tx, ty) > 650.0 for tx, ty in true_pts):
                cid = f"ml/clutter/{k}"
                clutter_ids.add(cid)
                dets.append({"id": cid, "lon": lon, "lat": lat, "conf": 0.55})

        res = reconstruct_corridors(dets)
        kept_ids = {f["properties"]["id"] for f in res["towers"]}
        surviving_clutter = kept_ids & clutter_ids

        # Clutter survival must be < 5%, while >= 85% of detected real corridor towers stay linked
        self.assertLessEqual(len(surviving_clutter), max(1, int(0.05 * len(clutter_ids))))
        real_det_ids = {d["id"] for d in dets if d["id"] not in clutter_ids}
        recall = len(kept_ids & real_det_ids) / max(1, len(real_det_ids))
        self.assertGreaterEqual(recall, 0.85)
        self.assertGreaterEqual(len(res["lines"]), len(corridors))


if __name__ == "__main__":
    unittest.main()
