"""The buildings we already have: Overture footprints (Google Open Buildings + OSM + Microsoft) from the
province GeoParquet, read with DuckDB. Shared by the Valladolid pilot and the barangay scanner."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import duckdb
import shapely
from shapely.geometry import shape

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PARQUET = REPO_ROOT / "data" / "overture" / "negros-occidental" / "buildings-building.parquet"


def _connect() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.execute("INSTALL spatial; LOAD spatial; SET geometry_always_xy = true;")
    return con


def _rows_to_buildings(rows: list[tuple]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for bid, subtype, bclass, area_m2, geom_json, cx, cy in rows:
        geom = shape(json.loads(geom_json))
        if geom.is_empty or not geom.is_valid:
            geom = geom.buffer(0)
        if geom.is_empty:
            continue
        out.append(
            {
                "id": str(bid),
                "subtype": subtype,
                "class": bclass,
                "area_m2": float(area_m2),
                "geom": geom,
                "cx": float(cx),
                "cy": float(cy),
            }
        )
    return out


_SELECT = """
    SELECT id, subtype, class, ST_Area_Spheroid(geometry) AS area_m2, ST_AsGeoJSON(geometry) AS geom_json,
           ST_X(ST_Centroid(geometry)) AS cx, ST_Y(ST_Centroid(geometry)) AS cy
    FROM read_parquet(?)
"""


def load_baseline_buildings(parquet_path: Path, bbox: list[float]) -> list[dict[str, Any]]:
    """Overture buildings lying wholly inside [west, south, east, north], with spheroid area (m²)."""
    west, south, east, north = bbox
    rows = _connect().execute(
        _SELECT + "WHERE bbox.xmin >= ? AND bbox.xmax <= ? AND bbox.ymin >= ? AND bbox.ymax <= ?",
        [str(parquet_path), west, east, south, north],
    ).fetchall()
    return _rows_to_buildings(rows)


def baseline_in_polygon(polygon, parquet_path: Path = DEFAULT_PARQUET) -> list[dict[str, Any]]:
    """Overture buildings whose centroid lies in `polygon` (WGS84): the rule barangay_analytics.json uses."""
    west, south, east, north = polygon.bounds
    rows = _connect().execute(
        _SELECT + "WHERE bbox.xmax >= ? AND bbox.xmin <= ? AND bbox.ymax >= ? AND bbox.ymin <= ?",
        [str(parquet_path), west, east, south, north],
    ).fetchall()
    buildings = _rows_to_buildings(rows)
    if not buildings:
        return []
    shapely.prepare(polygon)
    inside = shapely.contains_xy(polygon, [b["cx"] for b in buildings], [b["cy"] for b in buildings])
    return [b for b, keep in zip(buildings, inside) if keep]
