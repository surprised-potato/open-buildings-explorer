#!/usr/bin/env python3
"""Unit tests for the all-LGU road inventory rollup and its QA flags."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from build_all_road_inventories import place_entry, qa_flags, rollup  # noqa: E402


def inv(km_by_class: dict[str, float], rate: float | None, gaps: dict[str, float], bridges: int = 0) -> dict:
    km = round(sum(km_by_class.values()), 2)
    return {
        "source": "test",
        "summary": {
            "segments": 10,
            "km": km,
            "km_sim": km - km_by_class.get("track", 0.0),
            "km_by_network": {"simulation": km - km_by_class.get("track", 0.0), **({"track": km_by_class["track"]} if "track" in km_by_class else {})},
            "km_by_class": km_by_class,
            "km_by_jurisdiction": {"national": km / 2, "barangay": km / 2},
            "km_by_paved": {"paved": km},
            "km_oneway": 1.0,
            "junctions": 5,
            "junctions_by_control": {"none": 4, "signal": 1},
            "share_not_from_osm": gaps,
            "by_barangay": {"A": {}, "B": {}},
        },
        "bridges": [{"length_m": 50.0}] * bridges,
        "edge_link": None if rate is None else {"rate": rate},
    }


class RollupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.a = place_entry("a", "A City", inv({"primary": 10.0, "primary_link": 1.0, "residential": 89.0}, 1.0, {"lanes": 0.5}, bridges=2))
        self.b = place_entry("b", "B Town", inv({"residential": 40.0, "track": 10.0}, 0.9, {"lanes": 1.0}))

    def test_entry_merges_links_and_counts(self) -> None:
        self.assertEqual(self.a["km_by_class"]["primary"], 11.0)
        self.assertEqual(self.a["km_major"], 11.0)
        self.assertEqual(self.a["bridges"], 2)
        self.assertEqual(self.a["bridge_m"], 100.0)
        self.assertEqual(self.a["signals"], 1)
        self.assertEqual(self.a["barangays"], 2)

    def test_totals_and_length_weighted_gaps(self) -> None:
        idx = rollup([self.a, self.b], ["c"])
        t = idx["totals"]
        self.assertEqual(t["lgus"], 2)
        self.assertEqual(t["km"], 150.0)
        self.assertEqual(t["segments"], 20)
        self.assertEqual(t["km_by_class"]["residential"], 129.0)
        self.assertEqual(t["km_sim"], 140.0)
        self.assertEqual(t["km_by_network"], {"simulation": 140.0, "track": 10.0})
        # (0.5 * 100 + 1.0 * 50) / 150
        self.assertAlmostEqual(t["share_not_from_osm"]["lanes"], 0.667, places=3)
        self.assertEqual(idx["missing"], ["c"])
        self.assertEqual([p["slug"] for p in idx["places"]], ["a", "b"])  # longest network first

    def test_qa_flags(self) -> None:
        self.assertEqual(qa_flags(self.a), [])
        flags = qa_flags(self.b)
        self.assertTrue(any("edge match" in f for f in flags))
        self.assertTrue(any("no trunk" in f for f in flags))
        none = place_entry("n", "N", inv({"trunk": 5.0}, None, {}))
        self.assertEqual(qa_flags(none), ["no simulation edge link"])


if __name__ == "__main__":
    unittest.main()
