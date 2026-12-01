#!/usr/bin/env python3
"""A campus zone takes its member buildings; the surrounding barangay keeps the rest."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from export_trafficsim_network import build_zones_and_trees  # noqa: E402


def square(lon0, lat0, lon1, lat1):  # trafficsim polygons are (lat, lon)
    return [(lat0, lon0), (lat0, lon1), (lat1, lon1), (lat1, lon0)]


class CampusAssignmentTests(unittest.TestCase):
    def run_it(self):
        # four road nodes on a line, two-way edges
        lon = np.array([0.0005, 0.0015, 0.0045, 0.0085])
        lat = np.array([0.0005, 0.0015, 0.0045, 0.0085])
        pairs = [(0, 1), (1, 0), (1, 2), (2, 1), (2, 3), (3, 2)]
        src = np.array([p[0] for p in pairs])
        dst = np.array([p[1] for p in pairs])
        n_e = len(pairs)
        t0 = np.full(5 * n_e, 60.0)
        usable = np.ones((3, n_e), dtype=bool)
        brgy = {"id": "z1", "name": "Poblacion", "polygon": square(0.0, 0.0, 0.01, 0.01), "pop": 1000}
        campus = {"id": "z2", "name": "Campus (campus)", "polygon": square(0.001, 0.001, 0.002, 0.002), "pop": 0,
                  "kind": "campus", "parent": "Poblacion", "campus_id": "osm:way/1", "category": "school", "_members": {"in1"}}
        school = {"lon": 0.0015, "lat": 0.0015, "bclass": "school", "weight": 5.0, "area_m2": 900.0, "name": "", "poi_cats": set(),
                  "non_residential_poi": True}
        shop_inside_outline = {**school, "bclass": "commercial", "lon": 0.0016, "lat": 0.0016}  # inside the outline, not a member
        house = {**school, "bclass": "residential", "lon": 0.005, "lat": 0.005, "non_residential_poi": False}
        buildings = [{**school, "id": "in1"}, {**shop_inside_outline, "id": "out1"}, {**house, "id": "h1"}]
        # barangay listed first on purpose: the campus must still win its member building
        return build_zones_and_trees([brgy, campus], lon, lat, src, dst, np.full(n_e, 0.1), t0, usable, buildings)

    def test_member_goes_to_campus_rest_to_barangay(self):
        zones_out, _, assign, _ = self.run_it()
        by_building = {b: z for b, z, _ in assign}
        self.assertEqual(by_building[0], 1)  # member of the campus -> campus zone (index 1)
        self.assertEqual(by_building[1], 0)  # inside the outline but not a member -> barangay
        self.assertEqual(by_building[2], 0)
        self.assertEqual([z["idx"] for z in zones_out], [0, 1])
        self.assertEqual(zones_out[1]["kind"], "campus")
        self.assertNotIn("kind", zones_out[0])


if __name__ == "__main__":
    unittest.main()
