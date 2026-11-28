import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_power_grid as pg  # noqa: E402


class PowerGridTests(unittest.TestCase):
    def test_parse_voltage_kv_and_tiers(self):
        self.assertEqual(pg.parse_voltage_kv("138000"), 138.0)
        self.assertEqual(pg.parse_voltage_kv("230000;138000"), 230.0)
        self.assertEqual(pg.parse_voltage_kv("69 kV"), 69.0)
        self.assertEqual(pg.parse_voltage_kv("13.8kV"), 13.8)
        self.assertIsNone(pg.parse_voltage_kv(None))

        self.assertEqual(pg.voltage_tier(350.0, "line"), "230+")
        self.assertEqual(pg.voltage_tier(230.0, "line"), "230+")
        self.assertEqual(pg.voltage_tier(138.0, "line"), "138")
        self.assertEqual(pg.voltage_tier(69.0, "line"), "69")
        self.assertEqual(pg.voltage_tier(13.8, "line"), "dist")
        self.assertEqual(pg.voltage_tier(None, "minor_line"), "dist")
        self.assertEqual(pg.voltage_tier(None, "line"), "unknown")

    def test_normalize_operator(self):
        self.assertEqual(
            pg.normalize_operator("National Grid Corporation of the Philippines"),
            "NGCP",
        )
        self.assertEqual(
            pg.normalize_operator("Central Negros Electric Cooperative"),
            "Negros Power / CENECO",
        )
        self.assertEqual(
            pg.normalize_operator("NGCP; Northern Negros Electric Cooperative"),
            "NGCP; NONECO",
        )

    def test_merge_precedence_replaces_suppress_ml_dedup_and_markers(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            osm_path = tmp / "power.json"
            sources_dir = tmp / "sources"
            sources_dir.mkdir()
            overrides_dir = tmp / "overrides"
            (overrides_dir / "_region").mkdir(parents=True)

            osm_path.write_text(
                json.dumps(
                    {
                        "nodes": [
                            {
                                "id": 10,
                                "lon": 122.95,
                                "lat": 10.67,
                                "tags": {"power": "tower", "operator": "NGCP"},
                            }
                        ],
                        "ways": [
                            {
                                "id": 20,
                                "geometry": [
                                    {"lon": 122.95, "lat": 10.67},
                                    {"lon": 122.96, "lat": 10.67},
                                ],
                                "tags": {
                                    "power": "line",
                                    "voltage": "138000",
                                    "name": "Old Line",
                                    "operator": "National Grid Corporation of the Philippines",
                                },
                            },
                            {
                                "id": 21,
                                "geometry": [
                                    {"lon": 122.98, "lat": 10.63},
                                    {"lon": 122.981, "lat": 10.63},
                                    {"lon": 122.981, "lat": 10.631},
                                    {"lon": 122.98, "lat": 10.63},
                                ],
                                "tags": {
                                    "power": "substation",
                                    "name": "Bacolod EHV Substation",
                                    "voltage": "230000;138000",
                                },
                            },
                        ],
                        "areas": [],
                    }
                ),
                encoding="utf-8",
            )

            # ML source: 1 duplicate tower ~11 m from osm/node/10 + 1 new tower + 1 inferred line
            (sources_dir / "ml_towers_v1.geojson").write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "geometry": {"type": "Point", "coordinates": [122.9501, 10.67]},
                                "properties": {"id": "ml/dup", "kind": "tower"},
                            },
                            {
                                "type": "Feature",
                                "geometry": {"type": "Point", "coordinates": [122.97, 10.67]},
                                "properties": {"id": "ml/new", "kind": "tower"},
                            },
                            {
                                "type": "Feature",
                                "geometry": {"type": "LineString", "coordinates": [[122.95, 10.67], [122.97, 10.67]]},
                                "properties": {"id": "ml/line1", "kind": "line", "voltage": "69 kV"},
                            },
                        ],
                    }
                ),
                encoding="utf-8",
            )

            # Manual override: replaces osm/way/20 and adds a verified 69 kV line
            (overrides_dir / "_region" / "power_manual.geojson").write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "geometry": {
                                    "type": "LineString",
                                    "coordinates": [[122.95, 10.67], [122.96, 10.68]],
                                },
                                "properties": {
                                    "id": "manual/corrected-line",
                                    "kind": "line",
                                    "name": "Corrected 138kV",
                                    "voltage": "138 kV",
                                    "operator": "NGCP",
                                    "replaces": ["osm/way/20"],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )

            out_geo = tmp / "power_grid.geojson"
            out_meta = tmp / "power_grid_meta.json"
            meta = pg.build_power_grid(
                osm_power_path=osm_path,
                sources_dir=sources_dir,
                overrides_dir=overrides_dir,
                out_path=out_geo,
                meta_out_path=out_meta,
            )

            fc = json.loads(out_geo.read_text(encoding="utf-8"))
            ids = {f["properties"]["id"] for f in fc["features"]}
            # osm/way/20 replaced, ml/dup deduped, companion #marker created for polygon substation
            self.assertEqual(
                ids,
                {
                    "osm/node/10",
                    "osm/way/21",
                    "osm/way/21#marker",
                    "ml/new",
                    "ml/line1",
                    "manual/corrected-line",
                },
            )
            ml_line = next(f for f in fc["features"] if f["properties"]["id"] == "ml/line1")
            self.assertEqual(ml_line["properties"]["confidence"], "inferred")
            self.assertEqual(ml_line["properties"]["voltage_tier"], "69")

            # Meta excludes companion marker_only feature from counts
            self.assertEqual(meta["features"], 5)
            self.assertEqual(meta["by_kind"], {"tower": 2, "substation": 1, "line": 2})
            self.assertEqual(meta["merge_stats"]["suppressed"], 1)
            self.assertEqual(meta["merge_stats"]["ml_towers_deduped"], 1)


if __name__ == "__main__":
    unittest.main()
