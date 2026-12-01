#!/usr/bin/env python3
"""Unit tests for the offline scenario runner: index resolution, edit rules (same as the browser engine) and
the effect of closures and new roads on a Frank-Wolfe assignment, on a small two-bank network."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

import numpy as np

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from run_scenario import (  # noqa: E402
    CLOSED_T,
    Resolver,
    apply_edits,
    changed_links,
    kpis,
    prepare,
    split_polyline,
    utility,
)
from engine import assign as fast_assign  # noqa: E402
from engine.network import FastNetwork  # noqa: E402
from server import economy  # noqa: E402
from server.project import Project  # noqa: E402

LON0, LAT0, STEP = 122.95, 10.67, 0.001
# left bank 0 1 / 2 3, right bank 4 5 / 6 7, bridge 1-4, long detour 3-8-6; zone nodes 9 (left) and 10 (right)
XY = [(0, 0), (1, 0), (0, 1), (1, 1), (3, 0), (4, 0), (3, 1), (4, 1), (2, 4)]
PAIRS = [(0, 1), (0, 2), (1, 3), (2, 3), (4, 5), (4, 6), (5, 7), (6, 7), (1, 4), (3, 8), (8, 6)]
BRIDGE_BIN_EDGES = [16, 17]


def project() -> tuple[Project, dict]:
    lon = [LON0 + x * STEP for x, _ in XY] + [LON0 - STEP, LON0 + 5 * STEP]
    lat = [LAT0 + y * STEP for _, y in XY] + [LAT0, LAT0]
    zone = [False] * len(XY) + [True, True]
    src, dst = [], []
    for a, b in PAIRS:
        src += [a, b]
        dst += [b, a]
    n_road = len(src)
    # zone connectors: 9 <-> 0, 10 <-> 5
    src += [9, 0, 10, 5]
    dst += [0, 9, 5, 10]
    length = []
    for u, v in zip(src, dst):
        length.append(max(0.001, float(np.hypot((lon[v] - lon[u]) * 109.4, (lat[v] - lat[u]) * 110.57))))
    t0 = [L / 40 * 60 for L in length]
    net = FastNetwork([f"osm{i}" for i in range(len(lon))], lat, lon, zone, [f"e{i}" for i in range(len(src))], src, dst,
                      length, [800.0] * len(src), {"car": np.array(t0)}, {"car": np.array(length)}, t0_ref=t0)
    P = Project()
    P.set_network(net, [None] * len(src), "test")
    P.install_modes([dict(c) for c in economy.DEFAULT_MODES])
    P.od = {"osm9": {"osm10": 400.0}, "osm10": {"osm9": 300.0}}
    # the browser's network: road nodes 0..8 in the same positions, road edges in the same order
    bin_net = {"n_nodes": len(XY), "n_edges": n_road, "lon": np.array(lon[: len(XY)]), "lat": np.array(lat[: len(XY)]),
               "src": np.array(src[:n_road]), "dst": np.array(dst[:n_road])}
    return P, bin_net


def assign(P: Project) -> fast_assign.AssignResult:
    return fast_assign.assign(P.net, dict(P.modes), dict(P.od), max_iterations=10, gap_tolerance=0.01)


def scenario(edits: list[dict]) -> dict:
    return {"version": 1, "id": "t", "name": "t", "place": "test", "base": {}, "edits": edits}


class Resolution(unittest.TestCase):
    def test_bin_indices_map_to_state(self):
        P, b = project()
        r = Resolver(P, b, None, None)
        self.assertEqual(r.state_node(4), 4)
        self.assertEqual(r.state_edge(16), 16)
        link = {"edge_segment": [-1] * 16 + [7, 7] + [-1] * 4, "edge_dir": [0] * 16 + [1, -1] + [0] * 4}
        r2 = Resolver(P, b, link, None)
        self.assertEqual(r2.bin_edges({"id": "x", "segments": [7]}, []), [16, 17])
        warn: list[str] = []
        Resolver(P, b, None, None).bin_edges({"id": "x", "segments": [7]}, warn)
        self.assertIn("segments need", warn[0])

    def test_split_polyline_matches_browser(self):
        a, c, p = split_polyline([(0, 0), (0.002, 0), (0.004, 0)], 0.25)
        self.assertAlmostEqual(p[0], 0.001, places=6)
        self.assertEqual((len(a), len(c)), (2, 3))


class Edits(unittest.TestCase):
    def test_close_bridge_moves_traffic_to_detour(self):
        base, b = project()
        prepare(base, set(), {})
        rb = assign(base)
        self.assertGreater(rb.total_flow[16], 20)  # PCU after mode choice

        P, b = project()
        app = apply_edits(P, scenario([{"id": "c", "kind": "close", "edges": BRIDGE_BIN_EDGES}]), Resolver(P, b, None, None), set())
        prepare(P, app["signals"], app["mode_closed"])
        self.assertEqual(app["stats"]["closed"], 2)
        self.assertTrue(np.all(P.net.t0["car"][BRIDGE_BIN_EDGES] >= CLOSED_T))
        rs = assign(P)
        self.assertLess(rs.total_flow[16], 1e-6)
        self.assertGreater(rs.total_flow[18], 20)  # 3 -> 8 on the detour
        self.assertGreater(kpis(P, rs)["pcu_km"], kpis(base, rb)["pcu_km"])
        links = changed_links(rb.total_flow, rs.total_flow, app["n_state_edges"], app["appended_from"], None, {})
        self.assertEqual(links["decreases"][0]["scenario_pcu"], 0.0)
        self.assertTrue(links["increases"])

    def test_mode_closure_only_hits_that_mode(self):
        P, b = project()
        app = apply_edits(P, scenario([{"id": "c", "kind": "close", "edges": BRIDGE_BIN_EDGES, "modes": ["car"]}]), Resolver(P, b, None, None), set())
        prepare(P, app["signals"], app["mode_closed"])
        self.assertTrue(np.all(P.net.t0["car"][BRIDGE_BIN_EDGES] >= CLOSED_T))
        self.assertTrue(np.all(P.net.t0["motorcycle"][BRIDGE_BIN_EDGES] < CLOSED_T))

    def test_new_bridge_from_mid_edge(self):
        P, b = project()
        edits = [
            {"id": "c", "kind": "close", "edges": BRIDGE_BIN_EDGES + [18, 19, 20, 21]},
            {"id": "r", "kind": "addRoad", "points": [[LON0 + 0.5 * STEP, LAT0 + STEP], [LON0 + 3 * STEP, LAT0 + STEP]],
             "start": {"edge": 6, "t": 0.5}, "end": {"node": 6}, "speedKmh": 40, "lanesPerDir": 1, "roadClass": "tertiary",
             "twoWay": True, "structure": "bridge"},
        ]
        n0 = P.net.n_edges
        app = apply_edits(P, scenario(edits), Resolver(P, b, None, None), set())
        prepare(P, app["signals"], app["mode_closed"])
        self.assertEqual(app["stats"]["added_nodes"], 1)
        self.assertEqual(app["stats"]["added_edges"], 6)
        self.assertEqual(app["appended_from"][:4], [6, 6, 7, 7])
        self.assertIn(6, P.closed)
        self.assertAlmostEqual(P.net.length[n0] + P.net.length[n0 + 1], P.net.length[6], places=3)
        r = assign(P)
        self.assertEqual(r.unreachable_trips, 0)
        self.assertGreater(r.total_flow[n0 + 4], 20)  # the new bridge carries the river crossing

    def test_modify_and_signals(self):
        P, b = project()
        cap0 = P.net.capacity[16]
        app = apply_edits(P, scenario([
            {"id": "m", "kind": "modify", "edges": [16], "speedKmh": 20, "capacityFactor": 0.5},
            {"id": "s", "kind": "signal", "node": 4, "action": "add"},
            {"id": "t", "kind": "signal", "node": 4, "action": "retime", "cycleSec": 80},
        ]), Resolver(P, b, None, None), set())
        prepare(P, app["signals"], app["mode_closed"])
        self.assertAlmostEqual(P.net.capacity[16], cap0 * 0.5)
        ref = P.net.length[16] / 20 * 60
        self.assertAlmostEqual(P.net.t0_ref[16], ref, places=4)
        self.assertIn(4, app["signals"])
        self.assertEqual(app["stats"]["retimed_ignored"], 1)
        # +20 s on motorised modes into node 4 (edge 16 ends there), walking unchanged
        walk_kmh = 4.5
        self.assertAlmostEqual(P.net.t0["walk"][16], P.net.length[16] / walk_kmh * 60, places=4)
        car = min(20 * 0.95, 80)
        self.assertAlmostEqual(P.net.t0["car"][16], P.net.length[16] / car * 60 + 20 / 60, places=4)


class ControlsAndUtility(unittest.TestCase):
    def test_junction_control_and_direction_edits(self):
        P, b = project()
        app = apply_edits(P, scenario([
            {"id": "j1", "kind": "junction", "node": 4, "control": "signal"},
            {"id": "j2", "kind": "junction", "node": 4, "control": "allway-stop",
             "approaches": [{"edge": 16, "banTurns": ["left", "u"]}]},
            {"id": "j3", "kind": "junction", "node": 5, "control": "signal", "enabled": False},
        ]), Resolver(P, b, None, None), set())
        self.assertNotIn(4, app["signals"])  # the later all-way stop replaced the signal
        self.assertNotIn(5, app["signals"])  # switched off
        st = app["stats"]
        self.assertEqual((st["signals_added"], st["signals_removed"], st["controls_set"]), (1, 1, 2))
        self.assertEqual((st["controls_ignored"], st["turn_bans_ignored"], st["edits_off"]), (1, 2, 1))

    def test_lanes_per_direction(self):
        P, b = project()
        cap0 = P.net.capacity[16]
        app = apply_edits(P, scenario([{"id": "m", "kind": "modify", "edges": [16], "lanesFwd": 3}]), Resolver(P, b, None, None), set())
        prepare(P, app["signals"], app["mode_closed"])
        old = max(1, round(cap0 / 800))
        self.assertAlmostEqual(P.net.capacity[16], cap0 / old * 3)

    def test_no_lanes_one_way_closes_that_direction(self):
        P, b = project()
        apply_edits(P, scenario([{"id": "m", "kind": "modify", "edges": [16], "lanesFwd": 0}]), Resolver(P, b, None, None), set())
        self.assertIn(16, P.closed)

    def test_utility_scores_a_better_network_higher(self):
        base = {"pcu_hours": 1000.0, "avg_speed_kmh": 20.0, "links_vc_085": 100, "unreachable_trips": 0.0, "person_trips": 1e5}
        better = {**base, "pcu_hours": 900.0, "avg_speed_kmh": 22.0, "links_vc_085": 90}
        worse = {**base, "unreachable_trips": 5000.0}
        self.assertAlmostEqual(utility(base, base)["score"], 0.0)
        self.assertAlmostEqual(utility(base, better)["terms"]["tripTime"], 50.0)  # 10% fewer hours x 5
        self.assertGreater(utility(base, better)["score"], 0)
        self.assertAlmostEqual(utility(base, worse)["terms"]["unreachable"], -40.0)  # 5% x 8
        self.assertEqual(utility(base, better, {"tripTime": 0})["terms"]["tripTime"], 0.0)


class ScenarioFiles(unittest.TestCase):
    def test_example_files_parse(self):
        for f in (SCRIPTS_DIR.parent / "scenarios").glob("*/*.json"):
            s = json.loads(f.read_text(encoding="utf-8"))
            self.assertEqual(s["version"], 1, f)
            self.assertTrue(s["edits"], f)


if __name__ == "__main__":
    unittest.main()
