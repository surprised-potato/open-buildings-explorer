import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import employment_method as em  # noqa: E402

CONTROLS = json.loads((Path(__file__).resolve().parents[1] / "config" / "employment_controls.json").read_text())


class RlpTests(unittest.TestCase):
    def test_user_example(self):
        g = {"agriculture": 0.10, "industry": 0.35, "services": 0.55}
        e = {"agriculture": 0.30, "industry": 0.20, "services": 0.50}
        r = em.rlp(g, e)
        self.assertAlmostEqual(r["agriculture"], 1 / 3, places=6)
        self.assertAlmostEqual(r["industry"], 1.75, places=6)
        self.assertAlmostEqual(r["services"], 1.10, places=6)
        self.assertAlmostEqual(1 / r["agriculture"], 3.0, places=6)

    def test_bridge_recovers_employment_shares(self):
        g = {"agriculture": 0.10, "industry": 0.35, "services": 0.55}
        e = {"agriculture": 0.30, "industry": 0.20, "services": 0.50}
        back = em.employment_shares_from_gdp(g, em.rlp(g, e))
        for k in e:
            self.assertAlmostEqual(back[k], e[k], places=9)

    def test_bridge_applies_national_rlp_to_local_gdp(self):
        national = em.rlp({"a": 0.10, "b": 0.90}, {"a": 0.30, "b": 0.70})
        local = em.employment_shares_from_gdp({"a": 0.224, "b": 0.776}, national)
        self.assertGreater(local["a"], 0.224)  # agriculture needs more workers per peso
        self.assertAlmostEqual(sum(local.values()), 1.0, places=9)


class RakeTests(unittest.TestCase):
    def test_margins_conserved(self):
        seed = [[4, 1, 0.5], [2, 3, 1], [0.1, 0.2, 5]]
        rows = [100, 60, 40]
        cols = [90, 50, 60]
        m = em.rake(seed, rows, cols)
        for i, r in enumerate(rows):
            self.assertAlmostEqual(sum(m[i]), r, places=6)
        for j, c in enumerate(cols):
            self.assertAlmostEqual(sum(row[j] for row in m), c, places=6)

    def test_margin_mismatch_raises(self):
        with self.assertRaises(ValueError):
            em.rake([[1, 1], [1, 1]], [10, 10], [10, 5])

    def test_zero_seed_with_target_raises(self):
        with self.assertRaises(ValueError):
            em.rake([[0, 0], [1, 1]], [5, 5], [5, 5])

    def test_structural_zero_stays_zero(self):
        m = em.rake([[1, 0], [1, 1]], [6, 14], [10, 10])
        self.assertEqual(m[0][1], 0.0)


class SourceTests(unittest.TestCase):
    def test_quickstat_glitch_reconstruction(self):
        g = CONTROLS["grdp_nir_constant_2018_thousand_php"]["2025"]
        industry = em.reconstruct_missing(g["total"], [g["agriculture"], g["services"]])
        self.assertEqual(industry, 147_841_935)
        self.assertTrue(em.digits_agree("147,841,G35", industry))
        self.assertFalse(em.digits_agree("147,841,G35", 147_841_936))

    def test_grdp_sums(self):
        for year in ("2023", "2024"):
            g = CONTROLS["grdp_nir_constant_2018_thousand_php"][year]
            self.assertEqual(g["agriculture"] + g["industry"] + g["services"], g["total"])
        n = CONTROLS["grdp_negros_occidental_2021_current_prices_thousand_php"]
        self.assertEqual(n["agriculture"] + n["industry"] + n["services"], n["total"])

    def test_lfs_identity(self):
        i = CONTROLS["nir_labor_indicators"]
        est = i["population_15_plus_thousands"]["2024"] * i["labor_participation_rate"]["2024"] / 100 \
            * i["employment_rate"]["2024"] / 100
        nir = sum(CONTROLS["lfs_employed_2024p_thousands"]["negros_island_region"].values())
        self.assertLess(abs(est - nir) / nir, 0.005)


if __name__ == "__main__":
    unittest.main()
