import struct
import tempfile
import unittest
from pathlib import Path

import numpy as np

from estimate_building_electrification import (
    MAGIC_BPOP,
    PIXEL,
    REMOTE_M,
    classify,
    footprint_max,
    grid_window,
    lit_distance,
    lit_since,
    lookup,
    read_sorted_table,
    scale_u8,
)

NAN = np.nan


class FootprintMaxTests(unittest.TestCase):
    def setUp(self):
        # one layer, 4x4 grid starting at (west=0, north=0); pixel (1,1) holds 0.9, (2,2) nodata
        self.stack = np.full((1, 4, 4), 0.1, dtype=np.float32)
        self.stack[0, 1, 1] = 0.9
        self.stack[0, 2, 2] = NAN

    def test_takes_the_highest_pixel_touching_the_footprint(self):
        # a tiny footprint inside pixel (0,0): the 15 m buffer reaches pixel (1,1) diagonally
        b = np.array([[0.4 * PIXEL, -0.6 * PIXEL, 0.6 * PIXEL, -0.4 * PIXEL]])
        out = footprint_max(b, self.stack, 0.0, 0.0, 0.0)
        self.assertAlmostEqual(float(out[0, 0]), 0.9, places=5)

    def test_nodata_only_gives_nan(self):
        stack = np.full((1, 2, 2), NAN, dtype=np.float32)
        b = np.array([[0.4 * PIXEL, -0.6 * PIXEL, 0.6 * PIXEL, -0.4 * PIXEL]])
        self.assertTrue(np.isnan(footprint_max(b, stack, 0.0, 0.0, 0.0)[0, 0]))

    def test_outside_the_grid_gives_nan(self):
        b = np.array([[10 * PIXEL, -11 * PIXEL, 11 * PIXEL, -10 * PIXEL]])
        self.assertTrue(np.isnan(footprint_max(b, self.stack, 0.0, 0.0, 0.0)[0, 0]))


class ClassTests(unittest.TestCase):
    def test_classes(self):
        ls = np.array([0.9, 0.3, 0.1, 0.1, NAN, NAN, 0.95])
        dist = np.array([0.0, 200.0, 300.0, REMOTE_M + 1, 400.0, REMOTE_M * 3, 0.0])
        post = np.array([False] * 6 + [True])
        self.assertEqual(list(classify(ls, dist, post)), [2, 3, 4, 5, 0, 6, 1])

    def test_lit_since(self):
        s = np.array([[0.1, 0.9, 0.9, 0.9],
                      [0.6, 0.9, 0.1, 0.9],
                      [0.7, 0.9, 0.9, 0.2]])  # 3 years x 4 buildings
        self.assertEqual(list(lit_since(s)), [2, 1, 3, 0])

    def test_scale_u8(self):
        self.assertEqual(list(scale_u8(np.array([0.0, 1.0, 0.5, NAN]))), [0, 250, 125, 255])


class DistanceTests(unittest.TestCase):
    def test_distance_to_nearest_lit_pixel(self):
        g = np.zeros((1, 50), dtype=np.float32)
        g[0, 0] = 0.8
        d = lit_distance(g, 0.0)
        step = PIXEL * 111_320.0
        self.assertAlmostEqual(float(d[0, 10]), 10 * step, delta=1)
        self.assertEqual(float(d[0, 0]), 0.0)

    def test_no_light_at_all(self):
        self.assertTrue(np.isinf(lit_distance(np.zeros((3, 3), dtype=np.float32), 10.0)).all())

    def test_grid_window(self):
        origin = (100.0, 20.0, 3600, 3600)  # 1 degree square
        self.assertEqual(grid_window(origin, (100.5, 19.5, 101.5, 20.5)), (1800, 0, 1800, 1800))


class TableTests(unittest.TestCase):
    def test_round_trip_lookup(self):
        ids = np.array([[0] * 15 + [1], [0] * 15 + [5], [1] + [0] * 15], dtype="u1")
        vals = np.array([10, 50, 70], dtype="<u2")
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.bin"
            p.write_bytes(struct.pack("<4I", MAGIC_BPOP, 1, 3, 10) + ids.tobytes() + vals.tobytes())
            table = read_sorted_table(p, MAGIC_BPOP, "<u2")
        keys = np.array([[1] + [0] * 15, [9] * 16, [0] * 15 + [1]], dtype="u1")
        self.assertEqual(list(lookup(table, keys, -1)), [70, -1, 10])


if __name__ == "__main__":
    unittest.main()
