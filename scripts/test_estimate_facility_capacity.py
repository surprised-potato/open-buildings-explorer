import unittest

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
