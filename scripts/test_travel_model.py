#!/usr/bin/env python3
"""Unit tests for the province travel model (scripts/model) on small synthetic networks."""

from __future__ import annotations

import struct
import sys
import unittest
from pathlib import Path

import numpy as np

SCRIPTS_DIR = Path(__file__).resolve().parent
for p in (SCRIPTS_DIR, SCRIPTS_DIR.parent / "vendor" / "trafficsim"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from model import assign as AS  # noqa: E402
from model import distribution as D  # noqa: E402
from model import mode_choice as MC  # noqa: E402
from model import skims as S  # noqa: E402
from model import subarea as SA  # noqa: E402
from model import time_of_day as TD  # noqa: E402
from model.network import MODES, ProvinceNetwork, Zone  # noqa: E402


def line_network() -> ProvinceNetwork:
    """3 zones on a line of road nodes: z0 - r3 - r4 - r5 - z1, plus z2 on r5. Each road link 1 km, 1 minute."""
    ids = ["a:z0", "b:z1", "b:z2", "osm3", "osm4", "osm5"]
    lon = np.array([0.0, 0.03, 0.031, 0.0, 0.01, 0.02])
    lat = np.zeros(6)
    is_zone = np.array([True, True, True, False, False, False])
    pairs = [(0, 3), (3, 0), (3, 4), (4, 3), (4, 5), (5, 4), (5, 1), (1, 5), (5, 2), (2, 5)]
    src = np.array([a for a, _ in pairs])
    dst = np.array([b for _, b in pairs])
    conn = is_zone[src] | is_zone[dst]
    length = np.where(conn, 0.1, 1.0)
    t = np.where(conn, 0.1, 1.0)
    zones = [Zone(0, "a", "A", 0, 100, 10, 10, 1, 0, 0), Zone(1, "b", "B", 1, 100, 100, 50, 1, 0.03, 0),
             Zone(2, "b", "C", 2, 100, 50, 50, 1, 0.031, 0)]
    cfg = [{"id": m, "cost_per_km": 1.0, "occupancy": 1.0, "pcu": 1.0, "asc": 0.0, "target": 0.2} for m in MODES]
    return ProvinceNetwork(places=["a", "b"], node_ids=ids, lon=lon, lat=lat, is_zone=is_zone,
                           node_lgu=np.array([0, 1, 1, 0, -1, 1]), src=src, dst=dst, length_km=length,
                           capacity=np.full(len(src), 1000.0), t0={m: t.copy() for m in MODES},
                           cost={m: np.zeros(len(src)) for m in MODES}, lanes=np.ones(len(src), np.uint8),
                           is_connector=conn, edge_lgu=np.where(src == 3, 0, np.where(dst == 3, 0, 1)).astype(np.int16),
                           zones=zones, mode_cfg=cfg, b_cost=-0.04, b_dur=-0.05)


class Skims(unittest.TestCase):
    def test_times_and_distances_follow_paths(self):
        net = line_network()
        tt, km = S.path_skims(net, {"car": net.t0["car"]}, workers=1)
        self.assertAlmostEqual(tt["car"][0, 1], 0.1 + 2.0 + 0.1, places=6)  # z0 -> r3 -> r4 -> r5 -> z1
        self.assertAlmostEqual(km["car"][0, 1], 2.2, places=6)
        self.assertAlmostEqual(km["car"][1, 2], 0.2, places=6)  # z1 -> r5 -> z2, never through another zone
        self.assertEqual(tt["car"][2, 2], 0.0)


class ModeChoice(unittest.TestCase):
    def test_nested_logit_properties(self):
        rng = np.random.default_rng(1)
        V = {m: rng.normal(-2, 1, (4, 4)) for m in MODES}
        P, ls = MC.probabilities(V)
        total = sum(P.values())
        np.testing.assert_allclose(total, 1.0, atol=1e-9)
        self.assertTrue((ls >= np.max(np.stack(list(V.values())), 0) - 1e-9).all())  # logsum >= best utility
        V2 = dict(V)
        V2["car"] = V["car"] + 1.0
        P2, _ = MC.probabilities(V2)
        self.assertTrue((P2["car"] > P["car"]).all())
        self.assertTrue((P2["motorcycle"] < P["motorcycle"]).all())


class Distribution(unittest.TestCase):
    def test_doubly_constrained_furness(self):
        P = np.array([100.0, 200.0, 300.0])
        A = np.array([250.0, 250.0, 100.0])
        c = np.array([[1.0, 5.0, 9.0], [5.0, 1.0, 4.0], [9.0, 4.0, 1.0]])
        T, it = D.gravity(P, A, D.deterrence(c, 0.5, 5.0), True, tol=1e-6)
        np.testing.assert_allclose(T.sum(1), P, rtol=1e-6)
        np.testing.assert_allclose(T.sum(0), A, rtol=1e-5)
        self.assertLess(it, 200)

    def test_singly_constrained_keeps_productions(self):
        P = np.array([10.0, 20.0])
        T, _ = D.gravity(P, np.array([1.0, 3.0]), np.ones((2, 2)), False)
        np.testing.assert_allclose(T.sum(1), P)
        self.assertAlmostEqual(T[0, 1] / T[0, 0], 3.0)

    def test_tiers(self):
        t = D.tiers(np.array([0, 0, 1, 2]), np.array([True, True, False]))
        self.assertEqual(t[0, 0], 0)
        self.assertEqual(t[0, 1], 1)
        self.assertEqual(t[0, 2], 3)  # both LGUs in the metro cluster
        self.assertEqual(t[0, 3], 2)


class TimeOfDay(unittest.TestCase):
    def test_factors_sum_to_one(self):
        f = TD.factors()
        for p, d in f.items():
            for k, v in d.items():
                self.assertAlmostEqual(float(v.sum()), 1.0, places=9, msg=f"{p} {k}")
        self.assertEqual(TD.peak_hour(), 7)

    def test_pa_to_od_conserves_daily_trips(self):
        pa = {"hbw": np.array([[0.0, 10.0], [0.0, 0.0]]), "nhb": np.array([[0.0, 4.0], [0.0, 0.0]])}
        od = TD.od_for_hours(pa, list(range(24)))
        self.assertAlmostEqual(float(od.sum()), 2 * 10 + 4, places=6)
        self.assertAlmostEqual(float(od[1, 0]), 10.0, places=6)  # the return trips


class Assignment(unittest.TestCase):
    def test_flows_on_path_and_congestion(self):
        net = line_network()
        dem = np.zeros((3, 3))
        dem[0, 1] = 500.0
        y = AS.all_or_nothing(net, net.t0["car"], dem, workers=1)
        on_path = [k for k, (a, b) in enumerate(zip(net.src, net.dst)) if (a, b) in ((0, 3), (3, 4), (4, 5), (5, 1))]
        np.testing.assert_allclose(y[on_path], 500.0)
        self.assertAlmostEqual(float(y.sum()), 2000.0)
        sig = np.zeros(net.n_edges, bool)
        t = AS.link_time(np.ones(3), np.array([0.0, 1000.0, 2000.0]), np.full(3, 1000.0), np.array([False, False, True]))
        self.assertAlmostEqual(float(t[0]), 1.0)
        self.assertAlmostEqual(float(t[1]), 1.15)
        self.assertGreater(float(t[2]), 1.0)  # Akcelik delay over capacity
        del sig


class Dmat(unittest.TestCase):
    def test_header_round_trip(self):
        M = np.arange(2 * 2 * 3 * 3, dtype=np.float32).reshape(2, 2, 3, 3)
        raw = struct.pack("<8I", SA.MAGIC_DMAT, SA.DMAT_VERSION, 2, 2, 2, 1, 0, 0) + M.astype("<f4").tobytes()
        hdr = struct.unpack_from("<8I", raw, 0)
        self.assertEqual(hdr[:6], (SA.MAGIC_DMAT, 1, 2, 2, 2, 1))
        back = np.frombuffer(raw, "<f4", offset=32).reshape(2, 2, 3, 3)
        np.testing.assert_array_equal(back, M)
        self.assertEqual(raw[:4], b"DMAT")


if __name__ == "__main__":
    unittest.main()
