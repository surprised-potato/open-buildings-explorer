"""Tests for build_elections.py: names, parties, ranks and district membership (on the real file when present)."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_elections import OUT, SRC, build, party_of, race_record, read_rows  # noqa: E402

GROUPINGS = Path(__file__).resolve().parents[1] / "src" / "indicators" / "groupings.ts"


class PartyTests(unittest.TestCase):
    def test_aliases_and_tickets(self):
        self.assertEqual(party_of("LAKAS-CMD"), ("LAKAS", None))
        self.assertEqual(party_of("UNITED NEGROS ALLIANCE"), ("UNEGA", None))
        self.assertEqual(party_of("LP/UNEGA"), ("LP", "UNEGA"))
        self.assertEqual(party_of("NPC/UNITED NEGROS ALLIANCE"), ("NPC", "UNEGA"))
        self.assertEqual(party_of("PDP/UNEGA"), ("PDPLBN", "UNEGA"))
        self.assertEqual(party_of("WPP/PMM"), ("WPP", None))
        self.assertEqual(party_of(""), ("NOT RECORDED", None))
        self.assertEqual(party_of("IND"), ("IND", None))

    def test_ranks_follow_votes_and_party_list_tail_folds(self):
        rec = race_record([("B", "X", None, 5), ("A", "Y", None, 9), ("B", "X", None, 1)], "mayor")
        self.assertEqual(rec["c"], [["A", "Y", None, 9], ["B", "X", None, 6]])
        self.assertEqual(rec["total"], 15)
        pl = race_record([(f"P{i}", "", None, 100 - i) for i in range(20)], "party-list")
        self.assertEqual(len(pl["c"]), 16)
        self.assertEqual(pl["c"][-1][0], "Others")
        self.assertEqual(pl["total"], sum(100 - i for i in range(20)))


@unittest.skipUnless(SRC.exists(), "vote counts not downloaded")
class RealFileTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = read_rows()
        cls.data = build(cls.rows)

    def test_every_lgu_matched_and_years_covered(self):
        self.assertEqual(len(self.data["lgus"]), 32)
        self.assertEqual(self.data["checks"]["unmatched_cities"], {})
        for y in ("2013", "2016", "2019", "2022", "2025"):
            self.assertEqual(self.data["checks"]["lgus_with_mayor_race"][y], 32)

    def test_lgu_totals_equal_the_file(self):
        for slug, year, race, pos in (("bacolod", "2025", "mayor", "MAYOR"), ("hinigaran", "2022", "president", "PRESIDENT")):
            city = "BACOLOD" if slug == "bacolod" else "HINIGARAN"
            want = sum(int(float(r["votes"])) for r in self.rows if r["year"] == year and r["city"] == city and r["position"] == pos)
            self.assertEqual(self.data["lgus"][slug][year][race]["total"], want)

    def test_ranks_recomputed(self):
        c = self.data["lgus"]["bacolod"]["2025"]["mayor"]["c"]
        self.assertEqual(c[0][0], "GASATAYA, GREG")  # the file ranks him 2nd with more votes
        for rec in (r for ys in self.data["lgus"].values() for races in ys.values() for r in races.values()):
            votes = [x[3] for x in rec["c"] if x[0] != "Others"]
            self.assertEqual(votes, sorted(votes, reverse=True))

    def test_house_districts_match_groupings_since_2016(self):
        text = GROUPINGS.read_text(encoding="utf-8")
        for key, members in self.data["checks"]["house_members"].items():
            year, dist = key.split(" ")
            if int(year) < 2016:
                continue
            line = next(l for l in text.splitlines() if f"id: '{dist}'" in l)
            want = sorted(s.strip("' ") for s in line.split("lgus: [")[1].split("]")[0].split(","))
            self.assertEqual(members, want, key)

    def test_party_votes_sum_to_race_totals_and_codes_are_canonical(self):
        for ys in self.data["lgus"].values():
            for races in ys.values():
                for rec in races.values():
                    self.assertEqual(sum(x[3] for x in rec["c"]), rec["total"])
                    for x in (x for x in rec["c"] if x[0] != "Others"):
                        self.assertNotIn(x[1], ("LAKAS-CMD", "UNITED NEGROS ALLIANCE", "PDP", ""))

    def test_love_negros_tags_only_curated_2025_candidates(self):
        hits = self.data["checks"]["curated_hits"]
        self.assertEqual(hits.get("governor LACSON, BONG -> LOVE NEGROS"), 31)  # every LGU but Bacolod
        self.assertEqual(hits.get("house FERRER, JEFFREY -> LOVE NEGROS"), 6)  # the 4th District's LGUs
        self.assertIn("LOVE NEGROS", self.data["localParties"])
        tagged = {(y, x[0]) for ys in self.data["lgus"].values() for y, races in ys.items() for r in races.values() for x in r["c"] if x[2] == "LOVE NEGROS"}
        self.assertTrue(all(y == "2025" for y, _ in tagged))

    def test_written_file_is_current(self):
        if OUT.exists():
            self.assertEqual(json.loads(OUT.read_text(encoding="utf-8"))["lgus"].keys(), self.data["lgus"].keys())


if __name__ == "__main__":
    unittest.main()
