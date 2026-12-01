#!/usr/bin/env python3
"""Unit tests for build_power_plants: grouping, matching to OSM plants, coordinate checks, cleaning."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

from shapely.geometry import box

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_power_plants as bp  # noqa: E402


def doe(i, name, fuel, mw, owner, muni, dep="0", prov="Negros Occidental", loc=""):
    return {"id": i, "name": name, "fuel": fuel, "technology": "", "installed_mw": str(mw), "dependable_mw": dep, "owner": owner,
            "location": loc or muni, "municipality": muni, "province": prov, "status": "operational", "source_date": "2024-05-31"}


def osm_plant(i, name, fuel, lon, lat, lgu, mw=None, operator=""):
    return {"id": i, "geometry": {"type": "Point", "coordinates": [lon, lat]}, "name": name, "operator": operator, "fuel": fuel, "mw": mw,
            "lon": lon, "lat": lat, "lgu": lgu, "props": {"id": i, "kind": "plant", "name": name, "plant_source": fuel,
                                                          "output_mw": "yes" if mw is None else f"{mw} MW"}}


POLYS = {"silay": box(122.9, 10.7, 123.1, 10.9), "kabankalan": box(122.7, 9.8, 122.9, 10.1)}


class HelperTests(unittest.TestCase):
    def test_parse_mw_rejects_junk(self):
        self.assertEqual(bp.parse_mw("132.5 MW"), 132.5)
        self.assertEqual(bp.parse_mw("500 kW"), 0.5)
        self.assertIsNone(bp.parse_mw("yes"))
        self.assertIsNone(bp.parse_mw(None))

    def test_fuel_aliases_and_compatibility(self):
        self.assertEqual(bp.fuel_of("Bagasse"), "biomass")
        self.assertEqual(bp.fuel_of("BESS"), "battery")
        self.assertTrue(bp.fuels_compatible(None, "solar"))
        self.assertFalse(bp.fuels_compatible("coal", "solar"))

    def test_display_name(self):
        self.assertEqual(bp.display_name("URC", "Universal Robina Corporation (URC)"), "Universal Robina Corporation")
        self.assertEqual(bp.display_name("SOUTH NEGROS BIOPOWER", "x"), "South Negros Biopower")
        self.assertEqual(bp.display_name("CALUMANGAN DPP", "x"), "Calumangan DPP")

    def test_units_of_one_owner_form_one_site_but_other_owners_do_not(self):
        rows = [doe("a", "SACASOL I - A", "solar", 13, "San Carlos Solar Energy Inc. (SACASOL)", "San Carlos"),
                doe("b", "SACASOL I - B", "solar", 9, "San Carlos Solar Energy Inc. (SACASOL)", "San Carlos"),
                doe("c", "SACASUN", "solar", 46.8, "San Carlos Sun Power Inc. (SACASUN)", "San Carlos")]
        sites = bp.group_sites(rows)
        self.assertEqual(sorted(s["installed_mw"] for s in sites), [22.0, 46.8])


class MergeTests(unittest.TestCase):
    def test_name_match_keeps_osm_geometry_and_adds_capacity(self):
        rows = [doe("d1", "SOUTH NEGROS BIOPOWER", "biomass", 25, "South Negros Biopower, Inc.", "Silay", dep="22.4")]
        osm = [osm_plant("osm/way/1", "South Negros Biopower Inc.", "biomass", 123.0, 10.8, "silay")]
        feats, rep = bp.merge(rows, [], osm, {}, POLYS)
        p = feats[0]["properties"]
        self.assertEqual((p["id"], p["installed_mw"], p["dependable_mw"], p["location_source"]), ("osm/way/1", 25.0, 22.4, "osm"))
        self.assertEqual(rep["matched"][0]["how"], "name")

    def test_unnamed_osm_plant_matches_by_lgu_and_fuel(self):
        rows = [doe("d1", "URC", "biomass", 46, "Universal Robina Corporation (URC)", "Kabankalan")]
        osm = [osm_plant("osm/way/2", "", "biomass", 122.8, 9.9, "kabankalan", operator="")]
        feats, rep = bp.merge(rows, [], osm, {}, POLYS)
        self.assertEqual(feats[0]["properties"]["id"], "osm/way/2")
        self.assertEqual(rep["matched"][0]["how"], "lgu")

    def test_capacity_picks_between_two_osm_plants(self):
        rows = [doe("d1", "HELIOS", "solar", 132.5, "Helios Solar Energy Corporation (HSEC)", "Silay")]
        osm = [osm_plant("osm/way/3", "Alpha Solar", "solar", 123.0, 10.8, "silay", mw=20.0),
               osm_plant("osm/way/4", "Beta Solar", "solar", 123.0, 10.81, "silay", mw=132.5)]
        feats, _ = bp.merge(rows, [], osm, {}, POLYS)
        self.assertEqual(feats[0]["properties"]["id"], "osm/way/4")

    def test_wri_coordinates_that_disagree_with_the_municipality_are_ignored(self):
        rows = [doe("d1", "HELIOS", "solar", 132.5, "Helios Solar Energy Corporation (HSEC)", "Silay")]
        wri = [{"id": "W1", "name": "Helios", "fuel": "solar", "mw": 132.5, "lon": 121.5, "lat": 14.1, "owner": "", "year": ""}]
        feats, rep = bp.merge(rows, wri, [], {}, POLYS)
        self.assertEqual(feats, [])
        self.assertEqual(rep["needs_placement"][0]["name"], "Helios")

    def test_hand_placement_creates_a_point(self):
        rows = [doe("d1", "BISCOM", "biomass", 48.5, "BISCOM, Inc.", "Silay")]
        feats, rep = bp.merge(rows, [], [], {"d1": (123.0, 10.8)}, POLYS)
        self.assertEqual(feats[0]["geometry"]["coordinates"], [123.0, 10.8])
        self.assertEqual(feats[0]["properties"]["location_source"], "manual")
        self.assertEqual(rep["needs_placement"], [])

    def test_unmatched_osm_plants_lose_junk_capacity(self):
        osm = [osm_plant("osm/way/5", "Mystery Solar", "solar", 123.0, 10.8, "silay")]
        feats, rep = bp.merge([], [], osm, {}, POLYS)
        self.assertNotIn("output_mw", feats[0]["properties"])
        self.assertEqual(len(rep["osm_not_in_doe"]), 1)

    def test_capacity_conflict_is_reported(self):
        rows = [doe("d1", "CALUMANGAN DPP", "diesel", 31, "CENPRI", "Silay")]
        wri = [{"id": "W2", "name": "Calumangan DPP", "fuel": "diesel", "mw": 23.0, "lon": 123.0, "lat": 10.8, "owner": "", "year": ""}]
        _, rep = bp.merge(rows, wri, [], {}, POLYS)
        self.assertTrue(any("WRI lists 23 MW" in c for c in rep["conflicts"][0]["conflicts"]))


class ProjectTests(unittest.TestCase):
    def test_project_placed_on_the_unfinished_osm_plant_of_its_developer(self):
        rows = [{"id": "p1", "name": "Calatrava Solar", "fuel": "solar", "owner": "Aboitiz Solar Power, Inc.", "municipality": "Calatrava",
                 "province": "Negros Occidental", "capacity_mw": "137.48", "target_testing": "", "target_commercial": "", "status": "construction",
                 "remarks": "", "source_date": ""}]
        polys = {"calatrava": box(122.9, 10.5, 123.1, 10.7)}
        osm = [osm_plant("osm/way/9", "Aboitiz Solar Power", "solar", 123.0, 10.6, "calatrava")]
        fc, unplaced = bp.projects_geojson(rows, {}, osm, polys)
        self.assertEqual(len(fc["features"]), 1)
        self.assertEqual(fc["features"][0]["properties"]["location_source"], "osm")
        self.assertEqual(unplaced, [])


if __name__ == "__main__":
    unittest.main()
