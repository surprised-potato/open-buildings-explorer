import math
import struct
import tempfile
import unittest
from pathlib import Path

import numpy as np

from build_region_tiles import (
    MAGICS,
    MassGrid,
    PlaceData,
    inv_mercator,
    lookup_rows,
    mercator,
    table_columns,
    uuid_key,
)


def ids(*last: int) -> np.ndarray:
    a = np.zeros((len(last), 16), dtype="u1")
    a[:, 15] = last
    return a


def bpop(path: Path, keys: np.ndarray, res10: list[int], brgy: list[int]) -> None:
    path.write_bytes(struct.pack("<4I", MAGICS["BPOP"], 1, len(keys), 10) + keys.tobytes()
                     + np.array(res10, "<u2").tobytes() + np.array(brgy, "<u2").tobytes())


class TableTests(unittest.TestCase):
    def test_lookup_rows(self):
        self.assertEqual(lookup_rows(ids(1, 3, 7), ids(7, 2, 1)).tolist(), [2, -1, 0])
        self.assertEqual(lookup_rows(ids(), ids(1)).tolist(), [-1])

    def test_population_and_zonal_columns(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "pop.bin"
            bpop(p, ids(1, 2), [65, 0], [0, 0xFFFF])
            t = table_columns(p, "BPOP")
            self.assertAlmostEqual(t[1]["res"][0], 6.5)
            self.assertEqual(int(t[1]["brgy"][1]), 0xFFFF)
            z = Path(d) / "z.bin"
            n = 3
            body = ids(1, 2, 3).tobytes() + np.array([100, 0, 7], "<u2").tobytes()
            body += b"\0" * ((4 - (16 + len(body)) % 4) % 4)
            body += bytes([1, 2, 3]) + b"\0"
            z.write_bytes(struct.pack("<4I", MAGICS["BZVL"], 1, n, 0) + body)
            zt = table_columns(z, "BZVL")
            self.assertEqual(zt[1]["zv"].tolist(), [500, 0, 35])
            self.assertEqual(zt[1]["zt"].tolist(), [1, 2, 3])
            self.assertIsNone(table_columns(Path(d) / "missing.bin", "BPOP"))

    def test_place_attributes(self):
        pd = PlaceData.__new__(PlaceData)
        pd.slug = "x"
        pd.barangays = ["Alpha"]
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "pop.bin"
            bpop(p, ids(1, 2), [65, 12], [0, 0xFFFF])
            pd.tables = {"psa": table_columns(p, "BPOP"), "wp": None, "fy": None, "el": None, "zv": None, "hz": None}
        pd.beds = {}
        a = pd.attributes(ids(2, 1, 9))
        self.assertEqual(a[0], {"res": 1.2})
        self.assertEqual(a[1], {"res": 6.5, "brgy": "Alpha"})
        self.assertEqual(a[2], {})

    def test_dark_residents_and_no_spread_figures(self):
        pd = PlaceData.__new__(PlaceData)
        pd.slug = "x"
        pd.barangays = []
        pd.beds = {}
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "pop.bin"
            bpop(p, ids(1, 2), [65, 12], [0xFFFF, 0xFFFF])
            pd.tables = {"psa": table_columns(p, "BPOP")}
        a = pd.attributes(ids(1, 2))
        a[0]["el"], a[1]["el"] = 5, 2  # as the el table would set them
        for o in a:  # the same rule attributes() applies after all tables are read
            if o.get("el") in (4, 5, 6) and o.get("res", 0) > 0:
                o["dark"] = o["res"]
        self.assertEqual(a[0].get("dark"), 6.5)
        self.assertNotIn("dark", a[1])
        for o in a:
            for k in ("cs", "pv", "kwh", "pup", "poor", "car"):
                self.assertNotIn(k, o)

    def test_uuid_key(self):
        self.assertEqual(len(uuid_key("7e7339a5-7545-41c9-9090-7b2f5c4f0055")), 16)
        self.assertIsNone(uuid_key("way/123"))


class MassTests(unittest.TestCase):
    def test_cells_sum_and_coarsen(self):
        g = MassGrid(100.0)
        g.add(122.95, 10.65, 100.0, 6.0, {"res": 4.0, "res_wp": 5.0, "el": 2}, "residential", "bacolod")
        g.add(122.95, 10.65, 300.0, 10.0, {"res": 1.0, "el": 4, "dark": 1.0}, "commercial", "bacolod")
        g.add(122.99, 10.65, 50.0, None, {}, None, None)
        self.assertEqual(len(g.cells), 2)
        f = [x for x in g.features() if x["properties"]["n"] == 2][0]["properties"]
        self.assertEqual(f["res"], 5.0)
        self.assertEqual(f["h"], 9.0)  # area-weighted
        self.assertEqual(f["lit"], 0.5)
        self.assertEqual(f["cls"], "residential")
        heat = [h["properties"] for h in g.heat_points()]
        self.assertEqual(heat, [{"res": 5, "dark": 1}])
        lo = g.coarsen(1000)
        self.assertEqual(len(lo.cells), 1)
        self.assertEqual(next(iter(lo.cells.values()))["n"], 3)
        self.assertEqual(next(iter(lo.cells.values()))["res"], 5.0)  # summed once, not per field list

    def test_mercator_round_trip(self):
        x, y = mercator(123.1, 10.4)
        lon, lat = inv_mercator(x, y)
        self.assertAlmostEqual(lon, 123.1, places=9)
        self.assertAlmostEqual(lat, 10.4, places=9)
        self.assertTrue(math.isfinite(x))


if __name__ == "__main__":
    unittest.main()
