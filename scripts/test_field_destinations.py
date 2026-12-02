"""Fields and fishing as work destinations: role weights, per-zone scaling, jobs_fixed in allocation and network."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "vendor" / "trafficsim"))
import export_trafficsim_network as ex  # noqa: E402
from server import economy  # noqa: E402


def bld(lon, lat, bclass="commercial", weight=10.0):
    return {"id": "", "lon": lon, "lat": lat, "bclass": bclass, "weight": weight, "area_m2": 100.0, "name": "",
            "poi_cats": set(), "non_residential_poi": False}


def field(lon, lat, jobs, bclass="cropland"):
    return {"id": "", "lon": lon, "lat": lat, "bclass": bclass, "weight": jobs, "jobs": jobs, "area_m2": 0.0,
            "name": "", "poi_cats": set(), "non_residential_poi": False, "field": True}


SQUARE = [[10.0, 123.0], [10.0, 123.1], [10.1, 123.1], [10.1, 123.0]]  # [lat, lon]


class FieldTests(unittest.TestCase):
    def test_field_rows_are_work_only(self):
        self.assertEqual(ex.building_role_weights(field(123.05, 10.05, 12.5)), (0.0, 12.5, 0.0, 0.0))

    def test_zone_work_split_follows_jobs(self):
        b = [bld(123.01, 10.01), bld(123.02, 10.02, weight=30.0), field(123.05, 10.05, 60.0), field(123.06, 10.06, 40.0)]
        zones = [{"polygon": SQUARE, "jobs": 400.0}]  # 100 field jobs, 300 building jobs
        stats = ex.scale_zone_work(b, zones)
        self.assertEqual(stats["zones_scaled"], 1)
        work = [ex.building_role_weights(r)[1] for r in b]
        self.assertAlmostEqual(sum(work[2:]) / sum(work), 100.0 / 400.0, places=9)
        self.assertAlmostEqual(work[1] / work[0], 3.0, places=9)  # buildings keep their relative weights

    def test_weights_capped_for_u16(self):
        b = [bld(123.01, 10.01), field(123.05, 10.05, 5000.0)]
        ex.scale_zone_work(b, [{"polygon": SQUARE, "jobs": 10000.0}])
        self.assertLessEqual(max(ex.building_role_weights(r)[1] for r in b), ex.MAX_FIELD_ZONE_WEIGHT + 1e-9)

    def test_zone_without_fields_untouched(self):
        b = [bld(123.01, 10.01)]
        ex.scale_zone_work(b, [{"polygon": SQUARE, "jobs": 50.0}])
        self.assertNotIn("work_mult", b[0])

    def test_allocate_keeps_jobs_fixed(self):
        zones = [{"id": "a", "jobs_fixed": 500.0}, {"id": "b"}]
        economy.allocate(zones, {"a": 100.0, "b": 100.0}, {"jobs_total": 1000.0, "students_total": 0.0})
        self.assertAlmostEqual(zones[0]["jobs"] + zones[1]["jobs"], 1500.0)
        self.assertGreaterEqual(zones[0]["jobs"], 500.0)

    def test_network_puts_fixed_jobs_on_named_zones(self):
        import build_road_network as brn
        zones = [{"name": "Barangay I"}, {"name": "Ara-al"}]
        out = brn.apply_fixed_jobs(zones, {"Barangay I": {"agriculture_forestry": 10.0, "fishing": 2.0},
                                           "Nowhere": {"agriculture_forestry": 5.0, "fishing": 0.0}})
        self.assertEqual(zones[0]["jobs_fixed"], 12.0)
        self.assertNotIn("jobs_fixed", zones[1])
        self.assertEqual((out["placed"], out["unplaced"]), (12.0, 5.0))


if __name__ == "__main__":
    unittest.main()
