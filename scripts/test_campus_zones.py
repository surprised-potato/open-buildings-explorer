#!/usr/bin/env python3
"""Unit tests for campus_zones: which campuses become zones, unique names, parent shares."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from shapely.geometry import Point, box, mapping

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import campus_zones as cz  # noqa: E402


def feat(cid: str, name: str, cat: str, geom) -> dict:
    return {"type": "Feature", "geometry": mapping(geom),
            "properties": {"id": cid, "name": name, "category": cat, "status": "verified"}}


class SignificantTests(unittest.TestCase):
    def test_categories_and_schools(self):
        self.assertTrue(cz.significant("higher_ed", 1, 0))
        self.assertTrue(cz.significant("mall", 1, 0))
        self.assertFalse(cz.significant("school", 3, 300))
        self.assertTrue(cz.significant("school", 3, 2500))
        self.assertTrue(cz.significant("school", 30, 0))

    def test_duplicate_names_get_the_osm_id(self):
        cs = [{"id": "osm:way/1", "name": "La Consolacion College"}, {"id": "osm:way/2", "name": "La Consolacion College"},
              {"id": "osm:way/3", "name": "SM City"}]
        cz.unique_names(cs)
        self.assertEqual([c["zone_name"] for c in cs],
                         ["La Consolacion College #1 (campus)", "La Consolacion College #2 (campus)", "SM City (campus)"])


class PlanTests(unittest.TestCase):
    def test_campus_takes_attractions_share_from_its_parent(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            mall = box(0.001, 0.001, 0.002, 0.002)
            (out / "campuses.geojson").write_text(json.dumps({"features": [feat("osm:way/9", "SM Test", "mall", mall)]}))
            (out / "campus_members.json").write_text(json.dumps({"osm:way/9": ["b1", "b2"]}))
            place = SimpleNamespace(out_dir=out)
            ring = [(0.0, 0.0), (0.0, 0.01), (0.01, 0.01), (0.01, 0.0)]  # (lat, lon)
            zones = [{"id": "zone1", "name": "Poblacion", "polygon": ring, "jobs": 1000.0, "commerce": 10.0, "students": 0.0}]
            big = {"area": 1000.0, "floors": 2.0, "bclass": "commercial", "pt": Point(0.0015, 0.0015)}
            other = {"area": 3000.0, "floors": 2.0, "bclass": "commercial", "pt": Point(0.005, 0.005)}
            house = {"area": 5000.0, "floors": 1.0, "bclass": "residential", "pt": Point(0.006, 0.006)}
            buildings = {"b1": dict(big), "b2": dict(big), "b3": other, "b4": house}
            infos = cz.plan(zones, place, buildings)
            self.assertEqual(len(infos), 1)
            c = infos[0]
            self.assertEqual(c["parent"], "Poblacion")
            self.assertEqual(c["zone_name"], "SM Test (campus)")
            # mall gfa 4000 of 10000 non-residential gfa in the barangay
            self.assertAlmostEqual(c["gfa_share"], 0.4)
            self.assertAlmostEqual(c["com_share"], 0.4)

    def test_barangay_never_gives_away_more_than_the_cap(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            a, b = box(0.001, 0.001, 0.002, 0.002), box(0.003, 0.003, 0.004, 0.004)
            (out / "campuses.geojson").write_text(json.dumps({"features": [feat("osm:way/1", "A", "mall", a), feat("osm:way/2", "B", "mall", b)]}))
            (out / "campus_members.json").write_text(json.dumps({"osm:way/1": ["b1"], "osm:way/2": ["b2"]}))
            ring = [(0.0, 0.0), (0.0, 0.01), (0.01, 0.01), (0.01, 0.0)]
            zones = [{"id": "z", "name": "P", "polygon": ring, "jobs": 100.0}]
            mk = lambda x: {"area": 1000.0, "floors": 1.0, "bclass": "commercial", "pt": Point(x, x)}  # noqa: E731
            infos = cz.plan(zones, SimpleNamespace(out_dir=out), {"b1": mk(0.0015), "b2": mk(0.0035)})
            self.assertAlmostEqual(sum(c["gfa_share"] for c in infos), cz.MAX_SHARE)


if __name__ == "__main__":
    unittest.main()
