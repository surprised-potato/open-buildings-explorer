import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_employment as be  # noqa: E402


class NameTests(unittest.TestCase):
    def test_nosept_and_psa_names_match(self):
        pairs = [("Bago City", "CITY OF BAGO"), ("Enrique B. Magalona (Saravia)", "ENRIQUE B. MAGALONA (SARAVIA)"),
                 ("Hinoba-an (Asia)", "HINOBA-AN (ASIA)"), ("Moises Padilla (Magallon)", "MOISES PADILLA (MAGALLON)"),
                 ("La Carlota City", "CITY OF LA CARLOTA"), ("San Carlos City", "CITY OF SAN CARLOS")]
        for a, b in pairs:
            self.assertEqual(be.norm_name(a), be.norm_name(b))

    def test_industry_share_of_registered(self):
        prov = {k: 1 for k in be.NON_AG_SECTIONS_REGISTER}
        self.assertAlmostEqual(be.industry_share_of_registered(prov), len(be.INDUSTRY_SECTIONS) / len(prov))


class ShareTests(unittest.TestCase):
    def test_no_shares_without_controls(self):
        self.assertEqual(be.province_shares({}, None), (None, {}, "none"))
        s, se, path = be.province_shares({}, [3, 2, 5])
        self.assertEqual(path, "scenario")
        self.assertAlmostEqual(s["services"], 0.5)
        self.assertAlmostEqual(sum(s.values()), 1.0)

    def test_shift_brackets_central_and_keeps_sum(self):
        shares = {"agriculture_forestry": 0.25, "fishing": 0.03, "industry": 0.15, "services": 0.57}
        se = {"agriculture_forestry": 0.0186, "fishing": 0.0056}
        lo, hi = be.shift_shares(shares, se, -1.96), be.shift_shares(shares, se, 1.96)
        for s in (lo, hi):
            self.assertAlmostEqual(sum(s.values()), 1.0, places=9)
        self.assertLess(lo["agriculture_forestry"], shares["agriculture_forestry"])
        self.assertGreater(hi["agriculture_forestry"], shares["agriculture_forestry"])
        self.assertGreater(lo["services"], hi["services"])


class SplitTests(unittest.TestCase):
    def test_rows_and_columns_hold(self):
        reg = {"a": 1000.0, "b": 500.0}
        totals = {"a": {"jobs": 6000.0, "unregistered_jobs": 5000.0}, "b": {"jobs": 4000.0, "unregistered_jobs": 3500.0}}
        prov = {k: 10 for k in be.NON_AG_SECTIONS_REGISTER} | {"agriculture": 10}
        shares = {"agriculture_forestry": 0.3, "fishing": 0.05, "industry": 0.15, "services": 0.5}
        out = be.split_sectors(totals, ["a", "b"], shares, {"a": 100.0, "b": 900.0}, {"a": 50.0, "b": 0.0}, reg, prov)
        for k in ("a", "b"):
            self.assertAlmostEqual(sum(out[k].values()), totals[k]["jobs"], places=4)
        self.assertAlmostEqual(out["a"]["fishing"] + out["b"]["fishing"], 500.0, places=4)
        self.assertGreater(out["b"]["agriculture_forestry"], out["a"]["agriculture_forestry"])
        self.assertLess(out["b"]["fishing"], 1.0)  # no water edge in b


if __name__ == "__main__":
    unittest.main()
