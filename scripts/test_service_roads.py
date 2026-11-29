#!/usr/bin/env python3
"""Unit tests for the simulated service roads: the selection rule and the splice into an existing state."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO = SCRIPTS_DIR.parent
for p in (SCRIPTS_DIR, REPO / "vendor" / "trafficsim"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import osm_import  # noqa: E402
import service_roads  # noqa: E402
from server import economy  # noqa: E402
from server.project import Project  # noqa: E402


def way(wid: int, pts: list[tuple[int, float, float]], tags: dict[str, str]) -> dict:
    """pts: (osm node id, x, y) on a local grid, 1 unit = 0.001 deg."""
    return {"type": "way", "id": wid, "nodes": [n for n, _, _ in pts], "tags": tags,
            "geometry": [{"lat": 10.0 + 0.001 * y, "lon": 123.0 + 0.001 * x} for _, x, y in pts]}


def urban_box(x0: float, y0: float, x1: float, y1: float):
    from shapely.geometry import box
    from shapely.strtree import STRtree

    g = box(123.0 + 0.001 * x0, 10.0 + 0.001 * y0, 123.0 + 0.001 * x1, 10.0 + 0.001 * y1)
    return STRtree([g]), 1


class Selection(unittest.TestCase):
    def test_rule(self):
        urban = urban_box(-1, -1, 5, 5)
        ways = [
            way(1, [(1, 0, 0), (2, 1, 0)], {"highway": "service"}),
            way(2, [(3, 0, 1), (4, 1, 1)], {"highway": "service", "service": "alley"}),
            way(3, [(5, 0, 2), (6, 1, 2)], {"highway": "service", "service": "driveway"}),
            way(4, [(7, 0, 3), (8, 1, 3)], {"highway": "service", "access": "private"}),
            way(5, [(9, 0, 4), (10, 1, 4)], {"highway": "track"}),
            way(6, [(11, 20, 0), (12, 21, 0)], {"highway": "service"}),  # outside the urban area
            way(7, [(13, 0, 0), (14, 0, 1)], {"highway": "service", "maxspeed": "10"}),
        ]
        got = service_roads.select(ways, urban)
        self.assertEqual([w["id"] for w in got], [1, 2, 7])
        self.assertEqual(got[0]["tags"]["maxspeed"], "20")
        self.assertEqual(got[2]["tags"]["maxspeed"], "10")
        self.assertNotIn(service_roads.SPEED_TAG, got[2]["tags"])
        self.assertEqual(service_roads.strip_injected(got[0]["tags"]), {"highway": "service"})
        self.assertNotIn("maxspeed", ways[0]["tags"])  # input not modified
        self.assertEqual(service_roads.select(ways, None), [])


def project(ways: list[dict]) -> Project:
    P = Project()
    nodes, edges = osm_import.build_graph({"elements": ways}, next(iter(P.modes)), max_edges=None)
    P.load_objects(nodes, edges, name="test")
    P.install_modes(economy.DEFAULT_MODES)
    return P


class Splice(unittest.TestCase):
    def setUp(self):
        # Main road 1-2-3-4 along y=0 (node 2 is a shape point, not a junction), side road 3-5.
        self.roads = [way(100, [(1, 0, 0), (2, 1, 0), (3, 2, 0), (4, 3, 0)], {"highway": "residential"}),
                      way(200, [(3, 2, 0), (5, 2, 1)], {"highway": "residential"})]
        self.P = project(self.roads)
        self.before = (list(self.P.net.edge_ids), self.P.net.n_nodes, self.P.net.src.copy(), self.P.net.dst.copy())
        self.len0 = float(self.P.net.length.sum())

    def test_join_mid_edge_splits_and_keeps_indices(self):
        # Service road from shape point 2 down to 6 and back up to 5 (a loop through the block).
        svc = service_roads.select([way(300, [(2, 1, 0), (6, 1, 1), (5, 2, 1)], {"highway": "service"})], urban_box(-1, -1, 5, 5))
        old_ids, n0, src0, dst0 = self.before
        e_before = len(old_ids)
        rep = service_roads.splice(self.P, svc, self.roads)
        net = self.P.net
        self.assertEqual(rep["edges_split"], 2)  # 1->3 and 3->1 cut at node 2
        self.assertEqual(rep["edges_added"], 2)  # 2-6-5 is one segment (6 is not a junction), both ways
        self.assertEqual(net.n_edges, e_before + 2 + 2)
        self.assertEqual(net.node_ids[:n0], self.P.net.node_ids[:n0])
        self.assertIn("osm2", net.node_index)
        self.assertEqual(list(net.edge_ids[:e_before]), old_ids)  # existing edges keep their index and id
        # a split edge now ends at node 2, and its other half continues to the old end
        n2 = net.node_index["osm2"]
        for e in range(e_before):
            if net.dst[e] == n2:
                self.assertEqual(net.src[e], src0[e])
                tail = [k for k in range(e_before, net.n_edges) if net.src[k] == n2 and net.dst[k] == dst0[e]]
                self.assertEqual(len(tail), 1)
        # the split halves add up to the old lengths, and every mode has times for every edge
        self.assertAlmostEqual(float(net.length[:e_before + 2].sum()), self.len0, places=6)
        for m, a in net.t0.items():
            self.assertEqual(len(a), net.n_edges, m)
        self.assertEqual(len(self.P.geom), net.n_edges)

    def test_unconnected_service_road_is_dropped(self):
        svc = service_roads.select([way(400, [(10, 10, 10), (11, 11, 10)], {"highway": "service"})], urban_box(-1, -1, 20, 20))
        e_before = len(self.before[0])
        rep = service_roads.splice(self.P, svc, self.roads)
        self.assertEqual((rep["edges_added"], rep["edges_dropped_unconnected"]), (0, 2))
        self.assertEqual((self.P.net.n_edges, self.P.net.n_nodes), (e_before, self.before[1]))

    def test_oneway_service_road(self):
        svc = service_roads.select([way(500, [(4, 3, 0), (7, 3, 1), (5, 2, 1)], {"highway": "service", "oneway": "yes"})],
                                   urban_box(-1, -1, 5, 5))
        rep = service_roads.splice(self.P, svc, self.roads)
        self.assertEqual(rep["edges_added"], 1)  # 4->5 only (7 is a shape point)


if __name__ == "__main__":
    unittest.main()
