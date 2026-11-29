from __future__ import annotations

import unittest

import numpy as np
from shapely.geometry import box

import building_class_model as bcm


def _scene(n: int = 60, seed: int = 3):
    rng = np.random.default_rng(seed)
    xy = rng.uniform(0, 400, size=(n, 2))
    areas = rng.uniform(15, 600, size=n)
    geoms = [box(x, y, x + 8, y + 6) for x, y in xy]
    ev = np.full(n, -1, dtype=np.int8)
    ev[:20] = rng.integers(0, len(bcm.GROUPS), size=20)
    return xy, areas, geoms, ev


class FeatureTests(unittest.TestCase):
    def test_matrix_shape_and_finite(self) -> None:
        xy, areas, geoms, ev = _scene()
        X = bcm.build_features(xy, areas, bcm.shape_features(geoms), np.full(len(xy), 120.0), np.zeros(len(xy)), ev)
        self.assertEqual(X.shape, (len(xy), len(bcm.FEATURES)))
        self.assertTrue(np.isfinite(X).all())

    def test_a_building_never_counts_its_own_evidence(self) -> None:
        xy = np.array([[0.0, 0.0], [500.0, 500.0]])
        areas = np.array([100.0, 100.0])
        geoms = [box(0, 0, 10, 10), box(500, 500, 510, 510)]
        ev = np.array([1, -1], dtype=np.int8)  # only the first is evidenced (commercial)
        X = bcm.build_features(xy, areas, bcm.shape_features(geoms), np.array([50.0, 50.0]), np.zeros(2), ev)
        col = {name: i for i, name in enumerate(bcm.FEATURES)}
        self.assertEqual(X[0, col["commercial_100"]], 0.0)
        self.assertEqual(X[0, col["commercial_share_100"]], 0.0)
        # The unevidenced one sees it from 700 m away: distance feature is log10(~707) and no one within 300 m.
        self.assertAlmostEqual(X[1, col["dist_commercial"]], np.log10(np.hypot(500, 500)), places=2)
        self.assertEqual(X[1, col["commercial_300"]], 0.0)

    def test_evidence_features_follow_neighbours(self) -> None:
        xy = np.array([[0.0, 0.0], [30.0, 0.0], [60.0, 0.0]])
        geoms = [box(x, 0, x + 8, 8) for x, _ in xy]
        ev = np.array([-1, 2, 2], dtype=np.int8)  # two industrial neighbours
        X = bcm.build_features(xy, np.full(3, 64.0), bcm.shape_features(geoms), np.full(3, 80.0), np.zeros(3), ev)
        col = {name: i for i, name in enumerate(bcm.FEATURES)}
        self.assertGreater(X[0, col["industrial_100"]], 0.0)
        self.assertAlmostEqual(X[0, col["industrial_share_100"]], 1.0)
        self.assertAlmostEqual(X[0, col["dist_industrial"]], np.log10(30.0), places=3)


class ModelTests(unittest.TestCase):
    def test_json_forest_matches_scikit_learn(self) -> None:
        from sklearn.ensemble import RandomForestClassifier

        rng = np.random.default_rng(1)
        X = rng.normal(size=(400, len(bcm.FEATURES)))
        y = (X[:, 0] > 0).astype(int) + 2 * (X[:, 3] > 0.5).astype(int)
        y = np.minimum(y, len(bcm.GROUPS) - 1)
        rf = RandomForestClassifier(n_estimators=8, max_leaf_nodes=40, random_state=0).fit(X, y)
        model = bcm.forest_to_json(rf, {})
        for t in model["trees"]:
            for k in ("left", "right", "feature"):
                t[k] = np.asarray(t[k], dtype=np.int32)
            t["threshold"] = np.asarray(t["threshold"])
            t["proba"] = np.asarray(t["proba"])
        got = bcm.predict_proba(model, X)
        want = np.zeros_like(got)
        want[:, rf.classes_] = rf.predict_proba(X)
        self.assertTrue(np.allclose(got, want, atol=2e-3))

    def test_apply_only_replaces_guesses_above_threshold(self) -> None:
        class Stub:
            pass

        # A stub forest whose single "tree" is a leaf giving fixed probabilities per call.
        leaf = {"left": np.array([-1], dtype=np.int32), "right": np.array([-1], dtype=np.int32), "feature": np.array([-2], dtype=np.int32),
                "threshold": np.array([0.0]), "proba": np.array([[0.05, 0.9, 0.03, 0.02]])}
        model = {"trees": [leaf]}
        X = np.zeros((4, len(bcm.FEATURES)))
        sources = ["unknown", "morph_residential", "overture", "osm_landuse"]
        current = ["unknown", "residential", "house", "residential"]
        idx, groups = bcm.apply_model(model, X, sources, current, min_prob_unknown=0.6, min_prob_switch=0.85)
        self.assertEqual(idx.tolist(), [0, 1])
        # Non-residential calls on unknowns need the stricter bar.
        idx, _ = bcm.apply_model(model, X, sources, current, min_prob_unknown=0.6, min_prob_switch=0.95)
        self.assertEqual(idx.tolist(), [])  # verified and land-use classes are never touched
        self.assertEqual([bcm.GROUPS[g] for g in groups], ["commercial", "commercial"])
        idx, _ = bcm.apply_model(model, X, sources, current, min_prob_unknown=0.95, min_prob_switch=0.95)
        self.assertEqual(idx.tolist(), [])

    def test_no_calls_without_evidenced_neighbours(self) -> None:
        leaf = {"left": np.array([-1], dtype=np.int32), "right": np.array([-1], dtype=np.int32), "feature": np.array([-2], dtype=np.int32),
                "threshold": np.array([0.0]), "proba": np.array([[0.0, 1.0, 0.0, 0.0]])}
        X = np.zeros((1, len(bcm.FEATURES)))
        for g in bcm.GROUPS:
            X[0, bcm.FEATURES.index(f"dist_{g}")] = 3.0  # nearest evidenced building 1 km away
        idx, _ = bcm.apply_model({"trees": [leaf]}, X, ["unknown"], ["unknown"], min_prob_unknown=0.5, min_prob_switch=0.5)
        self.assertEqual(idx.tolist(), [])

    def test_group_mapping(self) -> None:
        self.assertEqual(bcm.group_of_class("house"), "residential")
        self.assertEqual(bcm.group_of_class("School"), "institutional")
        self.assertIsNone(bcm.group_of_class("unknown"))
        self.assertIsNone(bcm.group_of_class("ancillary"))


if __name__ == "__main__":
    unittest.main()
