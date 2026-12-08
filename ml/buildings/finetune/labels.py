"""Training labels from the Overture footprints we already have.

Label set: OpenStreetMap footprints (traced by people) plus Google Open Buildings footprints at or above a
confidence threshold. Microsoft footprints carry no confidence and line up worse, so they are not labels;
they still count as buildings when checking whether a chip's labels are complete.
"""
from __future__ import annotations

from dataclasses import dataclass

import duckdb
import numpy as np
import shapely
from shapely import STRtree

from ml.buildings.baseline import DEFAULT_PARQUET

OSM = "OpenStreetMap"
GOOGLE = "Google Open Buildings"
MICROSOFT = "Microsoft ML Buildings"


@dataclass
class Footprints:
    """Footprints of one area. `geoms` is a numpy array of shapely polygons (WGS84)."""

    geoms: np.ndarray
    dataset: np.ndarray  # str per footprint
    confidence: np.ndarray  # float, NaN when the source has none
    cx: np.ndarray
    cy: np.ndarray

    def __len__(self) -> int:
        return len(self.geoms)

    def subset(self, mask: np.ndarray) -> "Footprints":
        return Footprints(self.geoms[mask], self.dataset[mask], self.confidence[mask], self.cx[mask], self.cy[mask])


def load_footprints(bbox: tuple[float, float, float, float], parquet=DEFAULT_PARQUET) -> Footprints:
    """Every Overture building touching [west, south, east, north]."""
    west, south, east, north = bbox
    con = duckdb.connect()
    con.execute("INSTALL spatial; LOAD spatial; SET geometry_always_xy = true;")
    rows = con.execute(
        """
        SELECT ST_AsWKB(geometry) AS wkb, sources[1].dataset AS ds, sources[1].confidence AS conf
        FROM read_parquet(?)
        WHERE bbox.xmax >= ? AND bbox.xmin <= ? AND bbox.ymax >= ? AND bbox.ymin <= ?
        """,
        [str(parquet), west, east, south, north],
    ).fetchall()
    if not rows:
        empty = np.array([], dtype=object)
        return Footprints(empty, np.array([], dtype=object), np.array([], float), np.array([]), np.array([]))
    geoms = shapely.from_wkb([bytes(r[0]) for r in rows])
    bad = ~shapely.is_valid(geoms)
    if bad.any():
        geoms[bad] = shapely.make_valid(geoms[bad])
    cent = shapely.centroid(geoms)
    return Footprints(
        geoms=geoms,
        dataset=np.array([r[1] or "" for r in rows], dtype=object),
        confidence=np.array([np.nan if r[2] is None else float(r[2]) for r in rows], dtype=float),
        cx=shapely.get_x(cent),
        cy=shapely.get_y(cent),
    )


def label_mask(fp: Footprints, min_conf: float = 0.75, osm_iou: float = 0.3) -> np.ndarray:
    """Which footprints are training labels: all OSM, plus Google >= min_conf not already covered by OSM."""
    is_osm = fp.dataset == OSM
    is_google = (fp.dataset == GOOGLE) & (np.nan_to_num(fp.confidence, nan=0.0) >= min_conf)
    keep = is_osm | is_google
    osm_idx = np.flatnonzero(is_osm)
    g_idx = np.flatnonzero(is_google)
    if len(osm_idx) and len(g_idx):
        tree = STRtree(fp.geoms[osm_idx])
        pairs = tree.query(fp.geoms[g_idx], predicate="intersects")
        for gi, oi in zip(*pairs):
            g = fp.geoms[g_idx[gi]]
            o = fp.geoms[osm_idx[oi]]
            inter = g.intersection(o).area
            union = g.area + o.area - inter
            if union > 0 and inter / union > osm_iou:
                keep[g_idx[gi]] = False  # OSM wins
    return keep


def completeness(n_labels: int, n_all: int) -> float:
    """Share of the buildings in a chip that have a label. An empty chip is complete."""
    return 1.0 if n_all == 0 else n_labels / n_all
