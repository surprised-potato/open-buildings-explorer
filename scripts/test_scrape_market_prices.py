"""Tests for scrape_market_prices parsing (no network)."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import scrape_market_prices as smp  # noqa: E402

CARD = """
<article
    class="listing-snippet font-sans min-h-[312px] drop-shadow-sm bg-white mb-7 rounded-3xl last:mb-0 sm:grid grid-cols-9"
    data-uuid="{uuid}"
>
    <div class="col-span-3 relative">
        <a href="https://www.dotproperty.com.ph/ads/gallery-link_abc" class="block h-full"><img src="x.jpg"/></a>
        {featured}
    </div>
    <div class="col-span-6 p-7 block flex flex-col gap-3">
        <a href="https://www.dotproperty.com.ph/ads/{slug}" target="_blank">
            <div class="sm:flex gap-4 justify-between">
    <div class="overflow-hidden">
        <div class="text-2xl font-semibold sm:truncate" title="{title}">
            {title}
        </div>
        <div class="text-neutral-2 my-[5px]">
            <span class="inline-block w-[15px] mr-1">
                 <img src="//build.dotproperty.com.ph/assets/location-565b8ac3.svg" class="w-full h-auto" />
            </span>
            {location}
        </div>
    </div>
    <div>
        <div class="inline-block text-secondary-base whitespace-nowrap font-bold text-3xl">
                            {price}
                    </div>
        {psqm}
    </div>
</div>            <ul class="list-none p-0 flex gap-x-5 font-semibold items-center">
            <li>
            <span class="inline-block w-[18px] mr-1">
                 <img src="//build.dotproperty.com.ph/assets/bed-f218f335.svg" class="w-full h-auto" />
            </span>
            3
        </li>
                <li>
            <span class="inline-block w-[16px] mr-1">
                 <img src="//build.dotproperty.com.ph/assets/bathtub-3411ca68.svg" class="w-full h-auto" />
            </span>
            2
        </li>
                <li>
            <span class="inline-block w-[16px] mr-1">
                <img src="//build.dotproperty.com.ph/assets/resize-695d0a43.svg" class="w-full h-auto" />
            </span>
            107 m<sup>2</sup>
        </li>
                <li>
        <span class="inline-block w-[16px] mr-1">
            <img src="//build.dotproperty.com.ph/assets/home-14376d6d.svg" class="w-full h-auto" />
        </span>
            House
        </li>
    </ul>
        </a>
    </div>
</article>
"""

PSQM = '<div class="inline-block text-neutral-2 whitespace-nowrap font-bold text-xl text-right sm:block">(₱ 54,019 / m<sup>2</sup>)</div>'
FEATURED = '<div class="bg-secondary-base text-white" title="Featured">Featured</div>'


def card(**kw) -> str:
    d = dict(uuid="u1", slug="3-bedroom-house_x1", title="3 Bedroom House for sale in Zone 16, Negros Occidental",
             location="Talisay, Negros Occidental", price="₱ 5,780,000", psqm=PSQM, featured=FEATURED)
    d.update(kw)
    return CARD.format(**d)


INDEX = smp.build_lgu_index()



class ScrapeMarketPricesTests(unittest.TestCase):
    def test_parses_sale_card(self):
        page = '<script>var last_search = {"totalProperty":670,"x":1}</script>' + card()
        assert smp.parse_total(page) == 670
        [l] = smp.parse_list_page(page, "sale", INDEX)
        assert l.uuid == "u1"
        assert l.url == "https://www.dotproperty.com.ph/ads/3-bedroom-house_x1"
        assert l.title.startswith("3 Bedroom House")
        assert l.location == "Talisay, Negros Occidental"
        assert l.lgu_slug == "talisay"
        assert l.price_php == 5_780_000
        assert l.price_per_sqm_shown == 54_019
        assert (l.beds, l.baths, l.area_sqm, l.property_type) == (3, 2, 107, "House")
        assert l.featured and not l.price_is_from and l.price_period == ""


    def test_from_price_rent_and_missing_psqm(self):
        page = card(uuid="a", price="From ₱ 7,464,680", psqm="", featured="") + card(uuid="b", price="₱ 22,999", psqm="")
        a, b = smp.parse_list_page(page, "sale", INDEX)
        assert a.price_is_from and a.price_php == 7_464_680 and a.price_per_sqm_shown is None and not a.featured
        [r] = smp.parse_list_page(card(uuid="b", price="₱ 22,999", psqm=""), "rent", INDEX)
        assert r.price_php == 22_999 and r.price_period == "month"


    def test_lgu_matching_variants(self):
        assert smp.match_lgu("Bacolod, Negros Occidental", INDEX) == "bacolod"
        assert smp.match_lgu("City of San Carlos, Negros Occidental", INDEX) == "san-carlos"
        assert smp.match_lgu("E.B. Magalona, Negros Occidental", INDEX) == "enrique-b-magalona"
        assert smp.match_lgu("Hinobaan, Negros Occidental", INDEX) == "hinoba-an"
        assert smp.match_lgu("Negros Occidental", INDEX) == ""


    def test_detail_page(self):
        page = """<div itemprop="geo"><meta itemprop="latitude" content="10.7465944" />
          <meta itemprop="longitude" content="122.96776368" /></div>
          <span> Usable area: 107 m<sup>2</sup> </span><span> Land area: 1,200 m<sup>2</sup> </span>"""
        d = smp.parse_detail_page(page)
        assert d == {"lat": 10.7465944, "lon": 122.96776368, "land_area_sqm": 1200, "usable_area_sqm": 107}


    def test_summary_medians(self):
        rows = smp.parse_list_page(card(uuid="a") + card(uuid="b", price="₱ 2,000,000"), "sale", INDEX)
        rows[1].land_area_sqm = 100
        [s] = smp.summarize(rows)
        assert s["lgu_slug"] == "talisay" and s["n"] == 2
        assert s["median_price_php"] == 3_890_000
        assert s["median_price_per_land_sqm"] == 20_000

    def test_land_card_type_and_area_from_title(self):
        page = card(title="Land for sale in Villamonte, Negros Occidental").replace("House\n", "\n")
        page = page.replace('assets/home-14376d6d.svg', 'assets/none.svg')
        [l] = smp.parse_list_page(page, "sale", INDEX)
        self.assertEqual(l.property_type, "Land")
        self.assertEqual(l.land_area_sqm, 107)
        self.assertEqual(smp.type_from_title("Studio Condo for rent in Bacolod"), "Condo")
        self.assertEqual(smp.type_from_title("2 Bedrooms Townhouse for sale in X"), "Townhouse")


if __name__ == "__main__":
    unittest.main()
