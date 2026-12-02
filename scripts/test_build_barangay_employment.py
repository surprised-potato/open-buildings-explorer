import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_barangay_employment as bb  # noqa: E402


def fixture():
    emp = {"path": "lfs-regional",
           "lgu": {"jobs": 1000.0, "sector_jobs": {"agriculture_forestry": 300.0, "fishing": 20.0, "industry": 180.0, "services": 500.0}},
           "range_ratio": {"low": {"agriculture_forestry": 0.5, "fishing": 0.5, "industry": 0.9, "services": 0.9},
                           "high": {"agriculture_forestry": 1.5, "fishing": 1.5, "industry": 1.1, "services": 1.1}},
           "barangay_jobs": {"Alpha": {"agriculture_forestry": 200.0, "fishing": 0.0}, "Beta": {"agriculture_forestry": 100.0, "fishing": 20.0}}}
    cells = {"barangays": ["Alpha", "Beta"], "barangay_ha": {"Alpha": 80.0, "Beta": 40.0}, "fishing_cells": [[0, 0, 5, 1], [0, 0, 5, 1]]}
    demo = {"barangays": {"Alpha": {"population": 1000}, "Beta": {"population": 500}, "Gamma": {"population": 100}}}
    zones = [{"name": "Alpha", "jobs": 400.0, "jobs_fixed": 200.0}, {"name": "Beta", "jobs": 620.0, "jobs_fixed": 120.0},
             {"name": "Campus A", "kind": "campus", "parent": "Alpha", "jobs": 100.0}]
    return emp, cells, demo, zones


class BarangayEmploymentTests(unittest.TestCase):

    def test_non_barangay_zone_goes_to_nearest_barangay(self):
        sq = lambda x0: {"type": "Polygon", "coordinates": [[[x0, 0], [x0 + 1, 0], [x0 + 1, 1], [x0, 1], [x0, 0]]]}
        feats = [{"properties": {"name": "Alpha"}, "geometry": sq(0)}, {"properties": {"name": "Beta"}, "geometry": sq(3)}]
        # [lat, lon] ring centred at lon 2.4, between Alpha (ends at 1) and Beta (starts at 3): nearer Beta
        gap = {"name": "Unassigned 2", "jobs": 50.0, "polygon": [[0.2, 2.2], [0.2, 2.6], [0.8, 2.6], [0.8, 2.2]]}
        parents = bb.zone_parents(fixture()[3] + [gap], feats)
        self.assertEqual(parents, {"Unassigned 2": "Beta"})
        emp, cells, demo, zones = fixture()
        out = bb.build(emp, cells, demo, zones + [gap], parents)
        self.assertNotIn("Unassigned 2", out["barangays"])
        self.assertAlmostEqual(sum(b["jobs"]["total"] for b in out["barangays"].values()), 1000.0, delta=0.5)
    def test_totals_match_lgu_and_campus_counts_for_parent(self):
        out = bb.build(*fixture())
        tot = sum(b["jobs"]["total"] for b in out["barangays"].values())
        self.assertAlmostEqual(tot, 1000.0, delta=0.5)
        a, b = out["barangays"]["Alpha"], out["barangays"]["Beta"]
        # building jobs: Alpha 200 + campus 100 = 300, Beta 500 -> shares 3/8 and 5/8 of 680
        self.assertAlmostEqual(a["jobs"]["industry"] + a["jobs"]["services"], 680 * 300 / 800, delta=0.2)
        self.assertAlmostEqual(b["jobs"]["industry"] + b["jobs"]["services"], 680 * 500 / 800, delta=0.2)

    def test_split_ratio_and_density_fields(self):
        out = bb.build(*fixture())["barangays"]
        a = out["Alpha"]
        self.assertAlmostEqual(a["jobs"]["industry"] / (a["jobs"]["industry"] + a["jobs"]["services"]), 180 / 680, places=2)
        self.assertEqual(a["farm_jobs_per_ha"], 2.5)
        self.assertEqual(out["Beta"]["fishing_cells"], 2)
        self.assertAlmostEqual(a["jobs_per_resident"], a["jobs"]["total"] / 1000, places=3)

    def test_range_brackets_central(self):
        a = bb.build(*fixture())["barangays"]["Alpha"]
        self.assertLess(a["jobs_low"]["total"], a["jobs"]["total"])
        self.assertGreater(a["jobs_high"]["total"], a["jobs"]["total"])

    def test_barangay_without_cells_still_listed(self):
        g = bb.build(*fixture())["barangays"]["Gamma"]
        self.assertEqual((g["cropland_ha"], g["jobs"]["total"]), (0.0, 0.0))
        self.assertIsNone(g["farm_jobs_per_ha"])


if __name__ == "__main__":
    unittest.main()
