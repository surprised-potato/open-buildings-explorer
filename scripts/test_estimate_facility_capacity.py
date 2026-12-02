import unittest
import json
import tempfile
from pathlib import Path
from unittest import mock

import estimate_facility_capacity as efc
from estimate_facility_capacity import LEVELS, levels_for, match_score


class LevelTests(unittest.TestCase):
    def test_levels_from_names(self):
        self.assertEqual(levels_for("Dalinson Elementary School", "school"), ("kinder", "elementary"))
        self.assertEqual(levels_for("Alangilan National High School", "school"), ("jhs", "shs"))
        self.assertEqual(levels_for("Napilas Integrated School", "place_of_learning"), LEVELS)
        self.assertEqual(levels_for("Bago City Senior High School", "school"), ("shs",))
        self.assertEqual(levels_for("Barangay Day Care Center", "preschool"), ("kinder",))
        self.assertEqual(levels_for("University of St. La Salle", "college_university"), ())
        self.assertEqual(levels_for("51talk Bacolod City", "school"), ())
        self.assertEqual(levels_for("Excelsius Technical and Vocational Training Center", "school"), ())
        self.assertIn("_unclear", levels_for("St. Joseph School", "school"))


class HospitalMatchTests(unittest.TestCase):
    def test_names_match_despite_word_order_and_suffixes(self):
        self.assertGreaterEqual(match_score("Bacolod Adventist Medical Center Inc.", "Adventist Medical Center - Bacolod"), 0.99)
        self.assertGreaterEqual(match_score("Luz-Sikatuna Primary Community Hospital", "Luz-Sikatuna Community Primary Hospital"), 0.99)
        self.assertLess(match_score("Bago City Hospital", "Kabankalan City Hospital"), 0.34)


if __name__ == "__main__":
    unittest.main()


class LocatorTests(unittest.TestCase):
    def test_buildings_outside_the_lgu_are_dropped(self):
        sq = lambda x0: {"type": "Polygon", "coordinates": [[[x0, 0], [x0 + 1, 0], [x0 + 1, 1], [x0, 1], [x0, 0]]]}
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "x").mkdir()
            (Path(tmp) / "x" / "boundaries.geojson").write_text(json.dumps({"features": [
                {"properties": {"name": "Alpha"}, "geometry": sq(0)},
                {"properties": {"name": "X City"}, "geometry": sq(0)}]}))
            pois = {"in_table": {"center": [9, 9]}, "in_poly": {"center": [0.5, 0.5]}, "outside": {"center": [5, 0.5]}}
            with mock.patch.object(efc, "DATA", Path(tmp)):
                locate = efc.barangay_locator("x", ["Alpha", "Beta"], {"in_table": 1}, pois)
            self.assertEqual(locate("in_table"), "Beta")
            self.assertEqual(locate("in_poly"), "Alpha")
            self.assertIsNone(locate("outside"))
