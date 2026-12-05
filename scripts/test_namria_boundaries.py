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
    def test_full_file_keyed_by_name_and_code(self):
        def feat(name, code, x):
            return {"type": "Feature", "geometry": mapping(box(x, 0, x + 1, 1)),
                    "properties": {"adm4_psgc": code, "adm4_en": name, "geo_level": "Bgy"}}
        fc = {"type": "FeatureCollection", "features": [feat("Barangay 1", 1804514001, 0), feat("Other Town", 1804599001, 50)]}
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "full.geojson"
            p.write_text(json.dumps(fc), encoding="utf-8")
            entries = nb.load_namria.__wrapped__(p, Path(d) / "none.geojson")
        self.assertEqual({e[1] for e in entries}, {"1804514001", "1804599001"})

    def test_simplified_fallback_limits_to_province(self):
        def feat(prov, name, code):
            return {"type": "Feature", "geometry": mapping(box(0, 0, 1, 1)),
                    "properties": {"ADM2_PCODE": prov, "ADM4_EN": name, "psgc_code": code}}
        fc = {"type": "FeatureCollection", "features": [feat("PH06045", "Abuanan", "0604502001"), feat("PH99999", "Other", "9999901001")]}
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "b.geojson"
            p.write_text(json.dumps(fc), encoding="utf-8")
            entries = nb.load_namria.__wrapped__(Path(d) / "none.geojson", p, "PH06045")
        self.assertEqual([(e[0], e[1]) for e in entries], [("abuanan", "0604502001")])

    def test_assigned_to_the_city_it_lies_in_not_by_code(self):
        a, b = box(0, 0, 4, 4), box(10, 0, 14, 4)
        entries = [("poblacion", "1", box(1, 1, 2, 2)), ("poblacion", "2", box(11, 1, 13, 3)), ("far", "3", box(50, 50, 51, 51))]
        in_a = nb.namria_for_city(a, entries)
        in_b = nb.namria_for_city(b, entries)
        self.assertEqual((in_a["poblacion"][0], set(in_a)), ("1", {"poblacion"}))
        self.assertEqual(in_b["poblacion"][0], "2")

    def test_wanted_name_straddling_the_border_is_taken(self):
        city = box(0, 0, 10, 10)
        entries = [("x", "1", box(9, 0, 12, 3)), ("y", "2", box(9, 5, 40, 8))]  # x 1/3 inside, y 1/31 inside
        out = nb.namria_for_city(city, entries, ["X", "Y"])
        self.assertEqual(set(out), {"x"})
        self.assertEqual(set(nb.namria_for_city(city, entries)), set())

    def test_duplicate_name_in_one_city_keeps_the_larger(self):
        city = box(0, 0, 10, 10)
        entries = [("x", "small", box(1, 1, 2, 2)), ("x", "big", box(3, 3, 8, 8))]
        self.assertEqual(nb.namria_for_city(city, entries)["x"][0], "big")


if __name__ == "__main__":
    unittest.main()
