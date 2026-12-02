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

    def test_no_shares_without_controls(self):
        self.assertEqual(be.province_shares({}, None), (None, "none"))
        s, path = be.province_shares({}, [3, 2, 5])
        self.assertEqual(path, "scenario")
        self.assertAlmostEqual(s["services"], 0.5)


if __name__ == "__main__":
    unittest.main()
