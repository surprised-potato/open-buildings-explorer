import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_cropland as bc  # noqa: E402


class CroplandCellTests(unittest.TestCase):
    def test_hectares_and_threshold(self):
        # 50 x 50 pixels at 0.0001 deg (~11 m): one full cell of cropland, one cell with a few pixels.
        arr = np.zeros((50, 50), dtype=np.uint8)
        arr[0:25, 0:25] = 40
        arr[30:32, 30:32] = 40  # 4 pixels, far below 0.5 ha
        cells, dropped_ha, dropped_n = bc.cropland_cells(arr, 123.0, 10.5, 0.0001)
        self.assertEqual(len(cells), 1)
        self.assertEqual(dropped_n, 1)
        pixel_ha = (0.0001 * 111320) ** 2 * 0.9850 / 10000  # cos(10.5 deg) ~ 0.9833, close enough
        self.assertAlmostEqual(cells[0][2], 625 * pixel_ha, delta=625 * pixel_ha * 0.01)
        self.assertGreater(dropped_ha, 0)

    def test_hectares_conserved(self):
        arr = np.zeros((60, 60), dtype=np.uint8)
        arr[5:55, 5:55] = 40
        cells, dropped_ha, _ = bc.cropland_cells(arr, 123.0, 10.5, 0.0001, min_ha=0.0)
        total = sum(c[2] for c in cells)
        px_ha = (0.0001 * 111320) ** 2 / 10000
        self.assertAlmostEqual(total, 2500 * px_ha, delta=2500 * px_ha * 0.02)

    def test_other_classes_ignored(self):
        arr = np.full((25, 25), 10, dtype=np.uint8)
        cells, _, n = bc.cropland_cells(arr, 123.0, 10.5, 0.0001)
        self.assertEqual((cells, n), ([], 0))


if __name__ == "__main__":
    unittest.main()
