import unittest

import numpy as np

from estimate_building_population import distribute, distribute_by_cell


class DistributeTests(unittest.TestCase):
    def test_totals_match_the_census_and_follow_weights(self):
        brgy = np.array([0, 0, 0, 1, 1, -1])
        w = np.array([1.0, 3.0, 0.0, 2.0, 2.0, 5.0])
        res = distribute(brgy, w, [100.0, 40.0])
        self.assertAlmostEqual(res[brgy == 0].sum(), 100.0)
        self.assertAlmostEqual(res[brgy == 1].sum(), 40.0)
        self.assertAlmostEqual(res[1] / res[0], 3.0)
        self.assertEqual(res[2], 0.0)       # no home weight, no residents
        self.assertEqual(res[5], 0.0)       # outside every barangay

    def test_zero_residents_when_a_barangay_has_no_habitable_buildings(self):
        res = distribute(np.array([0, 0]), np.array([0.0, 0.0]), [10.0])
        self.assertEqual(list(res), [0.0, 0.0])



class DistributeByCellTests(unittest.TestCase):
    def test_cell_totals_are_kept_and_follow_weights(self):
        cell = np.array([0, 0, 2, 2, 2, -1])
        w = np.array([1.0, 3.0, 0.0, 0.0, 0.0, 9.0])
        pop = np.array([40.0, 7.0, 30.0])
        res = distribute_by_cell(cell, w, pop)
        self.assertAlmostEqual(res[:2].sum(), 40.0)
        self.assertAlmostEqual(res[1] / res[0], 3.0)
        self.assertEqual(list(res[2:5]), [0.0, 0.0, 0.0])     # commercial/non-res only: 0 residents
        self.assertEqual(res[5], 0.0)                         # off the grid
        self.assertAlmostEqual(res.sum(), 40.0)               # cells 1 & 2 have no habitable buildings

    def test_empty_input(self):
        self.assertEqual(len(distribute_by_cell(np.array([], dtype=np.int64), np.array([]), np.array([1.0]))), 0)


if __name__ == "__main__":
    unittest.main()
