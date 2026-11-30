"""Barangay choropleth fields merged by estimate_building_socio / estimate_facility_capacity reproduce building sums."""
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

import estimate_building_socio as ebs
import estimate_facility_capacity as efc


def synthetic_place(rng):
    names = ["Alpha", "Beta", "Gamma"]
    n = 300
    seg_car = rng.uniform(0, 0.4, n)
    seg_moto = rng.uniform(0, 0.3, n)
    return {
        "names": names,
        "bidx": rng.integers(0, len(names), n),
        "hh": rng.uniform(0.2, 3.0, n),
        "cars": rng.uniform(0, 1.0, n),
        "motos": rng.uniform(0, 1.0, n),
        "seg_car": seg_car,
        "seg_moto": seg_moto,
        "seg_none": 1 - seg_car - seg_moto,
        "poverty": rng.uniform(0, 0.6, n),
        "water": rng.uniform(0, 1, n),
        "sanitation": rng.uniform(0.3, 1, n),
    }


class BarangayFieldTests(unittest.TestCase):
    def test_merged_fields_reproduce_building_sums(self):
        rng = np.random.default_rng(7)
        p = synthetic_place(rng)
        pops = {"Alpha": 1200, "Beta": 800, "Gamma": 0}
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            feats = [{"type": "Feature", "geometry": None, "properties": {"level": "city", "name": "Town"}}]
            feats += [{"type": "Feature", "geometry": None, "properties": {"level": "barangay", "name": nm, "population": pop}}
                      for nm, pop in pops.items()]
            (d / "boundaries.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
            (d / "barangay_analytics.json").write_text(json.dumps({"barangays": [{"name": nm} for nm in pops]}))

            per = ebs.per_barangay(p)
            n = ebs.merge_barangay_fields(d, lambda pp: ebs.barangay_fields(p["names"], per, pp))
            self.assertEqual(n, 3)
            fac = {"Alpha": {"students": 950, "beds": 25}}
            ebs.merge_barangay_fields(d, lambda pp: efc.facility_barangay_fields(fac, pp))

            fc = json.loads((d / "boundaries.geojson").read_text())
            an = {r["name"]: r for r in json.loads((d / "barangay_analytics.json").read_text())["barangays"]}
            props = {f["properties"]["name"]: f["properties"] for f in fc["features"] if f["properties"]["level"] == "barangay"}
            self.assertNotIn("households", fc["features"][0]["properties"])

            for i, nm in enumerate(p["names"]):
                m = p["bidx"] == i
                h = p["hh"][m]
                got = props[nm]
                self.assertEqual(got, {**got, **{k: an[nm][k] for k in got if k in an[nm]}})
                self.assertAlmostEqual(got["households"], h.sum(), delta=0.5)
                self.assertAlmostEqual(got["car_hh_pct"], 100 * (h * p["seg_car"][m]).sum() / h.sum(), delta=0.1)
                self.assertAlmostEqual(got["moto_hh_pct"], 100 * (h * p["seg_moto"][m]).sum() / h.sum(), delta=0.1)
                self.assertAlmostEqual(got["poverty_pct"], 100 * (h * p["poverty"][m]).sum() / h.sum(), delta=0.1)
                self.assertAlmostEqual(got["piped_water_pct"], 100 * (h * p["water"][m]).sum() / h.sum(), delta=0.1)
                self.assertAlmostEqual(got["sanitation_pct"], 100 * (h * p["sanitation"][m]).sum() / h.sum(), delta=0.1)
                if pops[nm]:
                    self.assertAlmostEqual(got["cars_per_1000"], 1000 * p["cars"][m].sum() / pops[nm], delta=1000 / pops[nm])
                else:
                    self.assertIsNone(got["cars_per_1000"])
            self.assertEqual((props["Alpha"]["pupils"], props["Alpha"]["hospital_beds"]), (950, 25))
            self.assertEqual((props["Beta"]["pupils"], props["Beta"]["hospital_beds"]), (0, 0))
            self.assertEqual(an["Alpha"]["pupils"], 950)


if __name__ == "__main__":
    unittest.main()
