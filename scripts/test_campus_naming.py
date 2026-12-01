#!/usr/bin/env python3
"""Unit tests for campus_naming."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from campus_naming import acronym, name_campus, normalise, same_name  # noqa: E402


class NormaliseTests(unittest.TestCase):
    def test_strips_building_words_and_trailing_ids(self):
        self.assertEqual(normalise("Bacolod City National High School Building 3"), "bacolod city national high school")
        self.assertEqual(normalise("La Salle Annex B"), "la salle")

    def test_acronym_matches_full_name(self):
        self.assertEqual(acronym("University of St La Salle"), "usls")
        self.assertTrue(same_name("csjp", "colegio de san juan de pasig"))
        self.assertFalse(same_name("la salle", "ateneo"))


class VoteTests(unittest.TestCase):
    def test_majority_institution_name_wins(self):
        r = name_campus(
            ["Bacolod City National High School Building 1", "Bacolod City National High School Gymnasium",
             "BCNHS Canteen", "Guard House"],
            [("Bacolod City National High School", "school")],
            "school",
            fallback="School near X",
        )
        self.assertEqual(r["name"], "Bacolod City National High School")
        self.assertEqual(r["name_source"], "building_vote")

    def test_osm_name_is_kept(self):
        r = name_campus([], [], "mall", osm_name="SM City Bacolod")
        self.assertEqual((r["name"], r["name_source"]), ("SM City Bacolod", "osm"))

    def test_fallback_when_no_names(self):
        r = name_campus(["", "Building 1"], [], "school", fallback="School near Mandalagan")
        self.assertEqual((r["name"], r["name_source"], r["name_confidence"]), ("School near Mandalagan", "fallback", "low"))

    def test_strict_ignores_unrelated_names(self):
        r = name_campus(["Eas Acupuncture", "Power Up Rock Outdoor Center"], [], "mall", fallback="Mall candidate", strict=True)
        self.assertEqual(r["name_source"], "fallback")

    def test_poi_only_name(self):
        r = name_campus([], [("Sum-ag Elementary School", "school")], "school")
        self.assertEqual(r["name"], "Sum-ag Elementary School")
        self.assertEqual(r["name_source"], "poi")


if __name__ == "__main__":
    unittest.main()
