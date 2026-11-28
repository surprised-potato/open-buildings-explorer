#!/usr/bin/env python3
"""Unit tests for the first-seen year estimate (synthetic 4 m rasters, no downloads)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import estimate_building_first_seen as bfs  # noqa: E402
from fetch_open_buildings_temporal import utm51  # noqa: E402

HI, LO = 220, 20  # confidence 0.88 and 0.08 (x250)


def series(*years_built: int) -> np.ndarray:
    """(8,1,1) stack built in the given years."""
    return np.array([[[HI if y in years_built else LO]] for y in bfs.YEARS], dtype=np.uint8)


class TestFirstYearGrid(unittest.TestCase):
    def test_codes(self) -> None:
        code = lambda *ys: int(bfs.first_year_grid(series(*ys))[0, 0])
        self.assertEqual(code(*bfs.YEARS), 1)  # built all along: by 2016
        self.assertEqual(code(2019, 2020, 2021, 2022, 2023), 4)  # 2019
        self.assertEqual(code(2023), 8)
        self.assertEqual(code(2016, 2017), 0)  # gone by 2023 (demolished, or noise)
        # an old building with one weak year stays "by 2016" (not "new in 2021")
        self.assertEqual(code(2016, 2017, 2018, 2019, 2021, 2022, 2023), 1)
        # a one-year blip in 2016 does not make a 2021 building "by 2016"
        self.assertEqual(code(2016, 2021, 2022, 2023), 6)

    def test_confidence_drift_is_not_new(self) -> None:
        # downtown: confidence 0.4 for years, then 0.7 from 2021 (the model's drift) -> already there
        s = np.array([[[100]]] * 5 + [[[175]]] * 3, dtype=np.uint8)
        self.assertEqual(int(bfs.first_year_grid(s)[0, 0]), 1)
        # truly new: 0.05 until 2019, 0.3 in 2020 (under construction), 0.8 after
        s = np.array([[[12]]] * 4 + [[[75]]] + [[[200]]] * 3, dtype=np.uint8)
        self.assertEqual(int(bfs.first_year_grid(s)[0, 0]), 5)

    def test_nodata_is_not_built(self) -> None:
        s = series(*bfs.YEARS)
        s[-1] = bfs.NODATA
        self.assertEqual(int(bfs.first_year_grid(s)[0, 0]), 0)


class TestFootprintsAndSites(unittest.TestCase):
    def setUp(self) -> None:
        from shapely.geometry import box

        # 40 x 40 pixel window around a point in Bacolod, on the 4 m grid
        lon, lat = 122.95, 10.67
        x, y = utm51(lon, lat)
        x0, y1 = np.floor(x / 4) * 4, np.ceil(y / 4) * 4
        self.win = (x0, y1 - 160, x0 + 160, y1)
        self.stack = np.full((8, 40, 40), LO, dtype=np.uint8)
        self.stack[4:, 5:8, 5:8] = HI  # footprint pixels rows 5-7, cols 5-7: built 2020 (code 5)
        self.stack[6:, 20:24, 20:24] = HI  # unmapped new site, 16 px = 256 m2: first seen 2022 (code 7)
        self.stack[7:, 35, 2:4] = HI  # a 2-pixel speck: too small to be a site
        self.height = np.full((40, 40), 255, dtype=np.uint8)
        self.height[5:8, 5:8] = 14  # 7 m

        inv = bfs._utm_to_lonlat_fn()
        # the footprint as a lon/lat polygon covering pixels rows 5-7, cols 5-7 (inset 1 m)
        self.footprint = inv(box(x0 + 5 * 4 + 1, y1 - 8 * 4 + 1, x0 + 8 * 4 - 1, y1 - 5 * 4 - 1))

    def test_footprint_year_and_height(self) -> None:
        code, h, covered = bfs.footprint_codes([self.footprint], self.stack, self.height, self.win)
        self.assertEqual(int(code[0]), 5)
        self.assertEqual(int(h[0]), 14)
        self.assertTrue(covered[6, 6])
        self.assertFalse(covered[21, 21])

    def test_new_sites(self) -> None:
        _, _, covered = bfs.footprint_codes([self.footprint], self.stack, self.height, self.win)
        sites = bfs.new_sites(self.stack, self.height, covered, self.win, None)
        self.assertEqual(len(sites), 1)
        p = sites[0]["properties"]
        self.assertEqual(p["first_year"], 2022)
        self.assertEqual(p["area_m2"], 256)
        self.assertIsNone(p["height_m"])
        # the site polygon sits where the pixels are (round trip through the UTM inverse)
        from shapely.geometry import shape

        c = shape(sites[0]["geometry"]).centroid
        cx, cy = utm51(c.x, c.y)
        self.assertAlmostEqual(cx, self.win[0] + 22 * 4, delta=1.0)
        self.assertAlmostEqual(cy, self.win[3] - 22 * 4, delta=1.0)


if __name__ == "__main__":
    unittest.main()
