"""Tests for the NAMRIA boundary tier (namria_boundaries.py)."""
import json
import tempfile
import unittest
from pathlib import Path

from shapely.geometry import box, mapping

import namria_boundaries as nb


class ClaimTests(unittest.TestCase):
    def test_clips_to_city_and_unclaimed_land(self):
        city = box(0, 0, 10, 4)
        namria = {"a": ("0001", box(-2, 0, 5, 4)), "b": ("0002", box(4, 0, 12, 4)), "c": ("0003", box(0, 0, 10, 4))}
        claimed = box(0, 0, 2, 4)  # a finer outline already holds the west strip
        placed, claimed2 = nb.claim_namria(["A", "B", "Zed"], namria, city, claimed)
        self.assertEqual(set(placed), {"A", "B"})  # Zed has no NAMRIA match
        a, b = placed["A"][1], placed["B"][1]
        self.assertEqual(placed["A"][0], "namria-0001")
        self.assertAlmostEqual(a.area, 3 * 4)  # x 2..5
        self.assertAlmostEqual(b.area, 5 * 4)  # x 5..10, A claimed 4..5 first
        self.assertAlmostEqual(a.intersection(b).area, 0)
        self.assertAlmostEqual(claimed2.area, 40)

    def test_fully_claimed_falls_through(self):
        city = box(0, 0, 4, 4)
        placed, _ = nb.claim_namria(["A"], {"a": ("1", box(0, 0, 2, 2))}, city, box(0, 0, 4, 4))
        self.assertEqual(placed, {})


class LoadTests(unittest.TestCase):
    def test_filters_province_and_keys_by_adm3(self):
        def feat(prov, adm3, name, code):
            return {"type": "Feature", "geometry": mapping(box(0, 0, 1, 1)),
                    "properties": {"ADM2_PCODE": prov, "ADM3_PCODE": adm3, "ADM4_EN": name, "psgc_code": code}}
        fc = {"type": "FeatureCollection", "features": [
            feat("PH06045", "PH0604502", "Abuanan", "0604502001"), feat("PH99999", "PH9999901", "Other", "9999901001")]}
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "b.geojson"
            p.write_text(json.dumps(fc), encoding="utf-8")
            out = nb.load_namria.__wrapped__(p, "PH06045")
        self.assertEqual(list(out), ["PH0604502"])
        self.assertEqual(out["PH0604502"]["abuanan"][0], "0604502001")


if __name__ == "__main__":
    unittest.main()
