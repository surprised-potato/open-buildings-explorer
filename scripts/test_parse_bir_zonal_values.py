#!/usr/bin/env python3
"""Unit tests for the BIR zonal value parser (uses synthetic rows, no .xls needed)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from parse_bir_zonal_values import (  # noqa: E402
    aggregate,
    build_payload,
    classification_group,
    normalize_barangay,
    parse_rows,
)

ROWS = [
    ["CITY/MUNICIPALITY                    :", "Bacolod City", "", ""],
    ["BARANGAY                                     :", "Barangay 1 Zone 1", "D.O. No.", "058-2023"],
    ["STREET NAME/ SUBDIVISION", "VICINITY", "CLASSIFICATION", "5TH REVISION ZV/SQ.M"],
    ["LACSON ST", "NORTH DR TO BRIDGE", "CR", 50000.0],
    ["AGUINALDO ST.", "NORTH DR TO 28TH ST", "RR", 10200.0],
    ["", "", "CR *", 16400.0],  # continuation row inherits street + vicinity
    ["BARANGAY                                     :", "Barangay Alijis", "", ""],
    ["SOME RD", "INTERIOR", "RR", 2000.0],
    ["", "", "A3", 150.0],
    ["BARANGAY                                     :", "Barangay Alijis (cont.)", "", ""],
    ["OTHER RD", "ALONG HIGHWAY", "CR", 4000.0],
    ["CITY/MUNICIPALITY                    :", "Silay City", "", ""],
    ["BARANGAY                                     :", "Barangay Alijis", "", ""],
    ["SILAY ST", "ANY", "RR", 999999.0],  # other city: must be ignored
]


class TestParseBirZonalValues(unittest.TestCase):
    def test_normalize_and_groups(self) -> None:
        self.assertEqual(normalize_barangay("Barangay 1 Zone 1"), "barangay 1")
        self.assertEqual(normalize_barangay("Barangay Alijis (cont.)"), "alijis")
        self.assertEqual(normalize_barangay("Singcang-Airport"), "singcang airport")
        self.assertEqual(classification_group("CR *"), "commercial")
        self.assertEqual(classification_group("A12"), "agricultural")
        self.assertIsNone(classification_group("???"))

    def test_parse_rows_filters_city_and_inherits_streets(self) -> None:
        entries = parse_rows(ROWS)
        self.assertEqual(len(entries), 6)
        self.assertTrue(all(e["value"] < 999999 for e in entries))
        cont = [e for e in entries if e["value"] == 16400.0][0]
        self.assertEqual(cont["street"], "AGUINALDO ST.")
        self.assertEqual(cont["vicinity"], "NORTH DR TO 28TH ST")

    def test_aggregate_and_payload_matching(self) -> None:
        agg = aggregate(parse_rows(ROWS))
        self.assertEqual(agg["alijis"]["entries"], 3)
        self.assertEqual(agg["barangay 1"]["groups"]["commercial"]["max"], 50000)
        self.assertEqual(agg["barangay 1"]["top_commercial"][0]["street"], "LACSON ST")

        payload = build_payload(ROWS, ["Barangay 1", "Alijis", "Banago"])
        self.assertEqual(sorted(payload["barangays"]), ["Alijis", "Barangay 1"])
        self.assertEqual(payload["barangays_without_values"], ["Banago"])
        self.assertEqual(payload["unmatched_bir_barangays"], [])
        self.assertEqual(payload["effectivity"], "2023-11-01")


class TestZoneAwareMatching(unittest.TestCase):
    """Matching used outside Bacolod (registry 'name_matching' not 'legacy')."""

    def setUp(self) -> None:
        import parse_bir_zonal_values as bir

        self.bir = bir
        self.patch = mock.patch.dict(bir.BIR, {"name_matching": "zone", "aliases": {"E.Lopez": "Eustaquio Lopez"}})
        self.patch.start()

    def tearDown(self) -> None:
        self.patch.stop()

    def test_zone_aware_key(self) -> None:
        k = self.bir.zone_aware_key
        self.assertEqual(k("Barangay I Zone 1"), "zone 1")
        self.assertEqual(k("Barangay V Zone 4-A"), "zone 4 a")
        self.assertEqual(k("Zone 4-A (Pob.)"), "zone 4 a")
        self.assertEqual(k("ZONE IV"), "zone 4")
        self.assertEqual(k("STA CRUZ"), "santa cruz")
        self.assertEqual(k("Sto. Nino"), "santo nino")
        self.assertEqual(k("Capitan Ramon"), "kapitan ramon")
        self.assertEqual(k("Poblacion"), "poblacion")
        self.assertNotEqual(k("Zone 1"), "")
        # town-centre numbering written several ways in RDO 76/78
        for name in ("Poblacion I", "I (POBLACION)", "BARANGAY  1 -  POBLACION", "Barangay I Pob.", "Barangay 1"):
            self.assertEqual(k(name), "barangay 1", name)
        self.assertEqual(k("XV-A"), "barangay 15 a")
        self.assertEqual(k("Barangay XV-A"), "barangay 15 a")
        self.assertEqual(k("BO. MA-AO"), "ma ao")

    def test_bracketed_real_name_and_bare_poblacion(self) -> None:
        rows = [
            ["CITY/MUNICIPALITY", ":  BINALBAGAN", "", ""],
            ["BARANGAY", "POBLACION IX  (BI-AO)", "", ""],
            ["A ST", "", "RR", 900.0],
            ["BARANGAY", "POBLACION", "", ""],
            ["B ST", "", "RR", 1200.0],
            ["BARANGAY :", "TABAO CENTRAL", "Effectivity Date", 45275.0],  # date serial in the value cell
            ["C ST", "", "RR", 700.0],
        ]
        fc = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": None, "properties": {"level": "barangay", "name": n}}
            for n in ("Bi-ao", "Barangay 1", "Barangay 2", "Central Tabao")]}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(self.bir, "TARGET_CITY", "binalbagan"):
            path = Path(tmp) / "boundaries.geojson"
            path.write_text(json.dumps(fc), encoding="utf-8")
            payload = self.bir.build_payload(rows, ["Bi-ao", "Barangay 1", "Barangay 2", "Central Tabao"], path)
        b = payload["barangays"]
        self.assertEqual(b["Bi-ao"]["groups"]["residential"]["median"], 900)
        self.assertEqual(b["Barangay 2"]["groups"]["residential"]["median"], 1200)  # bare 'POBLACION' covers the numbered ones
        self.assertEqual(b["Central Tabao"]["groups"]["residential"]["median"], 700)  # word order
        self.assertEqual(payload["barangays_without_values"], [])

    def test_payload_fuzzy_alias_and_combined_zone(self) -> None:
        rows = [
            ["CITY/MUNICIPALITY :", "Silay City", "", ""],
            ["BARANGAY :", "Barangay I Zone 1", "", ""],
            ["A ST", "ANY", "RR", 3000.0],
            ["BARANGAY :", "Efegenio Lizares", "", ""],
            ["B ST", "ANY", "RR", 2000.0],
            ["BARANGAY :", "E.Lopez", "", ""],
            ["C ST", "ANY", "CR", 5000.0],
            ["BARANGAY :", "Hawaiian", "", ""],
            ["D ST", "ANY", "CR", 7000.0],
        ]
        fc = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": None, "properties": {"level": "barangay", "name": "Town centre (combined)", "members": ["Hawaiian"]}},
        ]}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(self.bir, "TARGET_CITY", "silay city"):
            path = Path(tmp) / "boundaries.geojson"
            path.write_text(json.dumps(fc), encoding="utf-8")
            payload = self.bir.build_payload(rows, ["Zone 1", "Efigenio Lizares", "Eustaquio Lopez", "Town centre (combined)"], path)
        b = payload["barangays"]
        self.assertEqual(sorted(b), ["Efigenio Lizares", "Eustaquio Lopez", "Town centre (combined)", "Zone 1"])
        self.assertEqual(b["Efigenio Lizares"]["bir_key"], "efegenio lizares")  # close spelling, keeps the BIR key
        self.assertEqual(b["Eustaquio Lopez"]["bir_names"], ["E.Lopez"])
        self.assertEqual(b["Town centre (combined)"]["bir_names"], ["Hawaiian"])
        self.assertEqual(payload["unmatched_bir_barangays"], [])
        self.assertEqual(payload["barangays_without_values"], [])

    def test_wrapped_lists_and_all_other_barangays(self) -> None:
        rows = [
            ["CITY/MUNICIPALITY", ":  ISABELA", "", ""],
            ["BARANGAY", "Banogbanog, Cabcab,", "D.O. No.", "077-2023"],
            ["", "Riverside", "Effectivity Date", "Dec. 19, 2023"],
            ["STREET NAME/ SUBDIVISION", "VICINITY", "CLASSIFICATION", "2ND REVISION ZV/SQ.M"],
            ["ALL STREETS", "", "RR", 800.0],
            ["BARANGAY", ":  Poblacion (Barangay 1, 2)", "", ""],
            ["MAIN ST", "", "CR", 3000.0],
            ["BARANGAY", "All Other Barangays", "", ""],
            ["ALL STREETS", "", "RR", 300.0],
        ]
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(self.bir, "TARGET_CITY", "isabela"), \
                mock.patch.dict(self.bir.BIR, {"aliases": {"Poblacion (Barangay 1, 2)": ["Barangay 1", "Barangay 2"]}}):
            path = Path(tmp) / "boundaries.geojson"
            path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
            names = ["Banogbanog", "Cabcab", "Riverside", "Barangay 1", "Barangay 2", "Amin"]
            payload = self.bir.build_payload(rows, names, path)
        b = payload["barangays"]
        self.assertEqual(sorted(b), sorted(names))
        self.assertEqual(b["Riverside"]["groups"]["residential"]["median"], 800)
        self.assertEqual(b["Barangay 2"]["groups"]["commercial"]["median"], 3000)
        self.assertTrue(b["Amin"]["catch_all"])
        self.assertEqual(b["Amin"]["groups"]["residential"]["median"], 300)
        self.assertEqual(payload["city"]["entries"], 3)  # rows shared by several barangays count once
        self.assertEqual(payload["unmatched_bir_barangays"], [])


if __name__ == "__main__":
    unittest.main()
