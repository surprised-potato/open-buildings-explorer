import unittest

from extract_nosept import enrolment, hospitals, lgu_slug, split_row

ENROL = """Table 9.3A
Enrolment in Government and Private Elementary Schools by LGUs
                                         2017-2018                                                     2018-2019                                2019-2020                              2020-2021
             LGUs
                                     Gov't.      Private   Total                                 Gov't.        Private        Total         Gov't.      Private        Total       Gov't.      Private        Total
Bago City                                                                                  0                                            0      23,714        1,102       24,816       23,500         821        24,321
Silay City                                           15,323             1,119        16442           15,166          994        16,160         15,448        1,107       16,555       14,882         724        99,999
Table 9.3B
"""

HOSP = """Table 8.14
List of Government and Private Hospitals
Negros Occidental, As of 2021
 No.     Location                    Hospital                                                   Classf'n         Category
   1 Bacolod City            Corazon Locsin Montelibano Memorial Regional                     Government          Level 3
    2                        Bacolod Our Lady of Mercy Specialty Hospital                     Private             Level 2
                             South Bacolod General Hospital and Medical Center
    6                        Inc.                                                             Private             Level 2
  14 Himamaylan City Gov. Valeriano M. Gatuslao Memorial Hospital                             Government          Level 1
Source: Hospital Operations Department
"""


class NameTests(unittest.TestCase):
    def test_aliases(self):
        self.assertEqual(lgu_slug("E. B. Magalona"), "enrique-b-magalona")
        self.assertEqual(lgu_slug("ENRIQUE B. MAGALONA (SARAVIA)"), "enrique-b-magalona")
        self.assertEqual(lgu_slug("Hinoba-An (Asia)"), "hinoba-an")
        self.assertEqual(lgu_slug("Moises Padilla (Magallon)"), "moises-padilla")
        self.assertEqual(lgu_slug("D. S. Benedicto"), "salvador-benedicto")
        self.assertEqual(lgu_slug("S. Benedicto"), "salvador-benedicto")
        self.assertEqual(lgu_slug("La Carlota City"), "la-carlota")
        self.assertIsNone(lgu_slug("Negros Occidental"))

    def test_split_row_with_nda_and_dash(self):
        label, v = split_row("Bago City                         13.0         2.0        NDA        -   1,234")
        self.assertEqual(label, "Bago City")
        self.assertEqual(v, [13.0, 2.0, None, None, 1234.0])


class EnrolmentTests(unittest.TestCase):
    def test_keeps_latest_year_that_adds_up(self):
        out = enrolment(ENROL, "Table 9.3A", "elementary", [])
        self.assertEqual(out["bago"], {"elementary_enrolment": 24321, "elementary_school_year": "2020-2021"})
        # Silay's 2020-21 total does not add up, so 2019-20 is used.
        self.assertEqual(out["silay"]["elementary_enrolment"], 16555)
        self.assertEqual(out["silay"]["elementary_school_year"], "2019-2020")


class HospitalTests(unittest.TestCase):
    def test_wrapped_names_and_locations(self):
        hs = hospitals(HOSP)
        names = [(h["lgu"], h["name"], h["level"]) for h in hs]
        self.assertEqual(names[0], ("bacolod", "Corazon Locsin Montelibano Memorial Regional", "Level 3"))
        self.assertEqual(names[1][1], "Bacolod Our Lady of Mercy Specialty Hospital")
        self.assertEqual(names[2], ("bacolod", "South Bacolod General Hospital and Medical Center Inc.", "Level 2"))
        self.assertEqual(names[3][:2], ("himamaylan", "Gov. Valeriano M. Gatuslao Memorial Hospital"))


if __name__ == "__main__":
    unittest.main()
