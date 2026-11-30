import unittest

import numpy as np

from model import mode_choice as MC
from model.network import MODES
from model.skims import Skims


def toy_skims(n=3):
    rng = np.random.default_rng(0)
    t = {m: rng.uniform(5, 40, (n, n)) for m in MODES}
    d = {m: rng.uniform(0.5, 4.0, (n, n)) for m in MODES}
    c = {m: rng.uniform(0, 60, (n, n)) for m in MODES}
    av = {m: np.ones((n, n), bool) for m in MODES}
    return Skims(time=t, ivt=t, dist=d, cost=c, available=av)


class SegmentChoiceTests(unittest.TestCase):
    def test_probabilities_sum_to_one_and_follow_ownership(self):
        sk = toy_skims()
        asc = {"walk": 0.0, "motorcycle": 0.5, "tricycle": 0.0, "car": 0.3, "puv": 0.2}
        seg = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.5, 0.3, 0.2]])
        P, ls = MC.choice(sk, asc, -0.04, -0.05, seg)
        total = sum(P[m] for m in MODES)
        np.testing.assert_allclose(total, 1.0, atol=1e-9)
        # zone 0 has no vehicles, zone 1 all cars: car share far higher from zone 1
        self.assertLess(P["car"][0].mean() * 5, P["car"][1].mean())
        self.assertEqual(ls.shape, (3, 3))

    def test_without_segments_matches_the_single_household_model(self):
        sk = toy_skims()
        asc = {"walk": 0.0, "motorcycle": 0.5, "tricycle": 0.0, "car": 0.3, "puv": 0.2}
        P1, ls1 = MC.choice(sk, asc, -0.04, -0.05, None)
        P2, ls2 = MC.probabilities(MC.utilities(sk, asc, -0.04, -0.05))
        np.testing.assert_allclose(P1["car"], P2["car"])
        np.testing.assert_allclose(ls1, ls2)

    def test_calibration_hits_targets_with_segments(self):
        sk = toy_skims(4)
        od = np.full((4, 4), 100.0)
        seg = np.array([[0.8, 0.15, 0.05]] * 4)
        targets = {"walk": 0.3, "motorcycle": 0.25, "tricycle": 0.15, "car": 0.1, "puv": 0.2}
        asc, rep = MC.calibrate_asc(sk, od, {m: 0.0 for m in MODES}, targets, -0.04, -0.05, rounds=60, seg=seg)
        self.assertLess(rep["max_share_error"], 0.01)


if __name__ == "__main__":
    unittest.main()
