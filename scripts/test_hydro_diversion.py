import math
import unittest

import numpy as np

from hydro_diversion import _km, lognormal_fdc, penstock, scheme_capex_usd, select_turbine


class FlowDurationTests(unittest.TestCase):
    def test_fdc_keeps_the_mean_and_falls_with_exceedance(self):
        q = lognormal_fdc(q50=16.0, q80=10.0, q_mean=20.0)
        self.assertAlmostEqual(float(q.mean()), 20.0, places=6)
        self.assertTrue(np.all(np.diff(q) <= 1e-9))

    def test_usable_flow_never_exceeds_the_design_flow(self):
        q = lognormal_fdc(16.0, 10.0, 20.0)
        usable = np.clip(q - 2.0, 0.0, 33.0).mean()
        self.assertLess(usable, 20.0)
        self.assertGreater(usable, 0.5 * 20.0)


class PenstockAndCostTests(unittest.TestCase):
    def test_bago3_penstock_is_close_to_the_eis(self):
        # Bago 3 EIS: 36.4 m3/s, 118 m gross head, 1,219 m steel penstock of 3.3 m diameter.
        d, hf, tons = penstock(36.4, 118.0, 1219.0)
        self.assertAlmostEqual(d, 3.45, delta=0.25)
        self.assertLess(hf, 8.3)  # EIS gross - net head
        self.assertGreater(tons, 500)

    def test_bago3_capex_is_near_its_stated_cost(self):
        _, _, tons = penstock(36.4, 118.0, 1219.0)
        php = scheme_capex_usd(36.4, 34_800, 5350, tons, grid_km=3.0, road_km=1.0) * 57.0
        self.assertGreater(php, 3.0e9)
        self.assertLess(php, 5.0e9)  # EIS: about PHP 4 billion

    def test_turbine_choice(self):
        self.assertEqual(select_turbine(110, 36.4), "Francis")
        self.assertEqual(select_turbine(300, 2.0), "Pelton")
        self.assertEqual(select_turbine(20, 10.0), "Kaplan")

    def test_km(self):
        self.assertAlmostEqual(_km([123.0, 10.5], [123.0, 10.6]), 11.06, places=1)
        self.assertAlmostEqual(_km([123.0, 10.5], [123.01, 10.5]), 1.113 * math.cos(math.radians(10.5)) * 10 / 10, places=2)


if __name__ == "__main__":
    unittest.main()
