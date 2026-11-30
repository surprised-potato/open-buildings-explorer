"""Third-party place sources for POI enrichment: Overture Places and Foursquare OS Places.

Fetching, category mapping, and filters that drop places geocoded into the wrong town or barangay.
Used by enrich_osm_buildings.py.
"""

from __future__ import annotations

import collections
import re
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_bacolod import EAST, NORTH, PLACE, SOUTH, WEST  # noqa: E402
from poi_tag_rules import (  # noqa: E402
    OVERTURE_CIVIC_ARTS,
    OVERTURE_INDOOR_SPORTS,
    OVERTURE_OFFICE_CATEGORIES,
    OVERTURE_OUTDOOR_ARTS,
    OVERTURE_OUTDOOR_SPORTS,
)

# Overture places last updated before this year are treated as stale.
OVERTURE_MIN_UPDATE_YEAR = 2024

_STOPWORDS_RE = re.compile(
    r"\b(?:" + re.escape(PLACE.name.lower()) + r"|city|branch|ph|philippines|inc|corp|corporation|co|ltd)\b"
)


def normalize_place_name(name: str | None) -> str:
    """Normalize a POI name for cross-source duplicate matching."""
    if not name:
        return ""
    cleaned = name.lower().strip()
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned)
    cleaned = _STOPWORDS_RE.sub(" ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _names_match(norm_a: str, norm_b: str) -> bool:
    """Return True if two normalized place names refer to the same business."""
    if not norm_a or not norm_b:
        return False
    if norm_a == norm_b:
        return True
    shorter, longer = (norm_a, norm_b) if len(norm_a) <= len(norm_b) else (norm_b, norm_a)
    if len(shorter) >= 5 and shorter in longer:
        return True
    tokens_a = set(norm_a.split())
    tokens_b = set(norm_b.split())
    if not tokens_a or not tokens_b:
        return False
    jaccard = len(tokens_a & tokens_b) / len(tokens_a | tokens_b)
    return jaccard >= 0.70


def classify_overture_place(
    basic_category: str | None,
    tax_primary: str | None,
    root_cat: str | None,
) -> dict[str, Any] | None:
    """Map an Overture Places taxonomy record into canonical POI category + building class."""
    basic = (basic_category or "").strip().lower()
    primary = (tax_primary or "").strip().lower()
    root = (root_cat or "").strip().lower()
    cat = basic or primary or root
    if not root or root == "geographic_entities":
        return None

    def _make(
        category: str,
        mapped_bclass: str | None,
        building_applicable: bool,
        priority: int,
    ) -> dict[str, Any]:
        return {
            "poi_key": "overture",
            "poi_value": cat,
            "category": category,
            "mapped_bclass": mapped_bclass,
            "building_applicable": building_applicable,
            "priority": priority,
        }

    if root == "food_and_drink":
        return _make("food", "commercial", True, 75)

    if root == "shopping":
        if cat == "pharmacy_and_drug_store" or "pharmacy" in cat:
            return _make("healthcare", "retail", True, 80)
        if any(k in cat for k in ("mall", "shopping_center", "department_store", "supermarket", "grocery_store")):
            return _make("retail", "retail", True, 90)
        if "auto_dealer" in cat or "automotive" in cat:
            return _make("commercial", "commercial", True, 75)
        return _make("retail", "retail", True, 78)

    if root == "services_and_business":
        if cat == "bank_or_credit_union" or "bank" in cat:
            return _make("commercial", "commercial", True, 82)
        if any(k in cat for k in ("industrial", "manufactur", "warehouse", "factory")):
            return _make("industrial", "industrial", True, 78)
        if cat in OVERTURE_OFFICE_CATEGORIES or any(
            k in cat
            for k in (
                "real_estate",
                "professional",
                "financial",
                "legal",
                "accounting",
                "insurance",
                "consulting",
                "architect",
                "engineer",
                "corporate",
                "office",
            )
        ):
            return _make("office", "office", True, 75)
        return _make("commercial", "commercial", True, 72)

    if root == "lifestyle_services":
        return _make("commercial", "commercial", True, 72)

    if root == "lodging":
        return _make("hotel", "hotel", True, 84)

    if root == "health_care":
        if "hospital" in cat:
            return _make("healthcare", "hospital", True, 90)
        return _make("healthcare", "healthcare", True, 80)

    if root == "education":
        if "university" in cat:
            return _make("education", "university", True, 88)
        if "college" in cat:
            return _make("education", "college", True, 85)
        return _make("education", "school", True, 85)

    if root == "community_and_government":
        if any(
            k in cat
            for k in ("government", "city_hall", "police", "fire_station", "courthouse", "post_office", "embassy")
        ):
            return _make("civic", "government", True, 85)
        return _make("civic", "civic", True, 80)

    if root == "cultural_and_historic":
        if any(
            k in cat
            for k in ("worship", "church", "chapel", "cathedral", "mosque", "temple", "religious")
        ):
            return _make("religious", "religious", True, 85)
        if any(k in cat for k in ("cultural_center", "museum")):
            return _make("civic", "civic", True, 75)
        return _make("leisure", None, False, 25)

    if root == "travel_and_transportation":
        if "parking" in cat:
            return _make("other", None, False, 10)
        if any(k in cat for k in ("airport", "train_station", "bus_station", "transit", "air_transport")):
            return _make("civic", "civic", True, 80)
        return _make("commercial", "commercial", True, 76)

    if root == "sports_and_recreation":
        if cat in OVERTURE_INDOOR_SPORTS:
            return _make("leisure", "commercial", True, 74)
        if cat in OVERTURE_OUTDOOR_SPORTS:
            return _make("leisure", None, False, 25)
        return _make("leisure", None, False, 25)

    if root == "arts_and_entertainment":
        if cat in OVERTURE_CIVIC_ARTS:
            return _make("civic", "civic", True, 78)
        if cat in OVERTURE_OUTDOOR_ARTS:
            return _make("leisure", None, False, 25)
        return _make("commercial", "commercial", True, 76)

    return None


def fetch_overture_places(
    min_confidence: float = 0.65,
    min_update_year: int = OVERTURE_MIN_UPDATE_YEAR,
) -> list[dict[str, Any]]:
    """Fetch Overture Maps Places (Meta, Foursquare, Microsoft, AllThePlaces, Uberall) in Bacolod."""
    try:
        from scripts.fetch_bacolod import (
            OVERTURE_RELEASE,
            S3_BASE,
            overture_path,
            bbox_where,
            create_duckdb_connection,
        )
    except ImportError:
        from fetch_bacolod import (  # type: ignore[no-redef]
            OVERTURE_RELEASE,
            S3_BASE,
            overture_path,
            bbox_where,
            create_duckdb_connection,
        )

    print(
        f"Fetching Overture Places ({OVERTURE_RELEASE}, confidence >= {min_confidence:.2f}, "
        f"update_year >= {min_update_year})..."
    )
    con = create_duckdb_connection()
    p_path = overture_path("places", "place")
    rows = con.execute(
        f"""
        SELECT
            id,
            names.primary AS name,
            basic_category,
            taxonomy.primary AS tax_primary,
            taxonomy.hierarchy[1] AS root_cat,
            confidence,
            sources[1].dataset AS dataset,
            sources[1].update_time AS update_time,
            brand.names.primary AS brand,
            addresses[1].freeform AS addr_street,
            websites[1] AS website,
            phones[1] AS phone,
            ST_X(geometry) AS lon,
            ST_Y(geometry) AS lat
        FROM read_parquet('{p_path}')
        WHERE {bbox_where()}
          AND geometry IS NOT NULL
          AND names.primary IS NOT NULL
          AND (operating_status IS NULL OR LOWER(operating_status) != 'closed')
          AND COALESCE(confidence, 0.0) >= {float(min_confidence)}
          AND (
              (sources[1].update_time IS NOT NULL AND SUBSTR(sources[1].update_time, 1, 4) >= '{int(min_update_year)}')
              OR (sources[1].update_time IS NULL AND COALESCE(confidence, 0.0) >= 0.80)
          )
        """
    ).fetchall()

    pois: list[dict[str, Any]] = []
    for (
        fid,
        name,
        basic_category,
        tax_primary,
        root_cat,
        confidence,
        dataset,
        update_time,
        brand,
        addr_street,
        website,
        phone,
        lon,
        lat,
    ) in rows:
        if lon is None or lat is None or not name:
            continue
        classified = classify_overture_place(basic_category, tax_primary, root_cat)
        if classified is None:
            continue
        is_fsq = str(dataset or "").strip().lower() == "foursquare"
        source = "foursquare" if is_fsq else "overture"
        poi_id = f"fsq-ovt/{fid}" if is_fsq else f"ovt/{fid}"
        updated = str(update_time)[:10] if update_time else None
        pois.append(
            {
                "osm_id": poi_id,
                "osm_type": "place",
                "source": source,
                "confidence": round(float(confidence or 0.0), 2),
                "name": str(name).strip(),
                "lon": round(float(lon), 7),
                "lat": round(float(lat), 7),
                "poi_key": classified["poi_key"],
                "poi_value": classified["poi_value"],
                "category": classified["category"],
                "mapped_bclass": classified["mapped_bclass"],
                "building_applicable": classified["building_applicable"],
                "priority": classified["priority"],
                "brand": str(brand or "").strip() or None,
                "cuisine": None,
                "addr_street": str(addr_street or "").strip() or None,
                "website": str(website or "").strip() or None,
                "phone": str(phone or "").strip() or None,
                "updated": updated,
            }
        )

    print(f"Loaded {len(pois):,} fresh Overture/Foursquare place candidates.")
    return pois


def classify_foursquare_labels(labels: list[str] | str | None) -> dict[str, Any] | None:
    """Classify Foursquare OS Places fsq_category_labels into canonical POI + building class."""
    if not labels:
        return None
    label_list = [labels] if isinstance(labels, str) else [str(x) for x in labels if x]
    if not label_list:
        return None

    primary_label = label_list[0].strip()
    lower = primary_label.lower()
    leaf = lower.split(">")[-1].strip()
    slug = re.sub(r"[^a-z0-9]+", "_", leaf).strip("_") or "place"

    def _make(
        category: str,
        mapped_bclass: str | None,
        building_applicable: bool,
        priority: int,
    ) -> dict[str, Any]:
        return {
            "poi_key": "foursquare",
            "poi_value": slug,
            "category": category,
            "mapped_bclass": mapped_bclass,
            "building_applicable": building_applicable,
            "priority": priority,
        }

    if "dining and drinking" in lower:
        return _make("food", "commercial", True, 80)

    if "retail" in lower:
        if "pharmacy" in lower:
            return _make("healthcare", "retail", True, 84)
        if any(k in lower for k in ("shopping mall", "department store", "supermarket", "grocery")):
            return _make("retail", "retail", True, 92)
        return _make("retail", "retail", True, 82)

    if "business and professional services" in lower:
        if any(k in lower for k in ("bank", "credit union", "atm", "currency")):
            return _make("commercial", "commercial", True, 84)
        if any(k in lower for k in ("factory", "manufacturer", "warehouse", "industrial")):
            return _make("industrial", "industrial", True, 82)
        if any(
            k in lower
            for k in (
                "office",
                "real estate",
                "legal",
                "accounting",
                "insurance",
                "financial",
                "consulting",
                "tech",
            )
        ):
            return _make("office", "office", True, 80)
        return _make("commercial", "commercial", True, 78)

    if "health and medicine" in lower:
        if "hospital" in lower:
            return _make("healthcare", "hospital", True, 94)
        return _make("healthcare", "healthcare", True, 84)

    if "lodging" in lower:
        return _make("hotel", "hotel", True, 86)

    if "education" in lower:
        if "university" in lower:
            return _make("education", "university", True, 90)
        if "college" in lower:
            return _make("education", "college", True, 88)
        return _make("education", "school", True, 88)

    if "community and government" in lower:
        if any(k in lower for k in ("church", "mosque", "temple", "synagogue", "spiritual", "worship")):
            return _make("religious", "religious", True, 88)
        if any(k in lower for k in ("government", "city hall", "police", "fire station", "courthouse", "post office")):
            return _make("civic", "government", True, 88)
        return _make("civic", "civic", True, 82)

    if "travel and transportation" in lower:
        if "parking" in lower:
            return _make("other", None, False, 10)
        if any(k in lower for k in ("airport", "bus station", "train station", "ferry", "terminal")):
            return _make("civic", "civic", True, 82)
        return _make("commercial", "commercial", True, 78)

    if "arts and entertainment" in lower:
        if any(k in lower for k in ("museum", "art gallery", "stadium")):
            return _make("civic", "civic", True, 80)
        if any(k in lower for k in ("zoo", "aquarium", "theme park")):
            return _make("leisure", None, False, 25)
        return _make("commercial", "commercial", True, 78)

    if "sports and recreation" in lower:
        if any(k in lower for k in ("gym", "fitness", "bowling", "martial arts", "yoga")):
            return _make("leisure", "commercial", True, 76)
        return _make("leisure", None, False, 25)

    if "landmarks and outdoors" in lower:
        return _make("leisure", None, False, 25)

    return None


def load_foursquare_places(
    parquet_path: str,
    min_refresh_year: int = OVERTURE_MIN_UPDATE_YEAR,
) -> list[dict[str, Any]]:
    """Load standalone Foursquare OS Places Parquet file(s) filtered to the Bacolod bbox."""
    import duckdb

    print(f"Loading Foursquare OS Places from {parquet_path}...")
    con = duckdb.connect()
    if parquet_path.startswith(("http://", "https://", "hf://", "s3://")):
        con.execute("INSTALL httpfs; LOAD httpfs;")
    cols = {
        str(row[0]).lower()
        for row in con.execute("DESCRIBE SELECT * FROM read_parquet(?) LIMIT 0", [parquet_path]).fetchall()
    }
    has_refreshed = "date_refreshed" in cols
    refresh_select = ", date_refreshed" if has_refreshed else ", NULL AS date_refreshed"
    refresh_where = (
        f"AND (date_refreshed IS NULL OR SUBSTR(CAST(date_refreshed AS VARCHAR), 1, 4) >= '{int(min_refresh_year)}')"
        if has_refreshed
        else ""
    )
    rows = con.execute(
        f"""
        SELECT
            fsq_place_id,
            name,
            latitude,
            longitude,
            fsq_category_labels,
            address,
            website,
            tel
            {refresh_select}
        FROM read_parquet(?)
        WHERE latitude BETWEEN ? AND ?
          AND longitude BETWEEN ? AND ?
          AND date_closed IS NULL
          AND name IS NOT NULL
          {refresh_where}
        """,
        [parquet_path, SOUTH, NORTH, WEST, EAST],
    ).fetchall()

    pois: list[dict[str, Any]] = []
    for fid, name, lat, lon, labels, address, website, tel, date_refreshed in rows:
        classified = classify_foursquare_labels(labels)
        if classified is None or lon is None or lat is None:
            continue
        updated = str(date_refreshed)[:10] if date_refreshed else None
        pois.append(
            {
                "osm_id": f"fsq/{fid}",
                "osm_type": "place",
                "source": "foursquare",
                "confidence": 0.85,
                "name": str(name).strip(),
                "lon": round(float(lon), 7),
                "lat": round(float(lat), 7),
                "poi_key": classified["poi_key"],
                "poi_value": classified["poi_value"],
                "category": classified["category"],
                "mapped_bclass": classified["mapped_bclass"],
                "building_applicable": classified["building_applicable"],
                "priority": classified["priority"],
                "brand": None,
                "cuisine": None,
                "addr_street": str(address or "").strip() or None,
                "website": str(website or "").strip() or None,
                "phone": str(tel or "").strip() or None,
                "updated": updated,
            }
        )

    print(f"Loaded {len(pois):,} standalone Foursquare places.")
    return pois


# Places outside Bacolod that Overture/Foursquare sometimes geocode into the city.
# Matched only as a trailing ", X" / " - X" locality suffix so Bacolod branches of
# businesses named after these places (e.g. "Solid Manila Bldg") are kept.
_FOREIGN_LOCALITY_SUFFIXES = tuple(PLACE.foreign_locality_suffixes())
_FOREIGN_SUFFIX_RE = re.compile(
    r"(?:,|\s[-–—|]\s)\s*(?:" + "|".join(re.escape(s) for s in _FOREIGN_LOCALITY_SUFFIXES) + r")\s*$",
    re.IGNORECASE,
)
# Landmarks that cannot exist inside the place (airports elsewhere), wherever they appear in the name.
_FOREIGN_LANDMARK_RE = re.compile(
    r"\b(?:ninoy\s+aquino\s+international|naia|mactan[-\s]cebu\s+international|"
    r"manila\s+international\s+airport|clark\s+international)\b",
    re.IGNORECASE,
)


def _place_coord_key(poi: dict[str, Any]) -> tuple[float, float]:
    return (round(float(poi["lon"]), 5), round(float(poi["lat"]), 5))


def filter_unreliable_places(
    pois: list[dict[str, Any]], stack_min_names: int = 3
) -> tuple[list[dict[str, Any]], collections.Counter[str]]:
    """Drop third-party places whose coordinates cannot be trusted at building precision.

    - Geocoder stacks: when >= stack_min_names differently-named places share one
      coordinate (~1 m), the point is a street/barangay/city fallback geocode, not
      a rooftop. Snapping those to "the nearest building" piles unrelated places
      onto whatever building sits at the fallback point.
    - Out-of-area names: places that are explicitly elsewhere (e.g. NAIA Terminal 2,
      "Antipolo, Pontevedra") but were geocoded into the Bacolod bbox.

    OSM POIs are hand-placed and always kept.
    """
    names_at: dict[tuple[float, float], set[str]] = collections.defaultdict(set)
    for poi in pois:
        if str(poi.get("source") or "osm") != "osm":
            names_at[_place_coord_key(poi)].add(normalize_place_name(poi.get("name")) or str(poi.get("osm_id")))

    kept: list[dict[str, Any]] = []
    dropped: collections.Counter[str] = collections.Counter()
    for poi in pois:
        if str(poi.get("source") or "osm") == "osm":
            kept.append(poi)
            continue
        name = str(poi.get("name") or "").strip()
        if _FOREIGN_LANDMARK_RE.search(name) or _FOREIGN_SUFFIX_RE.search(name):
            dropped["out_of_area"] += 1
            continue
        if len(names_at[_place_coord_key(poi)]) >= stack_min_names:
            dropped["stacked_geocode"] += 1
            continue
        kept.append(poi)
    return kept, dropped


def filter_wrong_barangay_pois(pois: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    """Drop third-party POIs whose address names a different Bacolod barangay >250 m away."""
    kept: list[dict[str, Any]] = []
    dropped = 0
    for poi in pois:
        if str(poi.get("source") or "osm") != "osm" and int(poi.get("barangay_vote") or 0) <= -2:
            dropped += 1
            continue
        kept.append(poi)
    return kept, dropped
