"""NAMRIA barangay polygons from github.com/bendlikeabamboo/barangay-boundaries-repository (release v2026.4.13.0).

NAMRIA boundaries version 2023-11-06 matched to PSGC 2023-10-24, simplified to 0.005 degrees (about 500 m).
Credit PSA (PSGC) and NAMRIA (boundaries). File: data/namria/barangays.geojson (national, 67 MB, gitignored).
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from names import match_key

PATH = Path(__file__).resolve().parents[1] / "data" / "namria" / "barangays.geojson"
URL = "https://github.com/bendlikeabamboo/barangay-boundaries-repository/releases/download/v2026.4.13.0/barangays.geojson"
PROVINCE = "PH06045"  # Negros Occidental


@lru_cache(maxsize=1)
def load_namria(path: Path = PATH, province: str = PROVINCE) -> dict[str, dict[str, tuple[str, Any]]]:
    """{ADM3 code (PH + 7 digits): {match_key(barangay name): (psgc_code, shapely geometry)}} for one province. {} when the file is absent."""
    from shapely.geometry import shape
    from shapely.validation import make_valid

    if not path.exists():
        return {}
    out: dict[str, dict[str, tuple[str, Any]]] = {}
    for f in json.loads(path.read_text(encoding="utf-8"))["features"]:
        p = f["properties"]
        if p.get("ADM2_PCODE") != province or not f.get("geometry"):
            continue
        g = make_valid(shape(f["geometry"])).buffer(0)
        if not g.is_empty:
            out.setdefault(p["ADM3_PCODE"], {})[match_key(p["ADM4_EN"])] = (p["psgc_code"], g)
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
