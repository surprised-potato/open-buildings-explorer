import struct
import tempfile
import unittest
from pathlib import Path

import numpy as np

import estimate_building_socio as ebs


class CalibrationTests(unittest.TestCase):
    def test_offset_reproduces_the_lgu_mean(self):
        rng = np.random.default_rng(1)
        w = rng.uniform(0.5, 3.0, 500)
        rank = ebs.weighted_rank(rng.uniform(0, 1, 500), w)
        st = ebs.POV_SLOPE * (0.5 - rank)
        p = ebs.sigmoid(ebs.solve_offset(0.243, None, w, st) + st)
        self.assertAlmostEqual(float((w * p).sum() / w.sum()), 0.243, places=4)
        # poorer (low-rank) buildings are more likely poor
        self.assertGreater(p[np.argmin(rank)], p[np.argmax(rank)])

    def test_weighted_rank_ties_and_range(self):
        r = ebs.weighted_rank(np.array([1.0, 1.0, 2.0, 3.0]), np.array([1.0, 1.0, 1.0, 1.0]))
        self.assertAlmostEqual(r[0], r[1])
        self.assertTrue(np.all((r > 0) & (r < 1)))
        self.assertLess(r[0], r[2])

    def test_private_fleet_removes_for_hire(self):
        veh = {"by_type": {"cars": 100, "utility_vehicles": 50, "service_utility_vehicle": 10, "motorcycles_tricycles": 300},
               "by_classification": {"for_hire": 100}}
        cars, motos = ebs.private_fleet(veh)
        self.assertAlmostEqual(cars, 160 - 35)
        self.assertAlmostEqual(motos, 300 - 60)


class FileTests(unittest.TestCase):
    def test_bpop_round_trip_and_lookup(self):
        ids = np.array([bytes([i]) * 16 for i in (1, 2, 3)], dtype="V16")
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "b.bin"
            p.write_bytes(struct.pack("<4I", ebs.MAGIC_BPOP, 1, 3, 10) + ids.tobytes()
                          + np.array([15, 0, 40], "<u2").tobytes() + np.array([0, 0, 1], "<u2").tobytes())
            got_ids, res, bidx = ebs.read_bpop(p)
        self.assertEqual(list(res), [1.5, 0.0, 4.0])
        self.assertEqual(list(bidx), [0, 0, 1])
        vals = ebs.lookup((ids[[0, 2]], np.array([10.0, 30.0])), got_ids)
        self.assertEqual(list(vals), [10.0, 0.0, 30.0])


if __name__ == "__main__":
    unittest.main()
