#!/usr/bin/env python3
"""Unit tests for floor_rules."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from floor_rules import R, estimate_floors  # noqa: E402


def f(**kw):
    kw.setdefault("height_m", 10.5)
    return estimate_floors(**kw)


class FloorRuleTests(unittest.TestCase):
    def test_measured_data_always_wins(self):
        self.assertEqual(f(bclass="industrial", area_m2=2000, num_floors=4), (4, R["measured_floors"]))
        self.assertEqual(f(bclass="market", area_m2=900, height_m=12.8, height_source="measured"), (4, R["measured_height"]))

    def test_one_tall_volume_buildings_get_one_floor(self):
        self.assertEqual(f(bclass="commercial", area_m2=1800, name="Bacolod Public Market")[0], 1)
        self.assertEqual(f(bclass="civic", area_m2=700, name="Barangay Covered Court")[0], 1)
        self.assertEqual(f(bclass="religious", area_m2=300)[0], 1)
        self.assertEqual(f(bclass="industrial", area_m2=2400, height_m=8.5)[0], 1)
        self.assertEqual(f(bclass="retail", area_m2=500, poi_values={"fuel"})[0], 1)
        self.assertEqual(f(bclass="commercial", area_m2=120, name="Petron Gas Station")[0], 1)

    def test_tall_names_block_the_single_volume_keywords(self):
        floors, rule = f(bclass="commercial", area_m2=600, name="Market Tower Residences", height_m=14)
        self.assertNotEqual(rule, R["name_single"])
        self.assertEqual(f(bclass="mixed_use", area_m2=3000, name="SM City Bacolod", height_m=14.0), (4, R["mall_keep"]))

    def test_shops_by_footprint(self):
        self.assertEqual(f(bclass="retail", area_m2=25)[0], 1)
        self.assertEqual(f(bclass="commercial", area_m2=90)[0], 2)
        self.assertEqual(f(bclass="commercial", area_m2=700)[0], 3)
        self.assertEqual(f(bclass="commercial", area_m2=2200)[0], 2)

    def test_schools_civic_health_higher_ed(self):
        self.assertEqual(f(bclass="school", area_m2=120)[0], 1)
        self.assertEqual(f(bclass="school", area_m2=300)[0], 2)
        self.assertEqual(f(bclass="school", area_m2=800)[0], 3)
        self.assertEqual(f(bclass="hospital", area_m2=100)[0], 1)
        self.assertEqual(f(bclass="hospital", area_m2=1500)[0], 3)
        self.assertEqual(f(bclass="university", area_m2=400)[0], 2)
        self.assertEqual(f(bclass="university", area_m2=900)[0], 3)
        self.assertEqual(f(bclass="government", area_m2=60)[0], 1)

    def test_residential_keeps_the_height_based_figure(self):
        self.assertEqual(f(bclass="residential", area_m2=50, height_m=4.2), (1, R["legacy"]))
        self.assertEqual(f(bclass="residential", area_m2=250, height_m=7.8), (2, R["legacy"]))

    def test_missing_inputs_do_not_crash(self):
        self.assertEqual(estimate_floors(None, None)[0], 1)


class TableTests(unittest.TestCase):
    def test_floors_table_round_trip(self):
        import tempfile
        import uuid

        from building_tables import MAGIC_BFLR, floors_by_id, gers_bytes, pack_header

        ids = sorted(str(uuid.uuid4()) for _ in range(3))
        ids.sort(key=gers_bytes)
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "building_floors.bin"
            with path.open("wb") as fh:
                fh.write(pack_header(MAGIC_BFLR, 3, 0))
                for i in ids:
                    fh.write(gers_bytes(i))
                fh.write(bytes([1, 2, 3]))
                fh.write(bytes([4, 5, 6]))
            self.assertEqual(floors_by_id(path), dict(zip(ids, [1, 2, 3])))
            self.assertEqual(floors_by_id(Path(d) / "missing.bin"), {})


if __name__ == "__main__":
    unittest.main()
