#!/usr/bin/env python3
"""Unit tests for the Bacolod 2028 SMV parser (synthetic text in the PDFs' layouts, no PDFs needed)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from parse_bacolod_smv import (  # noqa: E402
    BarangayMatcher,
    barangay_aggregates,
    check_urban,
    parse_accessories,
    parse_agri,
    parse_condos,
    parse_subclass,
    parse_subdivisions,
    parse_urban,
)

NAMES = ["Alangilan", "Banago", "Barangay 1", "Barangay 2", "Barangay 39", "Barangay 40", "Singcang-Airport", "Taculing"]


def matcher() -> BarangayMatcher:
    return BarangayMatcher(NAMES, {})


SUBCLASS = """
BACOLOD CITY
RESIDENTIAL
 SUB-CLASS  Value
     1                     6,500
     5
COMMERCIAL
     1                52,600.00               32,000          64%
    13                 4,000.00             NA              NEW
INDUSTRIAL
     1                   12,900
     4
"""

URBAN = """
Abad Santos St.                                     Roxas St. - Moran St.                     39            4,100        C-11             7,000
Adelfa St.                                          Mercedez St. - Hernaez St.              40,38          17,800        C-5             26,800
Alunan Avenue                                       Yulo St. - Celso Tan St.                1.2           4,100        C-11             7,000
                                                                        Gatuslao St. - End of 23rd St. Westward       1     4,100   C-11    7,000
Lacson Street               Burgos St.-North Drive                   1,2,29 32      25,000   C-1    52,600
RECLAMATION AREA                                                                                       62
Reclamation Area                                         International Port                                               9,500   C-7    18,100
                                                                                                                                            -
SINGCANG AIRPORT                                                                                           -
ARANETA ST.               LUPIT RIVER- MAGSUNGAY RIVER                                  17,000   C-4    32,100
JR TORRES ST.             MAGSUNGAY DAALCO                                               2,000   C-13    4,000
"""

SUBD = """
BACOLOD CITY
SUBDIVISON - RESIDENTIAL
NAME OF SUBDIVISION         2017 SMV    2028 SMV

ALANGILAN
GOLDEN GATE HILLS               1,500       2,400

BANAGO                                                -
GLENWOOD SOUTH (SUM-AG)                               -
ACCO                            1,200       1,920
POBLACION, BRGY 39
Homebridge Subd (Gochangco family)                 4,100   6,560
"""


class Tests(unittest.TestCase):
    def test_subclass_table_keeps_blank_values_as_none(self) -> None:
        t = parse_subclass(SUBCLASS)
        self.assertEqual(t["residential"], {"1": 6500, "5": None})
        self.assertEqual(t["commercial"]["C-1"], {"smv2028": 52600, "smv2017": 32000, "change": "64%"})
        self.assertIsNone(t["commercial"]["C-13"]["smv2017"])
        self.assertEqual(t["industrial"], {"1": 12900, "4": None})

    def test_urban_numbered_rows_and_continuations(self) -> None:
        rows, skipped = parse_urban(URBAN, matcher(), {})
        self.assertEqual(skipped, [])
        r = rows[0]
        self.assertEqual((r["street"], r["from_to"], r["barangays"], r["smv2017"], r["subclass"], r["smv2028"]), ("Abad Santos St.", "Roxas St. - Moran St.", ["Barangay 39"], 4100, "C-11", 7000))
        self.assertEqual(rows[1]["barangays"], ["Barangay 40", "Barangay 38"][:1])  # Barangay 38 is not in this test's boundary list
        self.assertEqual(rows[2]["barangays"], ["Barangay 1", "Barangay 2"])  # '1.2' is how the PDF writes 1,2
        cont = rows[3]
        self.assertEqual(cont["street"], "Alunan Avenue")  # a row with no street takes the one above
        self.assertEqual(cont["from_to"], "Gatuslao St. - End of 23rd St. Westward")

    def test_urban_named_blocks_after_reclamation_area(self) -> None:
        rows, _ = parse_urban(URBAN, matcher(), {})
        recl = next(r for r in rows if r["street"] == "Reclamation Area")
        self.assertEqual((recl["zone"], recl["barangays"]), ("Reclamation Area", []))
        sing = [r for r in rows if r["zone"] == "SINGCANG AIRPORT"]
        self.assertEqual(len(sing), 2)
        self.assertEqual(sing[0]["barangays"], ["Singcang-Airport"])
        self.assertEqual(sing[1]["smv2028"], 4000)

    def test_urban_line_fix_rewrites_a_known_bad_line(self) -> None:
        text = "RAMOS AVE.        TACULING E/S-HOSP.   3,600     C-12 COMPOUND5,300\n"
        fixes = {"line_fixes": [{"section": "urban", "find": "C-12 COMPOUND5,300", "replace": "C-12 5,300"}]}
        rows, skipped = parse_urban(text, matcher(), fixes)
        self.assertEqual((len(rows), skipped), (1, []))
        self.assertEqual(rows[0]["smv2028"], 5300)

    def test_urban_check_flags_a_value_that_disagrees_with_its_sub_class(self) -> None:
        sub = parse_subclass(SUBCLASS)
        rows, _ = parse_urban("X St.   A - B    39    1,000    C-1    50,000\n", matcher(), {})
        problems = check_urban(rows, sub)
        self.assertEqual(len(problems), 1)
        self.assertIn("C-1", problems[0])

    def test_subdivisions_follow_their_barangay_header(self) -> None:
        rows, skipped = parse_subdivisions(SUBD, matcher(), {})
        self.assertEqual(skipped, [])
        self.assertEqual([(r["name"], r["barangays"], r["smv2028"]) for r in rows], [
            ("GOLDEN GATE HILLS", ["Alangilan"], 2400),
            ("ACCO", ["Banago"], 1920),  # the '-' line is a subdivision without values, not a header
            ("Homebridge Subd (Gochangco family)", ["Barangay 39"], 6560),
        ])

    def test_agri_carries_the_class_down_and_attaches_notes(self) -> None:
        text = """
Sugarland                            1st             330,000.00     590,000.00
                                     2nd             265,000.00     510,000.00
Fishfarm                             1st             370,000.00     450,000.00
(Bangus, Tilapia)
Orchard                              2nd             NA             160,000.00
"""
        rows = parse_agri(text)
        self.assertEqual([(r["class"], r["subclass"], r["smv2028"]) for r in rows], [("Sugarland", "1st", 590000), ("Sugarland", "2nd", 510000), ("Fishfarm", "1st", 450000), ("Orchard", "2nd", 160000)])
        self.assertEqual(rows[2]["note"], "Bangus, Tilapia")
        self.assertIsNone(rows[3]["smv2017"])

    def test_accessories_units_percentages_and_wrapped_lines(self) -> None:
        text = """
8     TOILET AND BATH
              A            Special Finish, Jacuzzi                                                                           200,000 per unit
              B            Special Finish, Bath tub                                                                          120,000
                           Multiple toilet bowl and lavatory (3 cubicles or more) with toilet accessories found
              E            in malls and hotels                                                                                   15,000 per sqm.
    DECKS
        Roofed             Base Unit Cost plus additional for finishing of materials used                                          30%
    CARPORTS           Base Unit Cost plus additional for finishing of materials used                                          40%
"""
        rows = parse_accessories(text)
        self.assertEqual([(r["code"], r["value"], r["unit"]) for r in rows[:3]], [("A", 200000, "per unit"), ("B", 120000, "per unit"), ("E", 15000, "per m2")])
        self.assertIn("accessories found in malls and hotels", rows[2]["description"])
        self.assertEqual((rows[3]["group"], rows[3]["value"], rows[3]["unit"]), ("Decks", 30, "percent of base cost"))
        self.assertEqual(rows[4]["group"], "Carports")

    def test_condo_megaworld_takes_the_value_on_the_unit_row(self) -> None:
        text = """
SMV FOR CONDOMINIUM 2028
SMDC                                     FLEXI SUITE                 28.5      4,480,000     157,083
MEGAWORLD
                                         ONE REGIS :
                                         STUDIO                      27.5        199,505
                                         1 BEDROOM                   35.5        229,690     199,505
                                         TWO REGIS :                                         278,182
                                         STUDIO                      27.5        199,505
"""
        rows = parse_condos(text, {})
        self.assertEqual((rows[0]["developer"], rows[0]["smv_per_m2"]), ("SMDC", 157083))
        self.assertEqual([(r["project"], r["unit"], r["smv_per_m2"]) for r in rows[1:]], [("One Regis", "Studio", 199505), ("One Regis", "1 Bedroom", 229690), ("Two Regis", "Studio", 199505)])

    def test_barangay_aggregates(self) -> None:
        urban = [
            {"barangays": ["Banago"], "smv2017": 1000, "smv2028": 1600, "subclass": "C-14"},
            {"barangays": ["Banago", "Alangilan"], "smv2017": 2000, "smv2028": 3000, "subclass": "C-12"},
            {"barangays": ["Banago"], "smv2017": None, "smv2028": 9000, "subclass": "C-10"},
        ]
        subd = [{"barangays": ["Banago"], "smv2017": 1000, "smv2028": 1600}]
        agg = barangay_aggregates(urban, subd, ["Alangilan", "Banago", "Taculing"])
        self.assertEqual(set(agg), {"Alangilan", "Banago"})  # Taculing has no SMV rows
        com = agg["Banago"]["com"]
        self.assertEqual((com["n"], com["median2028"], com["median2017"], com["min2028"], com["max2028"]), (3, 3000, 1500, 1600, 9000))
        self.assertEqual(com["change_pct"], 55.0)  # median of +60% and +50%
        self.assertEqual(agg["Banago"]["subd"]["median2028"], 1600)
        self.assertIsNone(agg["Alangilan"]["subd"])


if __name__ == "__main__":
    unittest.main()
