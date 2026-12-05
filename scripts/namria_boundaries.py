"""NAMRIA barangay polygons (PSA/NAMRIA 2023-11-06), full resolution.

Source: github.com/faeldon/philippines-psgc-shapefiles release v1.0.1 (PH_Adm4_BgySubMuns), fetched for the island by
fetch_namria_fullres.py into data/namria/negros_occidental_full.geojson (gitignored). That file uses the current NIR PSGC
codes, not ours, so polygons are assigned to an LGU by where they lie (namria_for_city), not by code.
Credit PSA and NAMRIA (CC BY-IGO).

Fallback when the full file is absent: data/namria/barangays.geojson from github.com/bendlikeabamboo/barangay-boundaries-repository
(simplified to about 500 m; poor for town-centre barangays), limited to Negros Occidental by ADM2_PCODE.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from names import match_key

DATA = Path(__file__).resolve().parents[1] / "data" / "namria"
FULL = DATA / "negros_occidental_full.geojson"
SIMPLIFIED = DATA / "barangays.geojson"
PROVINCE = "PH06045"  # Negros Occidental, in the simplified file only

SIMPLIFY = 3e-5  # degrees
Entry = tuple[str, str, Any]  # (match_key(name), psgc code, geometry)


@lru_cache(maxsize=1)
def load_namria(full: Path = FULL, simplified: Path = SIMPLIFIED, province: str = PROVINCE) -> list[Entry]:
    """Every barangay polygon of the island as (match_key(name), psgc code, shapely geometry); [] when no file exists."""
    from shapely.geometry import shape
    from shapely.validation import make_valid

    out: list[Entry] = []
    if full.exists():
        for f in json.loads(full.read_text(encoding="utf-8"))["features"]:
            p = f["properties"]
            if f.get("geometry") and p.get("geo_level", "Bgy") == "Bgy":
                out.append((match_key(p["adm4_en"]), str(p["adm4_psgc"]), f["geometry"]))
    elif simplified.exists():
        for f in json.loads(simplified.read_text(encoding="utf-8"))["features"]:
            p = f["properties"]
            if p.get("ADM2_PCODE") == province and f.get("geometry"):
                out.append((match_key(p["ADM4_EN"]), p["psgc_code"], f["geometry"]))
    res: list[Entry] = []
    for k, code, gj in out:
        g = make_valid(shape(gj)).buffer(0).simplify(SIMPLIFY, preserve_topology=True)  # about 3 m: keeps the site size down
        if not g.is_empty:
            res.append((k, code, g))
    return res


def namria_for_city(city: Any, entries: list[Entry] | None = None, names: list[str] = ()) -> dict[str, tuple[str, Any]]:
    """{match_key(name): (psgc code, geometry)} for the polygons lying in `city` (their representative point inside it).

    A name that occurs twice in one city keeps its larger polygon. A name in `names` with no such polygon takes the
    same-named polygon that overlaps the city most, when at least 5% of it lies inside (the OSM outline and
    NAMRIA's can disagree along an LGU border).
    """
    from names import best_match

    entries = load_namria() if entries is None else entries
    inside = city.buffer(0.001)
    out: dict[str, tuple[str, Any]] = {}
    for k, code, g in entries:
        if inside.contains(g.representative_point()) and (k not in out or g.area > out[k][1].area):
            out[k] = (code, g)
    for name in names:
        key = match_key(name)
        if key in out:  # exact only: a close spelling would take 'Barangay 1' for 'Barangay 11'
            continue
        best = None
        for k, code, g in entries:
            if k not in out and best_match(key, {k}) and g.area > 0:
                share = g.intersection(city).area / g.area
                if share >= 0.05 and (best is None or share > best[0]):
                    best = (share, k, code, g)
        if best:
            out[best[1]] = (best[2], best[3])
    return out


def claim_namria(names: list[str], namria: dict[str, tuple[str, Any]], city: Any, claimed: Any) -> tuple[dict[str, tuple[str, Any, str]], Any]:
    """Give each name its NAMRIA polygon, clipped to the city outline and to land no earlier barangay claimed.

    Returns ({name: (id, geometry, "namria")}, updated claimed geometry). Names with no match, or whose polygon
    is all claimed already, are left out for the caller's fallbacks.
    """
    from names import best_match

    placed: dict[str, tuple[str, Any, str]] = {}
    for name in names:
        k = best_match(match_key(name), set(namria))
        if not k:
            continue
        code, g = namria[k]
        g = g.intersection(city)
        if claimed is not None:
            g = g.difference(claimed)
        if g.is_empty or g.area <= 0:
            continue
        placed[name] = (f"namria-{code}", g, "namria")
        claimed = g if claimed is None else claimed.union(g)
    return placed, claimed
