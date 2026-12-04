"""Tests for the electricity-use weights and calibration (power_use.py, calibrate_power_use.py)."""
import unittest

import calibrate_power_use as cal
import power_use as pu

INTENSITY = {"commercial": (pu.COM, 1.0), "mall": (pu.COM, 2.0), "warehouse": (pu.IND, 0.3), "school": (pu.PUB, 0.5)}


class WeightTests(unittest.TestCase):
    def test_unlisted_class_is_a_home(self):
        self.assertEqual(pu.classify("house", INTENSITY)[0], pu.RES)
        self.assertEqual(pu.classify(None, INTENSITY)[0], pu.RES)
        self.assertEqual(pu.classify("Mall", INTENSITY), (pu.COM, 2.0))

    def test_homes_weigh_people_others_area_times_ratio(self):
        self.assertEqual(pu.weight_of(pu.RES, 1.0, 200.0, 4.0, 2, False)[0], 4.0)
        self.assertEqual(pu.weight_of(pu.COM, 2.0, 100.0, None, 2, False)[0], 200.0)

    def test_night_light_gate(self):
        self.assertEqual(pu.weight_of(pu.COM, 1.0, 100.0, None, 4, False), (0.0, pu.FLAG_DARK))
        self.assertEqual(pu.weight_of(pu.COM, 1.0, 100.0, None, 5, False)[0], 0.0)
        w, f = pu.weight_of(pu.COM, 1.0, 100.0, None, 3, False)
        self.assertEqual((w, f), (50.0, pu.FLAG_UNCERTAIN))
        self.assertEqual(pu.weight_of(pu.COM, 1.0, 100.0, None, 1, False)[0], 100.0)  # built after 2020: HREA cannot know

    def test_mill_flag_and_missing_people(self):
        _, f = pu.weight_of(pu.IND, 1.0, 100.0, None, 2, True)
        self.assertTrue(f & pu.FLAG_MILL)
        w, f = pu.weight_of(pu.RES, 1.0, 100.0, None, 2, False)
        self.assertEqual(w, 100.0 / pu.M2_PER_PERSON)
        self.assertTrue(f & pu.FLAG_NO_PEOPLE)


class CalibrationTests(unittest.TestCase):
    sales = {
        "A": {"year": 2021, "mwh": [100.0, 50.0, 30.0, 0.0], "unallocated": 5.0, "hasPublic": False, "customers": [1, 1, 1], "assumedShares": False},
        "B": {"year": 2021, "mwh": [10.0, 5.0, 3.0, 2.0], "unallocated": 0.0, "hasPublic": True, "customers": [1, 1, 1], "assumedShares": True},
    }

    def test_sums_match_control_totals(self):
        sums = {"x": [60.0, 10.0, 5.0, 10.0], "y": [40.0, 10.0, 5.0, 0.0], "z": [5.0, 5.0, 5.0, 5.0]}
        out = pu.calibrate(sums, {"x": "A", "y": "A", "z": "B"}, self.sales)
        f = out["A"]["factors"]
        # public buildings of A ride on the commercial factor; commercial weight is 10 + 10 + 10 + 0
        self.assertAlmostEqual((10 + 10 + 10) * f[pu.COM] / 1000, 50.0)
        self.assertAlmostEqual((60 + 40) * f[pu.RES] / 1000, 100.0)
        self.assertEqual(f[pu.PUB], f[pu.COM])
        fb = out["B"]["factors"]
        self.assertAlmostEqual(5 * fb[pu.PUB] / 1000, 2.0)

    def test_class_without_buildings_is_reported(self):
        out = pu.calibrate({"x": [60.0, 0.0, 5.0, 0.0]}, {"x": "A"}, self.sales)
        self.assertEqual(out["A"]["empty"], ["commercial"])
        self.assertEqual(out["A"]["factors"][pu.COM], 0.0)

    def test_lgu_report_adds_up_to_the_utility(self):
        places = {"x": {"weightSum": [60.0, 10.0, 5.0, 10.0], "buildings": [6, 1, 1, 1], "perBarangay": {"b1": [60.0, 10.0, 5.0, 10.0]}},
                  "y": {"weightSum": [40.0, 10.0, 5.0, 0.0], "buildings": [4, 1, 1, 0], "perBarangay": {"b2": [40.0, 10.0, 5.0, 0.0]}}}
        out = cal.build(places, {"x": "A", "y": "A"}, {"A": self.sales["A"]}, [])
        total = out["lgus"]["x"]["totalMwh"] + out["lgus"]["y"]["totalMwh"]
        self.assertAlmostEqual(total, 100 + 50 + 30, delta=0.2)
        self.assertEqual(out["utilities"]["A"]["unallocatedMwh"], 5.0)

    def test_source_tables_cover_all_lgus_and_totals(self):
        lgus = pu.read_csv("utility_lgus.csv")
        self.assertEqual(len(lgus), 32)
        self.assertEqual({r["utility"] for r in lgus}, {"CENECO", "NOCECO", "NONECO"})
        s = pu.utility_sales()
        self.assertAlmostEqual(sum(s["CENECO"]["mwh"]) + s["CENECO"]["unallocated"], 1062040.2, places=1)  # NEPC 2024: 1,061,934 MWh output x shares that sum to 100.01%
        self.assertTrue(s["NONECO"]["assumedShares"])
        self.assertFalse(s["CENECO"]["assumedShares"])


if __name__ == "__main__":
    unittest.main()
