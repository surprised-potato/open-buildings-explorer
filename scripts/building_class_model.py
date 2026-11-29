"""Learned building-class model (pass 3 of the building classifier).

Pass 1 gives some buildings real evidence (an Overture class, a POI inside, a campus polygon, a name). Pass 2
guesses from shape and neighbours with hand-written rules. This module learns the rest from the evidence: a
random forest on shape, size, local density and the mix of *evidenced* neighbours, trained on every place at
once (`train_building_class_model.py`) and applied place by place from `enrich_osm_buildings.py`.

Two rules keep it honest:
  * Neighbour features count only evidenced buildings (never guessed ones), identically at training and
    prediction time, so the model cannot learn its own earlier guesses.
  * It only ever replaces an "unknown" or "inferred" class, and only above a probability threshold. Verified
    and medium-confidence classes are left alone.

The model is stored as plain JSON (flattened trees), so applying it needs only numpy; scikit-learn is
needed to train (`uv sync --extra train`).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
from scipy.spatial import cKDTree

REPO_ROOT = Path(__file__).resolve().parent.parent
MODEL_PATH = REPO_ROOT / "overrides" / "building_class_model.json"

# Model targets and the pipeline class each one writes.
GROUPS = ["residential", "commercial", "industrial", "institutional"]
GROUP_TO_BCLASS = {"residential": "residential", "commercial": "commercial", "industrial": "industrial", "institutional": "civic"}

_GROUP_OF: dict[str, str] = {}
for _g, _members in {
    "residential": ("residential", "house", "detached", "semidetached_house", "terrace", "bungalow", "apartments", "dormitory"),
    "commercial": ("commercial", "retail", "office", "hotel", "resort", "mixed_use", "supermarket", "food"),
    "industrial": ("industrial", "warehouse", "factory", "manufacture"),
    "institutional": (
        "school", "college", "university", "education", "civic", "government", "public", "healthcare", "hospital",
        "clinic", "religious", "church", "cathedral", "chapel", "mosque", "temple", "transportation",
    ),
}.items():
    for _m in _members:
        _GROUP_OF[_m] = _g

# Class sources that are evidence about the building itself (not a guess from its surroundings).
EVIDENCE_SOURCES = {
    "overture", "osm_compound", "name_keyword",
    "osm_poi_inside", "osm_poi_nearest", "overture_poi_inside", "overture_poi_nearest",
    "foursquare_poi_inside", "foursquare_poi_nearest",
}

# Sources the model may overwrite.
REPLACEABLE_SOURCES = {"unknown", "morph_residential", "morph_rural", "morph_arterial", "morph_industrial"}

SUPPORT_RADIUS_M = 300.0

LANDUSE_CODES = {None: 0, "residential": 1, "commercial": 2, "industrial": 3}

RADII_COUNT = (25.0, 50.0, 100.0, 250.0)
RADII_MIX = (100.0, 300.0)

FEATURES = (
    ["log_area", "rectangularity", "compactness", "elongation", "log_dist_arterial", "landuse"]
    + [f"n_{int(r)}" for r in RADII_COUNT]
    + ["area_vs_50", "area_vs_100"]
    + [f"{g}_{int(r)}" for r in RADII_MIX for g in GROUPS]
    + [f"{g}_share_{int(r)}" for r in RADII_MIX for g in GROUPS]
    + [f"dist_{g}" for g in GROUPS]
)


def group_of_class(bclass: str | None) -> str | None:
    return _GROUP_OF.get(str(bclass or "").lower().strip())


def shape_features(geoms_m: list[Any]) -> np.ndarray:
    """Per building: rectangularity, compactness (4*pi*A/P^2) and elongation (long side / short side of the min rectangle)."""
    out = np.zeros((len(geoms_m), 3), dtype=np.float64)
    for i, g in enumerate(geoms_m):
        area = float(g.area)
        if area <= 0:
            continue
        mrr = g.minimum_rotated_rectangle
        mrr_area = float(mrr.area)
        out[i, 0] = min(1.0, area / mrr_area) if mrr_area > 0 else 0.0
        per = float(g.length)
        out[i, 1] = min(1.0, 4.0 * np.pi * area / (per * per)) if per > 0 else 0.0
        c = np.asarray(mrr.exterior.coords)
        if len(c) >= 4:
            a = float(np.hypot(*(c[1] - c[0])))
            b = float(np.hypot(*(c[2] - c[1])))
            lo, hi = min(a, b), max(a, b)
            out[i, 2] = min(20.0, hi / lo) if lo > 0 else 20.0
    return out


def build_features(
    xy: np.ndarray,
    areas: np.ndarray,
    shapes: np.ndarray,
    dist_arterial: np.ndarray,
    landuse_codes: np.ndarray,
    evidence_group: np.ndarray,
) -> np.ndarray:
    """Feature matrix, one row per building, columns as FEATURES.

    `evidence_group` is the index into GROUPS for evidenced buildings, -1 elsewhere. A building's own evidence is
    never counted in its own features.
    """
    n = len(xy)
    tree = cKDTree(xy)
    cols: dict[str, np.ndarray] = {
        "log_area": np.log10(np.maximum(areas, 1.0)),
        "rectangularity": shapes[:, 0],
        "compactness": shapes[:, 1],
        "elongation": shapes[:, 2],
        "log_dist_arterial": np.log10(np.minimum(np.maximum(dist_arterial, 1.0), 5000.0)),
        "landuse": landuse_codes.astype(np.float64),
    }
    for r in RADII_COUNT:
        cols[f"n_{int(r)}"] = np.log1p(tree.query_ball_point(xy, r, return_length=True) - 1.0)

    # Size relative to the neighbourhood: a big building among small ones stands out.
    for r, name in ((50.0, "area_vs_50"), (100.0, "area_vs_100")):
        lists = tree.query_ball_point(xy, r)
        ratio = np.ones(n)
        for i, nb in enumerate(lists):
            if len(nb) > 1:
                mean_other = (areas[nb].sum() - areas[i]) / (len(nb) - 1)
                ratio[i] = areas[i] / max(mean_other, 1.0)
        cols[name] = np.log10(np.clip(ratio, 0.01, 100.0))

    total = {r: tree.query_ball_point(xy, r, return_length=True) - 1.0 for r in RADII_MIX}
    for gi, g in enumerate(GROUPS):
        idx = np.flatnonzero(evidence_group == gi)
        if idx.size == 0:
            for r in RADII_MIX:
                cols[f"{g}_{int(r)}"] = np.zeros(n)
                cols[f"{g}_share_{int(r)}"] = np.zeros(n)
            cols[f"dist_{g}"] = np.full(n, 3.0)
            continue
        gt = cKDTree(xy[idx])
        own = (evidence_group == gi).astype(np.float64)
        for r in RADII_MIX:
            cnt = gt.query_ball_point(xy, r, return_length=True) - own
            cols[f"{g}_{int(r)}"] = np.log1p(np.maximum(cnt, 0.0))
            cols[f"{g}_share_{int(r)}"] = np.maximum(cnt, 0.0) / np.maximum(total[r], 1.0)
        k = min(2, idx.size)
        d, j = gt.query(xy, k=k)
        if k == 1:
            d, j = d[:, None], j[:, None]
        dist = d[:, 0].copy()
        if k == 2:
            self_first = np.zeros(n, dtype=bool)
            self_first[idx] = j[idx, 0] == np.arange(idx.size)
            dist[self_first] = d[self_first, 1]
        cols[f"dist_{g}"] = np.log10(np.minimum(np.maximum(dist, 1.0), 2000.0))
    return np.column_stack([cols[name] for name in FEATURES])


# ---------------------------------------------------------------------------- model I/O


def forest_to_json(rf: Any, meta: dict[str, Any]) -> dict[str, Any]:
    """Flatten a fitted scikit-learn forest to plain lists (probabilities at the leaves)."""
    trees = []
    for est in rf.estimators_:
        t = est.tree_
        value = t.value[:, 0, :]
        value = value / np.maximum(value.sum(axis=1, keepdims=True), 1e-12)
        trees.append(
            {
                "left": t.children_left.tolist(),
                "right": t.children_right.tolist(),
                "feature": t.feature.tolist(),
                "threshold": [round(float(x), 5) for x in t.threshold],
                "proba": [[round(float(x), 4) for x in row] for row in value],
            }
        )
    return {"groups": GROUPS, "features": FEATURES, "trees": trees, **meta}


def load_model(path: Path = MODEL_PATH) -> dict[str, Any] | None:
    if not path.exists():
        return None
    model = json.loads(path.read_text(encoding="utf-8"))
    if model.get("features") != FEATURES or model.get("groups") != GROUPS:
        raise ValueError(f"{path} was trained on a different feature set; retrain with train_building_class_model.py")
    for t in model["trees"]:
        for k in ("left", "right", "feature"):
            t[k] = np.asarray(t[k], dtype=np.int32)
        t["threshold"] = np.asarray(t["threshold"], dtype=np.float64)
        t["proba"] = np.asarray(t["proba"], dtype=np.float64)
    return model


def predict_proba(model: dict[str, Any], X: np.ndarray) -> np.ndarray:
    """Average leaf probabilities over the forest (vectorised level by level)."""
    n = len(X)
    total = np.zeros((n, len(GROUPS)))
    rows = np.arange(n)
    for t in model["trees"]:
        node = np.zeros(n, dtype=np.int32)
        active = t["left"][node] != -1
        while active.any():
            cur = node[active]
            f = t["feature"][cur]
            go_left = X[rows[active], f] <= t["threshold"][cur]
            node[active] = np.where(go_left, t["left"][cur], t["right"][cur])
            active = t["left"][node] != -1
        total += t["proba"][node]
    return total / max(len(model["trees"]), 1)


def apply_model(
    model: dict[str, Any],
    X: np.ndarray,
    sources: list[str],
    current: list[str],
    *,
    min_prob_unknown: float,
    min_prob_switch: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Decide which replaceable buildings change class.

    Returns (indices, group index) of buildings to reclassify. An unknown building takes the model's top group when
    it is at least `min_prob_unknown` sure; an already inferred one only switches to a *different* group (residential
    guesses are the default, so only a confident non-residential call is worth overriding) at `min_prob_switch`.
    """
    # Out-of-distribution guard: the model only learned from places with evidenced buildings around, so it
    # does not call buildings that have none within SUPPORT_RADIUS_M.
    dist_cols = [FEATURES.index(f"dist_{g}") for g in GROUPS]
    supported = X[:, dist_cols].min(axis=1) <= np.log10(SUPPORT_RADIUS_M)
    replaceable = np.array([s in REPLACEABLE_SOURCES for s in sources]) & supported
    idx = np.flatnonzero(replaceable)
    if idx.size == 0:
        return idx, idx
    proba = predict_proba(model, X[idx])
    top = proba.argmax(axis=1)
    p = proba[np.arange(idx.size), top]
    cur_group = np.array([GROUPS.index(g) if (g := group_of_class(current[i])) else -1 for i in idx])
    is_unknown = np.array([sources[i] == "unknown" for i in idx])
    # Unknown buildings are overwhelmingly homes, so a non-residential call needs the stricter bar too.
    unknown_ok = np.where(top == 0, p >= min_prob_unknown, p >= min_prob_switch)
    take = np.where(is_unknown, unknown_ok, (p >= min_prob_switch) & (top != cur_group) & (top != 0))
    return idx[take], top[take]
