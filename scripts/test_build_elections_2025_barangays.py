"""Tests for build_elections_2025_barangays.py (the real-data checks run when the precinct CSVs are extracted)."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_elections_2025_barangays import CANVASS, TREE, build, canvass_check, candidate_of, race_of  # noqa: E402


class ParseTests(unittest.TestCase):
    def test_contests(self):
        self.assertEqual(race_of("VICE-MAYOR of NEGROS OCCIDENTAL - ILOG"), "vice-mayor")
        self.assertEqual(race_of("MAYOR of NEGROS OCCIDENTAL - ILOG"), "mayor")
        self.assertEqual(race_of("PROVINCIAL VICE-GOVERNOR of NEGROS OCCIDENTAL"), "vice-governor")
        self.assertEqual(race_of("MEMBER, SANGGUNIANG PANLUNGSOD of NEGROS OCCIDENTAL - CITY OF BAGO - LONE DIST"), "councilor")
        self.assertEqual(race_of("MEMBER, SANGGUNIANG PANLALAWIGAN of NEGROS OCCIDENTAL - FIFTH PROVDIST"), "board-member")
        self.assertIsNone(race_of("SOMETHING ELSE"))

    def test_candidates(self):
        self.assertEqual(candidate_of("2. LACSON, BONG (NPC)", "governor"), ("LACSON, BONG", "NPC"))
        self.assertEqual(candidate_of("12. OCCEÑO, ANTON (PFP)", "house"), ("OCCEÑO, ANTON", "PFP"))
        self.assertEqual(candidate_of("3 FPJ PANDAY BAYANIHAN", "party-list"), ("FPJ PANDAY BAYANIHAN", ""))
        self.assertEqual(candidate_of("1. X, Y (LAKAS-CMD)", "mayor"), ("X, Y", "LAKAS"))


@unittest.skipUnless(TREE.exists(), "precinct CSVs not extracted")
class RealDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = build()

    def test_every_barangay_matched(self):
        self.assertEqual(self.out["checks"]["unmatched_barangays"], [])
        self.assertEqual(self.out["checks"]["location_mismatch"], 0)
        self.assertEqual(len(self.out["light"]), 662)
        self.assertEqual(self.out["checks"]["precincts"], 2484)

    def test_barangays_add_up_to_the_canvass_in_every_race(self):
        canvass = json.loads(CANVASS.read_text(encoding="utf-8"))
        self.assertEqual(canvass_check(self.out["votes"], canvass), [])

    def test_turnout_bounds_and_votes_within_voters(self):
        for key, b in self.out["light"].items():
            if b["registered"] is None:
                continue
            self.assertLessEqual(b["voted"], b["registered"], key)
            for race in ("mayor", "governor"):
                if race in b["r"]:
                    self.assertLessEqual(b["r"][race]["t"], b["voted"], f"{key} {race}")

    def test_precincts_add_up_to_their_barangay(self):
        for slug, data in self.out["full"].items():
            for brgy, b in data["barangays"].items():
                ps = [p for p in data["precincts"] if p["barangay"] == brgy]
                self.assertEqual(len(ps), b["precincts"])
                for race in ("mayor", "vice-mayor"):
                    if race in b["races"]:
                        self.assertEqual(sum(v for p in ps for _, _, v in p["r"].get(race, [])), b["races"][race]["total"], f"{slug}/{brgy} {race}")

    def test_winner_is_the_contest_winner(self):
        # Bacolod 2025 mayor: Greg Gasataya won the city; every Bacolod barangay names him as the winner.
        for key, b in self.out["light"].items():
            if key.startswith("bacolod/"):
                self.assertEqual(b["r"]["mayor"]["w"][0], "GASATAYA, GREG")


if __name__ == "__main__":
    unittest.main()
