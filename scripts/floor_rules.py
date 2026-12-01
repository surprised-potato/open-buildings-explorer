"""Number of floors for a building, from common-sense rules (pure functions, no I/O).

Why: building heights are class defaults (a commercial building is 9.5-14 m, industrial 8.5 m), and floors used to be
round(height / 3.2), so 97-99% of commercial, retail, industrial, school and civic buildings came out at 3 floors. Floor
area (footprint x floors) drives the structure value, so that tripled it for markets, warehouses, churches and stalls.

Order of evidence, first match wins:
  1. measured: OSM / Overture floor count, or a measured height
  2. name or place-of-interest keywords for buildings that are one tall volume (market, gym, church, terminal, mill ...)
  3. class and footprint (tiny shops 1, shop-houses 2, small schools 1 ...)
  4. otherwise the old rule, round(height / 3.2)
Footprint bands come from the 680 Bacolod buildings with a mapped floor count (estimate_building_floors.py --report checks them);
those buildings skew larger and more urban than the rest, so the rules are priors, not surveys.
"""
from __future__ import annotations

import re
from typing import Any

STOREY_M = 3.2

# One tall volume: the height is real but there is one floor of usable area (at most a mezzanine).
SINGLE_NAME = re.compile(
    r"\b(market|palengke|talipapa|gym|gymnasium|covered court|multi-?purpose (hall|court|building)|sports (complex|hall|center|centre)|"
    r"arena|coliseum|stadium|grandstand|pavilion|church|chapel|cathedral|parish|mosque|temple|iglesia|basilica|shrine|"
    r"terminal|jeepney|garage|motorpool|workshop|vulcanizing|car ?wash|dealership|showroom|service cent(er|re)|"
    r"gas station|petron|shell select|caltex|phoenix|seaoil|unioil|cleanfuel|"
    r"warehouse|bodega|storage|cold storage|hangar|feed ?mill|ice plant|rice mill|sugar|milling|refinery|distillery|factory|"
    r"slaughter|cockpit|hardware|lumber|funeral)\b",
    re.I,
)
# Words that say the building is tall or mixed, so the single-volume keywords above must not apply.
TALL_NAME = re.compile(r"\b(tower|towers|residence|residences|condominium|condo|suites|apartelle|hotel|inn|hospital|medical cent(er|re)|plaza|mall|office)\b", re.I)
MALL_NAME = re.compile(r"\b(mall|sm city|sm supermall|robinsons?|ayala|gaisano|citymall|city mall|plaza)\b", re.I)
FASTFOOD_NAME = re.compile(r"\b(jollibee|mcdonald'?s|mang inasal|chowking|kfc|greenwich|pizza hut|burger king|starbucks)\b", re.I)

SINGLE_POI = {"marketplace", "fuel", "place_of_worship", "bus_station", "ferry_terminal", "sports_centre", "stadium", "pitch",
              "car_wash", "car_repair", "warehouse", "wholesale", "hardware", "doityourself", "farm", "slaughterhouse", "marketplace"}

ONE_FLOOR_CLASSES = {
    "industrial", "warehouse", "factory", "manufacture", "storage_tank", "roof", "terrace", "garage", "hangar", "shed", "barn",
    "greenhouse", "ancillary", "guardhouse", "kiosk", "booth", "grandstand", "stadium", "transportation", "service", "silo",
    "religious", "church", "chapel", "cathedral", "mosque", "temple", "pagoda", "synagogue", "marketplace", "supermarket",
}

# Rule ids are stored per building (u8) so the app and reports can say why a number was chosen.
RULES = [
    "measured_floors",   # 0  OSM / Overture floor count
    "measured_height",   # 1  measured height / 3.2
    "name_single",       # 2  name says market, gym, church, terminal, warehouse, mill ...
    "poi_single",        # 3  a place of interest on the building says the same
    "class_single",      # 4  industrial, religious, shed ... classes
    "tiny_shop",         # 5  commercial / retail under 40 m2
    "shophouse",         # 6  commercial / retail / mixed use that is small: shop below, home above
    "big_box",           # 7  commercial / retail of 1,500 m2 or more without a mall or hotel name
    "school",            # 8  small schools 1, others 2
    "civic",             # 9  government and civic halls
    "health",            # 10 clinics 1, hospitals by footprint
    "higher_ed",         # 11 colleges and universities
    "fast_food",         # 12 drive-through and fast-food outlets
    "legacy",            # 13 round(height / 3.2), the old rule
    "mall_keep",         # 14 malls and plazas keep the height-based figure
    "commercial",        # 15 other commercial and retail
]
R = {name: i for i, name in enumerate(RULES)}


def _legacy(height: float | None) -> int:
    return max(1, round(float(height) / STOREY_M)) if height and height > 0 else 1


def estimate_floors(
    bclass: str | None,
    area_m2: float | None,
    height_m: float | None = None,
    height_source: str | None = None,
    num_floors: float | None = None,
    name: str = "",
    poi_values: set[str] | frozenset[str] = frozenset(),
) -> tuple[int, int]:
    """(floors, rule id) for one building."""
    cls = (bclass or "unknown").lower().strip()
    area = float(area_m2) if area_m2 and area_m2 > 0 else 0.0
    text = name or ""

    if num_floors and num_floors > 0:
        return max(1, round(float(num_floors))), R["measured_floors"]
    if height_source == "measured" and height_m and height_m > 0:
        return _legacy(height_m), R["measured_height"]
    if cls in ("residential", "house", "apartments", "dormitory", "unknown", "public"):
        return _legacy(height_m), R["legacy"]

    tall = bool(TALL_NAME.search(text))
    if MALL_NAME.search(text) and cls in ("commercial", "retail", "mixed_use", "office", "hotel", "unknown"):
        return _legacy(height_m), R["mall_keep"]
    if not tall and SINGLE_NAME.search(text):
        return 1, R["name_single"]
    if not tall and poi_values & SINGLE_POI and cls not in ("school", "college", "university", "hospital", "healthcare"):
        return 1, R["poi_single"]
    if cls in ONE_FLOOR_CLASSES:
        return 1, R["class_single"]
    if FASTFOOD_NAME.search(text) and cls in ("commercial", "retail", "mixed_use"):
        return (1 if area < 250 else 2), R["fast_food"]

    if cls in ("commercial", "retail"):
        if area and area < 40:
            return 1, R["tiny_shop"]
        if area >= 1500 and not tall:
            return 2, R["big_box"]
        if area < 400:
            return 2, R["shophouse"]
        return 3, R["commercial"]
    if cls == "mixed_use":
        return (2 if area < 200 else 3), R["shophouse"]
    if cls == "school":
        return (1 if area < 200 else 2 if area < 500 else 3), R["school"]
    if cls in ("college", "university"):
        return (2 if area < 500 else 3), R["higher_ed"]
    if cls in ("civic", "government"):
        return (1 if area < 100 else 2 if area < 600 else 3), R["civic"]
    if cls in ("hospital", "healthcare"):
        return (1 if area < 150 else 2 if area < 600 else 3), R["health"]
    if cls == "hotel":
        return (2 if area < 400 else 3 if area < 1000 else max(3, _legacy(height_m))), R["legacy"]
    if cls == "office":
        return (2 if area < 300 else 3), R["commercial"]
    return _legacy(height_m), R["legacy"]
