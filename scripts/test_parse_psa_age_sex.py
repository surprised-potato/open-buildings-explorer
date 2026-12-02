import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import parse_psa_age_sex as p  # noqa: E402

HEADER = ["Region", "Province", "Mun", "Bgy", "c", "o", "Total_MF", "Under 1_MF", "4_MF", "5_MF", "14_MF", "15_MF", "59_MF", "60_MF", "80 and Over_MF", "5_M"]


class ParsePsa(unittest.TestCase):
    def test_columns_only_both_sexes(self) -> None:
        cols = p.single_age_columns(HEADER)
        self.assertEqual([a for _, a in cols], [0, 4, 5, 14, 15, 59, 60, 80])

    def test_bands_and_filtering(self) -> None:
        rows = [
            HEADER,
            ["R6", "NEGROS OCCIDENTAL", "CITY OF BACOLOD (Capital)", "Barangay 1", "x", "y", 80, 1, 2, 3, 4, 5, 6, 7, 8, 99],
            ["R6", "NEGROS OCCIDENTAL", "SILAY CITY", "Other", "x", "y", 5, 1, 1, 1, 1, 1, 1, 1, 1, 1],
            ["R10", "LANAO DEL NORTE", "BACOLOD", "Elsewhere", "x", "y", 5, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        ]
        out = p.parse_rows(rows)
        self.assertEqual(list(out), ["barangay 1"])
        r = out["barangay 1"]
        self.assertEqual((r["age_0_4"], r["age_5_14"], r["age_15_24"], r["age_25_59"], r["age_60_plus"]), (3, 7, 5, 6, 15))

    def test_payload_flags_missing_and_unmatched(self) -> None:
        parsed = {"barangay 1": {"psa_name": "Barangay 1", "total": 10, "age_0_4": 1, "age_5_14": 2, "age_15_24": 3, "age_25_59": 3, "age_60_plus": 1},
                  "ghost": {"psa_name": "Ghost", "total": 1, "age_0_4": 1, "age_5_14": 0, "age_15_24": 0, "age_25_59": 0, "age_60_plus": 0}}
        out = p.build_payload(parsed, ["Barangay 1", "Taculing"])
        self.assertEqual(out["missing"], ["Taculing"])
        self.assertEqual(out["unmatched_psa"], ["Ghost"])
        self.assertEqual(out["barangays"]["Barangay 1"]["banded_total"], 10)

    def test_popcen_2024_parse_and_scale(self) -> None:
        rows = [(None, "NEGROS OCCIDENTAL 1*", None, 100, None), (None, "CITY OF BAGO", None, 30, None),
                (None, "Abuanan", None, 10, None), (None, "Poblacion", None, 20, None)]
        got = p.parse_popcen_2024([rows])
        self.assertEqual(got, {"bago": {"abuanan": 10, "poblacion": 20}})
        rec = {"age_0_4": 1, "age_5_14": 2, "age_15_24": 3, "age_25_59": 3, "age_60_plus": 1}
        self.assertEqual(sum(p.scale_bands(rec, 17).values()), 17)
        parsed = {"barangay 1": {"psa_name": "Barangay 1", "total": 10, **rec}}
        out = p.build_payload(parsed, ["Barangay 1"], None, {"barangay 1": 17})
        b = out["barangays"]["Barangay 1"]
        self.assertEqual((b["population"], b["population_2020"], b["banded_total"]), (17, 10, 17))

    def test_age_shift_moves_shares_and_keeps_total(self) -> None:
        old = {"age_0_4": 10, "age_5_14": 20, "age_15_24": 20, "age_25_59": 40, "age_60_plus": 10}
        new = {"age_0_4": 5, "age_5_14": 20, "age_15_24": 20, "age_25_59": 40, "age_60_plus": 15}
        sh = p.age_shift(old, new)
        out = p.scale_bands(old, 200, sh)
        self.assertEqual(sum(out.values()), 200)
        self.assertEqual((out["age_0_4"], out["age_60_plus"]), (10, 30))


if __name__ == "__main__":
    unittest.main()
