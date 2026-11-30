"""OSM tag -> POI category / building class rules, plus the Overture category groups and source trust ranks.

Pure tables and functions (no I/O); enrich_osm_buildings.py applies them. Split out of that script so the
rules can be read and tested on their own.
"""

from __future__ import annotations

from typing import Any

RETAIL_SHOP_VALUES = {
    "mall",
    "supermarket",
    "department_store",
    "convenience",
    "bakery",
    "clothes",
    "hardware",
    "electronics",
    "variety_store",
    "greengrocer",
    "butcher",
    "shoes",
    "furniture",
    "books",
    "gift",
    "jewelry",
    "mobile_phone",
    "optician",
    "pet",
    "sports",
    "toys",
    "doityourself",
    "general",
    "kiosk",
    "beauty",
    "cosmetics",
    "alcohol",
    "beverages",
    "pastry",
    "seafood",
    "tea",
    "coffee",
    "florist",
    "stationery",
    "bicycle",
    "motorcycle",
    "car_parts",
    "tyres",
    "computer",
    "appliance",
    "fabric",
    "tailor",
    "second_hand",
    "wholesale",
}

COMMERCIAL_AMENITY_FOOD = {
    "restaurant",
    "fast_food",
    "cafe",
    "bar",
    "pub",
    "food_court",
    "ice_cream",
    "biergarten",
    "nightclub",
}

COMMERCIAL_AMENITY_SERVICE = {
    "bank",
    "bureau_de_change",
    "money_transfer",
    "fuel",
    "marketplace",
    "car_wash",
    "car_rental",
    "cinema",
    "theatre",
    "casino",
    "gambling",
    "events_venue",
    "conference_centre",
    "internet_cafe",
    "studio",
    "veterinary",
    "driving_school",
    "language_school",
    "music_school",
    "prep_school",
    "vehicle_inspection",
    "coworking_space",
    "brothel",
    "payment_centre",
}

NON_BUILDING_AMENITIES = {
    "parking",
    "parking_space",
    "parking_entrance",
    "bicycle_parking",
    "motorcycle_parking",
    "bench",
    "fountain",
    "waste_basket",
    "waste_disposal",
    "recycling",
    "toilets",
    "drinking_water",
    "shelter",
    "atm",
    "vending_machine",
    "post_box",
    "telephone",
    "clock",
    "bbq",
    "taxi",
    "loading_dock",
    "security_booth",
    "grave_yard",
    "watering_place",
    "compressed_air",
}

UNNAMED_MICRO_AMENITIES = {
    "bench",
    "waste_basket",
    "waste_disposal",
    "recycling",
    "parking_space",
    "parking_entrance",
    "toilets",
    "shelter",
    "security_booth",
    "drinking_water",
    "post_box",
    "bicycle_parking",
    "motorcycle_parking",
    "vending_machine",
    "telephone",
    "clock",
    "bbq",
    "loading_dock",
    "watering_place",
    "compressed_air",
}

INDOOR_LEISURE = {
    "fitness_centre",
    "sports_centre",
    "bowling_alley",
    "amusement_arcade",
    "dance",
    "escape_game",
    "sauna",
    "stadium",
    "indoor_play",
    "adult_gaming_centre",
}

OUTDOOR_LEISURE = {
    "park",
    "pitch",
    "playground",
    "garden",
    "swimming_pool",
    "track",
    "golf_course",
    "marina",
    "nature_reserve",
    "recreation_ground",
    "dog_park",
    "bleachers",
    "resort",
    "water_park",
}

INDUSTRIAL_CRAFTS = {
    "metal_construction",
    "sawmill",
    "welder",
    "blacksmith",
    "carpenter",
    "builder",
}

HOTEL_TOURISM = {
    "hotel",
    "motel",
    "resort",
    "hostel",
    "guest_house",
    "apartment",
    "chalet",
}

CIVIC_TOURISM = {
    "museum",
    "gallery",
    "theme_park",
    "aquarium",
    "zoo",
}

OUTDOOR_TOURISM = {
    "attraction",
    "artwork",
    "viewpoint",
    "picnic_site",
    "camp_site",
    "information",
    "monument",
}

EXPLICIT_BUILDING_TAGS = {
    "commercial",
    "retail",
    "office",
    "hotel",
    "industrial",
    "warehouse",
    "school",
    "college",
    "university",
    "hospital",
    "church",
    "cathedral",
    "chapel",
    "civic",
    "public",
    "government",
    "apartments",
    "supermarket",
}

def _classify_single_tag(key: str, raw_val: str) -> dict[str, Any] | None:
    """Classify a single (key, value) OSM tag into POI category + building class."""
    val = raw_val.strip().lower()
    if not val or val in {"no", "none"}:
        return None

    if key == "shop":
        is_retail = val in RETAIL_SHOP_VALUES
        mapped = "retail" if is_retail else "commercial"
        cat = "retail" if is_retail else "commercial"
        priority = 100 if val in {"mall", "department_store", "supermarket"} else 90
        return {
            "poi_key": "shop",
            "poi_value": val,
            "category": cat,
            "mapped_bclass": mapped,
            "building_applicable": True,
            "priority": priority,
        }

    if key == "office":
        if val in {"government", "administrative", "diplomatic"}:
            return {
                "poi_key": "office",
                "poi_value": val,
                "category": "civic",
                "mapped_bclass": "government",
                "building_applicable": True,
                "priority": 95,
            }
        return {
            "poi_key": "office",
            "poi_value": val,
            "category": "office",
            "mapped_bclass": "office",
            "building_applicable": True,
            "priority": 85,
        }

    if key == "tourism":
        if val in HOTEL_TOURISM:
            return {
                "poi_key": "tourism",
                "poi_value": val,
                "category": "hotel",
                "mapped_bclass": "hotel",
                "building_applicable": True,
                "priority": 92,
            }
        if val in CIVIC_TOURISM:
            return {
                "poi_key": "tourism",
                "poi_value": val,
                "category": "civic",
                "mapped_bclass": "civic",
                "building_applicable": True,
                "priority": 80,
            }
        if val in OUTDOOR_TOURISM:
            return {
                "poi_key": "tourism",
                "poi_value": val,
                "category": "leisure",
                "mapped_bclass": None,
                "building_applicable": False,
                "priority": 30,
            }
        return {
            "poi_key": "tourism",
            "poi_value": val,
            "category": "leisure",
            "mapped_bclass": None,
            "building_applicable": False,
            "priority": 30,
        }

    if key == "healthcare":
        if val == "hospital":
            return {
                "poi_key": "healthcare",
                "poi_value": val,
                "category": "healthcare",
                "mapped_bclass": "hospital",
                "building_applicable": True,
                "priority": 100,
            }
        return {
            "poi_key": "healthcare",
            "poi_value": val,
            "category": "healthcare",
            "mapped_bclass": "healthcare",
            "building_applicable": True,
            "priority": 90,
        }

    if key == "amenity":
        if val in COMMERCIAL_AMENITY_FOOD:
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "food",
                "mapped_bclass": "commercial",
                "building_applicable": True,
                "priority": 85,
            }
        if val in COMMERCIAL_AMENITY_SERVICE:
            mapped = "retail" if val == "marketplace" else "commercial"
            priority = 95 if val in {"marketplace", "cinema", "bank", "fuel"} else 85
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "commercial",
                "mapped_bclass": mapped,
                "building_applicable": True,
                "priority": priority,
            }
        if val == "pharmacy":
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "healthcare",
                "mapped_bclass": "retail",
                "building_applicable": True,
                "priority": 88,
            }
        if val == "hospital":
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "healthcare",
                "mapped_bclass": "hospital",
                "building_applicable": True,
                "priority": 100,
            }
        if val in {"clinic", "doctors", "dentist", "health_post", "nursing_home", "social_facility"}:
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "healthcare",
                "mapped_bclass": "healthcare",
                "building_applicable": True,
                "priority": 90,
            }
        if val in {"school", "kindergarten"}:
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "education",
                "mapped_bclass": "school",
                "building_applicable": True,
                "priority": 95,
            }
        if val == "college":
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "education",
                "mapped_bclass": "college",
                "building_applicable": True,
                "priority": 95,
            }
        if val == "university":
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "education",
                "mapped_bclass": "university",
                "building_applicable": True,
                "priority": 98,
            }
        if val in {
            "townhall",
            "courthouse",
            "police",
            "fire_station",
            "post_office",
            "public_building",
            "embassy",
            "prison",
            "ranger_station",
            "customs",
        }:
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "civic",
                "mapped_bclass": "government",
                "building_applicable": True,
                "priority": 95,
            }
        if val in {
            "community_centre",
            "library",
            "arts_centre",
            "bus_station",
            "ferry_terminal",
            "terminal",
            "social_centre",
            "exhibition_centre",
        }:
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "civic",
                "mapped_bclass": "civic",
                "building_applicable": True,
                "priority": 90,
            }
        if val in {"place_of_worship", "monastery", "convent"}:
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "religious",
                "mapped_bclass": "religious",
                "building_applicable": True,
                "priority": 95,
            }
        if val in NON_BUILDING_AMENITIES:
            return {
                "poi_key": "amenity",
                "poi_value": val,
                "category": "other",
                "mapped_bclass": None,
                "building_applicable": False,
                "priority": 10,
            }
        return {
            "poi_key": "amenity",
            "poi_value": val,
            "category": "other",
            "mapped_bclass": None,
            "building_applicable": False,
            "priority": 15,
        }

    if key == "craft":
        is_ind = val in INDUSTRIAL_CRAFTS
        return {
            "poi_key": "craft",
            "poi_value": val,
            "category": "industrial" if is_ind else "commercial",
            "mapped_bclass": "industrial" if is_ind else "commercial",
            "building_applicable": True,
            "priority": 80,
        }

    if key == "industrial":
        return {
            "poi_key": "industrial",
            "poi_value": val,
            "category": "industrial",
            "mapped_bclass": "industrial",
            "building_applicable": True,
            "priority": 90,
        }

    if key == "leisure":
        if val in INDOOR_LEISURE:
            mapped = "civic" if val in {"stadium", "sports_centre"} else "commercial"
            return {
                "poi_key": "leisure",
                "poi_value": val,
                "category": "leisure",
                "mapped_bclass": mapped,
                "building_applicable": True,
                "priority": 80,
            }
        if val == "resort":
            return {
                "poi_key": "leisure",
                "poi_value": val,
                "category": "hotel",
                "mapped_bclass": "hotel",
                "building_applicable": True,
                "priority": 88,
            }
        if val in OUTDOOR_LEISURE:
            return {
                "poi_key": "leisure",
                "poi_value": val,
                "category": "leisure",
                "mapped_bclass": None,
                "building_applicable": False,
                "priority": 25,
            }
        return {
            "poi_key": "leisure",
            "poi_value": val,
            "category": "leisure",
            "mapped_bclass": None,
            "building_applicable": False,
            "priority": 25,
        }

    if key == "building" and val in EXPLICIT_BUILDING_TAGS:
        mapped = "retail" if val == "supermarket" else val
        cat = "commercial" if mapped in {"commercial", "retail", "office", "hotel"} else mapped
        return {
            "poi_key": "building",
            "poi_value": val,
            "category": cat,
            "mapped_bclass": mapped,
            "building_applicable": True,
            "priority": 60,
        }

    return None


def classify_osm_tags(tags: dict[str, Any]) -> dict[str, Any] | None:
    """Determine canonical POI classification and building target class from OSM tags."""
    candidates: list[dict[str, Any]] = []
    for key in (
        "healthcare",
        "tourism",
        "office",
        "shop",
        "amenity",
        "industrial",
        "craft",
        "leisure",
        "building",
    ):
        raw = tags.get(key)
        if isinstance(raw, str) and raw.strip():
            res = _classify_single_tag(key, raw)
            if res is not None:
                candidates.append(res)

    if not candidates:
        return None

    # Prefer building-applicable and highest priority
    candidates.sort(
        key=lambda c: (1 if c["building_applicable"] else 0, c["priority"]),
        reverse=True,
    )
    return candidates[0]


def normalize_osm_elements(elements: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate raw Overpass elements, extract coordinates, classify tags, and filter noise."""
    seen: set[tuple[str, int | str]] = set()
    pois: list[dict[str, Any]] = []

    for el in elements:
        el_type = str(el.get("type", ""))
        el_id = el.get("id")
        if not el_type or el_id is None:
            continue
        dedup_key = (el_type, el_id)
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        if el_type == "node":
            lon = el.get("lon")
            lat = el.get("lat")
        else:
            center = el.get("center") or {}
            lon = center.get("lon")
            lat = center.get("lat")

        if lon is None or lat is None:
            continue
        try:
            lon_f = float(lon)
            lat_f = float(lat)
        except (TypeError, ValueError):
            continue

        tags = el.get("tags") or {}
        if not isinstance(tags, dict):
            continue

        classified = classify_osm_tags(tags)
        if classified is None:
            continue

        name = str(tags.get("name") or "").strip() or None

        # Filter out unnamed micro street furniture / unnamed outdoor pitches
        if name is None and not classified["building_applicable"]:
            if classified["poi_key"] == "amenity" and classified["poi_value"] in UNNAMED_MICRO_AMENITIES:
                continue
            if classified["poi_key"] == "leisure":
                continue

        poi: dict[str, Any] = {
            "osm_id": f"{el_type}/{el_id}",
            "osm_type": el_type,
            "source": "osm",
            "confidence": 1.0,
            "name": name,
            "lon": round(lon_f, 7),
            "lat": round(lat_f, 7),
            "poi_key": classified["poi_key"],
            "poi_value": classified["poi_value"],
            "category": classified["category"],
            "mapped_bclass": classified["mapped_bclass"],
            "building_applicable": classified["building_applicable"],
            "priority": classified["priority"],
            "brand": str(tags.get("brand") or "").strip() or None,
            "cuisine": str(tags.get("cuisine") or "").strip() or None,
            "addr_street": str(tags.get("addr:street") or "").strip() or None,
            "website": str(tags.get("website") or "").strip() or None,
            "phone": str(tags.get("phone") or "").strip() or None,
        }
        pois.append(poi)

    return pois


OVERTURE_OFFICE_CATEGORIES = {
    "real_estate_service",
    "professional_service",
    "financial_service",
    "legal_service",
    "accounting",
    "insurance",
    "it_service",
    "marketing",
    "corporate_office",
    "consulting",
    "architecture",
    "engineering",
    "business_service",
}

OVERTURE_INDOOR_SPORTS = {
    "gym",
    "fitness_studio",
    "sport_or_fitness_facility",
    "sport_or_recreation_club",
    "bowling_alley",
    "recreational_equipment_rental",
}

OVERTURE_OUTDOOR_SPORTS = {
    "park",
    "sport_court",
    "sport_field",
    "swimming_pool",
    "golf_course",
    "playground",
    "dog_park",
    "national_park",
    "sport_league",
    "sport_team",
    "sports_and_recreation",
}

OVERTURE_CIVIC_ARTS = {
    "museum",
    "art_gallery",
    "stadium_arena",
}

OVERTURE_OUTDOOR_ARTS = {
    "amusement_park",
    "zoo",
    "aquarium",
    "animal_attraction",
}

SOURCE_TRUST_RANK: dict[str, int] = {
    "osm": 0,
    "overture": 1,
    "foursquare": 1,
}

TRUST_SORT_RANK: dict[str, int] = {
    "verified": 0,
    "unrated": 1,
    "unverified": 2,
}
