#!/usr/bin/env python3
"""Unit tests for the road inventory: tag parsing, source flags, junction splitting, junction control, edge link."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from build_road_inventory import (  # noqa: E402
    attributes,
    columnar,
    jurisdiction,
    junctions,
    link_edges,
    parse_width_m,
    segment_row,
    split_ways,
)


def way(wid: int, nodes: list[int], tags: dict[str, str]) -> dict:
    # nodes on a line along lon, 0.001 deg (~110 m) apart
    return {"type": "way", "id": wid, "nodes": nodes, "tags": tags,
            "geometry": [{"lat": 10.0, "lon": 123.0 + 0.001 * n} for n in nodes]}


class TagParsing(unittest.TestCase):
    def test_width(self):
        self.assertEqual(parse_width_m("7.5"), 7.5)
        self.assertEqual(parse_width_m("6 m"), 6.0)
        self.assertEqual(parse_width_m("20 ft"), 6.1)
        self.assertIsNone(parse_width_m("wide"))

    def test_jurisdiction(self):
        self.assertEqual(jurisdiction({"designation": "national_secondary_road", "highway": "tertiary"}), ("national", "osm"))
        self.assertEqual(jurisdiction({"highway": "primary", "ref": "N7"}), ("national", "derived"))
        self.assertEqual(jurisdiction({"highway": "secondary"}), ("city", "default"))
        self.assertEqual(jurisdiction({"highway": "residential"}), ("barangay", "default"))

    def test_tagged_values_are_osm(self):
        a = attributes({"highway": "primary", "lanes": "4", "maxspeed": "60", "surface": "asphalt", "width": "14"})
        self.assertEqual((a.lanes, a.lanes_src, a.lanes_dir), (4, "osm", 2))
        self.assertEqual((a.speed_kmh, a.speed_src), (60.0, "osm"))
        self.assertEqual((a.surface, a.paved, a.width_m, a.width_src), ("asphalt", True, 14.0, "osm"))
        self.assertEqual(a.cap_dir, 1600 * 2)
        self.assertEqual(a.confidence, 4)

    def test_untagged_values_are_flagged(self):
        a = attributes({"highway": "residential"})
        self.assertEqual((a.lanes, a.lanes_src, a.lanes_dir), (2, "default", 1))
        self.assertEqual((a.speed_kmh, a.speed_src), (30.0, "default"))
        self.assertEqual((a.surface, a.surface_src, a.paved), ("unknown", "default", None))
        self.assertEqual(a.width_src, "default")
        self.assertEqual(a.confidence, 0)
        # major roads without a surface tag are assumed paved
        self.assertEqual(attributes({"highway": "secondary"}).paved, True)

    def test_oneway_and_bridge(self):
        a = attributes({"highway": "tertiary", "oneway": "yes", "lanes": "2", "bridge": "yes", "bridge:name": "Lupit"})
        self.assertEqual((a.oneway, a.lanes_dir, a.bridge, a.bridge_name), (1, 2, True, "Lupit"))
        self.assertEqual(attributes({"highway": "tertiary", "junction": "roundabout"}).oneway, 1)


class Splitting(unittest.TestCase):
    def setUp(self):
        # A: 1-2-3-4 (main), B: 3-5-6 (side road from node 3)
        self.ways = [way(100, [1, 2, 3, 4], {"highway": "primary"}), way(200, [3, 5, 6], {"highway": "residential"})]

    def test_cut_at_shared_nodes(self):
        segs = split_ways(self.ways)
        pairs = [(s.way, s.a, s.b) for s in segs]
        self.assertEqual(pairs, [(100, 1, 3), (100, 3, 4), (200, 3, 6)])
        self.assertAlmostEqual(segs[0].length_m, 219.3, delta=1.0)

    def test_minor_roads_cut_where_they_meet_the_network_but_never_cut_it(self):
        # track 2-7-8 leaves the main road at node 2; service road 9-8 meets the track at 8
        minor = [way(300, [2, 7, 8], {"highway": "track", "tracktype": "grade2"}),
                 way(400, [9, 8], {"highway": "service", "service": "driveway"})]
        sim = split_ways(self.ways)
        self.assertEqual([(s.way, s.a, s.b) for s in sim], [(100, 1, 3), (100, 3, 4), (200, 3, 6)])  # unchanged
        mins = split_ways(minor, also_connect=self.ways)
        self.assertEqual([(s.way, s.a, s.b) for s in mins], [(300, 2, 8), (400, 9, 8)])
        self.assertTrue(all(not s.attrs.sim for s in mins) and all(s.attrs.sim for s in sim))

    def test_minor_road_attributes(self):
        t = attributes({"highway": "track", "tracktype": "grade2"})
        self.assertEqual((t.sim, t.subtype, t.lanes, t.speed_kmh, t.cap_dir), (False, "grade2", 1, 20.0, 0.0))
        self.assertEqual((t.surface, t.paved), ("gravel", False))
        d = attributes({"highway": "service", "service": "driveway"})
        self.assertEqual((d.sim, d.subtype, d.juris, d.speed_kmh), (False, "driveway", "private", 20.0))
        alley = attributes({"highway": "service", "service": "alley"})
        self.assertEqual(alley.juris, "barangay")
        self.assertEqual(attributes({"highway": "service", "access": "private"}).juris, "private")
        row = segment_row(0, split_ways([way(1, [1, 2], {"highway": "track"})])[0], "X")
        self.assertEqual((row["sim"], row["subtype"], row["access"]), (0, "", ""))

    def test_junction_control(self):
        segs = split_ways(self.ways + [way(300, [7, 3], {"highway": "residential"})])
        signals = [{"type": "node", "id": 3, "lat": 10.0, "lon": 123.003}]
        j = junctions(segs, signals, 10.0)
        self.assertEqual(len(j), 1)
        self.assertEqual((j[0]["osm_node"], j[0]["legs"], j[0]["control"], j[0]["top_class"]), (3, 4, "signal", "primary"))
        # a signal 15 m away (on the approach) still marks the junction, as the simulation's 25 m snap does
        near = [{"type": "node", "id": 999, "lat": 10.0, "lon": 123.003 + 0.00014}]
        self.assertEqual(junctions(segs, near, 10.0)[0]["control_src"], "derived")


class EdgeLink(unittest.TestCase):
    def test_exact_and_reverse_and_nearest(self):
        segs = split_ways([way(100, [1, 2, 3], {"highway": "primary"})])  # one segment 1 -> 3
        lon = np.array([123.001, 123.003, 123.0011], dtype=np.float32)
        lat = np.array([10.0, 10.0, 10.00005], dtype=np.float32)
        net = {"n_edges": 4, "lon": lon, "lat": lat,
               "src": np.array([0, 1, 2, 0], dtype=np.uint16), "dst": np.array([1, 0, 1, 2], dtype=np.uint16)}
        node_osm = [1, 3, None]  # node 2 has no OSM id (e.g. a hand-drawn road): falls back to geometry
        link = link_edges(net, node_osm, segs, 10.0)
        self.assertEqual(link["edge_segment"][:2], [0, 0])
        self.assertEqual(link["edge_dir"][:2], [1, -1])
        self.assertEqual(link["match"]["exact"], 2)
        self.assertEqual(link["edge_segment"][2], 0)  # nearest within 15 m
        self.assertEqual(link["match"]["unmatched"], 0)


class Columnar(unittest.TestCase):
    def test_dictionary_encoding(self):
        segs = split_ways([way(1, [1, 2], {"highway": "primary", "name": "A"}), way(2, [3, 4], {"highway": "primary", "name": "B"})])
        cols = columnar([segment_row(i, s, "Brgy") for i, s in enumerate(segs)])
        self.assertEqual(cols["name"]["values"], ["A", "B"])
        self.assertEqual(cols["name"]["index"], [0, 1])
        self.assertEqual(cols["hw"], {"values": ["primary"], "index": [0, 0]})
        self.assertEqual(cols["way"], [1, 2])
        # halfway point and bounding box for zooming to a segment
        self.assertAlmostEqual(cols["lon"][0], 123.0015, places=6)
        self.assertEqual((cols["x0"][0], cols["x1"][0], cols["y0"][0]), (123.001, 123.002, 10.0))


if __name__ == "__main__":
    unittest.main()
