#!/usr/bin/env python3
"""Unit tests for scripts/lanes.py: lane parsing, PKJI capacity, saturation flow and the per-edge mapping."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
for p in (SCRIPTS_DIR, SCRIPTS_DIR.parent / "vendor" / "trafficsim"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import lanes as L  # noqa: E402


class Parsing(unittest.TestCase):
    def test_forward_backward_tags(self):
        ln = L.parse({"highway": "tertiary", "lanes": "3", "lanes:forward": "2", "lanes:backward": "1"}, True)
        self.assertEqual((ln.lanes_fwd, ln.lanes_bwd, ln.center_turn, ln.lanes_src), (2, 1, 0, "osm"))

    def test_odd_two_way_gets_centre_turn_lane(self):
        ln = L.parse({"highway": "primary", "lanes": "3"}, True)
        self.assertEqual((ln.lanes_fwd, ln.lanes_bwd, ln.center_turn), (1, 1, 1))
        self.assertEqual(ln.lanes_total, 3)

    def test_oneway_and_reverse(self):
        self.assertEqual((L.parse({"highway": "secondary", "oneway": "yes", "lanes": "2"}, True).lanes_fwd,
                          L.parse({"highway": "secondary", "oneway": "-1", "lanes": "2"}, True).lanes_bwd), (2, 2))
        self.assertEqual(L.parse({"highway": "secondary", "oneway": "-1", "lanes": "2"}, True).lanes_fwd, 0)

    def test_width_only_is_derived(self):
        ln = L.parse({"highway": "residential", "width": "7"}, True)
        self.assertEqual((ln.lanes_fwd, ln.lanes_bwd, ln.lanes_src, ln.width_src, ln.carriageway_m), (1, 1, "derived", "osm", 7.0))

    def test_width_too_narrow_for_tagged_lanes(self):
        ln = L.parse({"highway": "residential", "lanes": "2", "width": "2.5"}, True)
        self.assertEqual(ln.lanes_src, "derived")
        self.assertGreaterEqual(ln.lane_width_m, 2.5)
        ow = L.parse({"highway": "service", "oneway": "yes", "lanes": "2", "width": "3"}, True)
        self.assertEqual((ow.lanes_fwd, ow.lane_width_m), (1, 3.0))

    def test_defaults_by_area_type(self):
        self.assertEqual(L.parse({"highway": "trunk"}, True).lanes_fwd, 2)
        self.assertEqual(L.parse({"highway": "trunk"}, False).lanes_fwd, 1)
        self.assertEqual(L.parse({"highway": "residential"}, True).lanes_src, "default")

    def test_single_shared_lane(self):
        ln = L.parse({"highway": "residential", "lanes": "1"}, True)
        self.assertEqual((ln.lanes_fwd, ln.lanes_bwd), (1, 1))
        self.assertLess(ln.carriageway_m, 5.0)

    def test_override_wins(self):
        ln = L.parse({"highway": "primary"}, True, {"lanes_fwd": 3, "lanes_bwd": 3})
        self.assertEqual((ln.lanes_fwd, ln.lanes_src), (3, "override"))

    def test_turn_lanes(self):
        ln = L.parse({"highway": "primary", "oneway": "yes", "lanes": "3", "turn:lanes": "left|through|through;right"}, True)
        self.assertEqual(ln.turn_fwd, "left|through|through;right")


class Capacity(unittest.TestCase):
    def test_pkji_reference_values(self):
        # 2/2 undivided, 7 m carriageway, very low friction, city of 1-3 M: 2900 x 1.00 x 0.95 x 1.00 / 2
        ln = L.parse({"highway": "secondary", "width": "7"}, True)
        self.assertAlmostEqual(L.capacity(ln, True, True, "VL", 2e6), 2900 * 0.95 / 2, delta=1)
        # one-way 2 lanes of 3.5 m, low friction, 0.6 M city: 1650 x 2 x 1.00 x 0.94 x 0.94
        ow = L.parse({"highway": "secondary", "oneway": "yes", "lanes": "2", "width": "7"}, True)
        self.assertAlmostEqual(L.capacity(ow, True, True, "L", 6e5), 1650 * 2 * 0.94 * 0.94, delta=1)
        self.assertEqual(L.capacity(ow, False, True, "L", 6e5), 0.0)

    def test_friction_and_width_lower_capacity(self):
        ln = L.parse({"highway": "residential"}, True)
        caps = [L.capacity(ln, True, True, f, 6e5) for f in L.FRICTION]
        self.assertEqual(caps, sorted(caps, reverse=True))
        narrow = L.parse({"highway": "residential", "width": "4"}, True)
        self.assertLess(L.capacity(narrow, True, True, "M", 6e5), L.capacity(ln, True, True, "M", 6e5))

    def test_default_residential_close_to_old_rule(self):
        # The old simulation used 800 veh/h per direction for local streets; PKJI with defaults lands nearby.
        ln = L.parse({"highway": "residential"}, True)
        self.assertTrue(700 < L.capacity(ln, True, True, "M", 6e5) < 1000)

    def test_saturation_flow(self):
        ln = L.parse({"highway": "primary", "oneway": "yes", "lanes": "2", "width": "7"}, True)
        self.assertAlmostEqual(L.sat_flow_per_lane(ln, "VL"), 600 * 3.5, delta=1)
        self.assertLess(L.sat_flow_per_lane(ln, "VH"), L.sat_flow_per_lane(ln, "VL"))

    def test_city_size(self):
        self.assertEqual([L.city_size_factor(p) for p in (5e4, 3e5, 6e5, 2e6, 4e6)], [0.86, 0.90, 0.94, 1.00, 1.04])


class EdgeMapping(unittest.TestCase):
    def test_pairs_follow_build_graph_cuts(self):
        def way(wid, nodes, tags):
            return {"id": wid, "nodes": nodes, "tags": tags,
                    "geometry": [{"lat": 10.0, "lon": 123.0 + 0.001 * n} for n in nodes]}
        idx = L.way_pair_index([way(1, [1, 2, 3, 4], {"highway": "primary", "oneway": "yes", "lanes": "2"}),
                                way(2, [3, 5], {"highway": "residential"})])
        self.assertIn((1, 3), idx)
        self.assertIn((3, 4), idx)
        self.assertNotIn((1, 2), idx)  # node 2 is not a junction
        w, along, _ = idx[(3, 1)]
        self.assertEqual((w["id"], along), (1, False))


if __name__ == "__main__":
    unittest.main()
