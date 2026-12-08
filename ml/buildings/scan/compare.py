"""Detections versus the footprints we already have."""
from __future__ import annotations

from dataclasses import dataclass, field

from shapely import STRtree


@dataclass
class Comparison:
    matched: list[int] = field(default_factory=list)  # detection indices that overlap a known building
    new: list[int] = field(default_factory=list)  # detection indices with no known building under them
    best_iou: list[float] = field(default_factory=list)  # per detection
    unconfirmed: int = 0  # known buildings that no detection touched (informational only)


def compare(
    detections: list,
    baseline: list,
    *,
    iou_match: float = 0.2,
    overlap_match: float = 0.3,
) -> Comparison:
    """Split detections into matched / new.

    A detection is *matched* when its IoU with some known footprint reaches `iou_match`, or when at least
    `overlap_match` of its own area lies on one known footprint (a model often sees half a roof, or one
    roof of a merged blob). Otherwise it is a *new candidate*. Both lists must be in the same CRS.
    """
    out = Comparison()
    tree = STRtree(baseline) if baseline else None
    touched: set[int] = set()
    for i, det in enumerate(detections):
        best_iou = 0.0
        is_match = False
        if tree is not None and det.area > 0:
            for j in tree.query(det, predicate="intersects"):
                b = baseline[int(j)]
                inter = det.intersection(b).area
                if inter <= 0:
                    continue
                touched.add(int(j))
                union = det.area + b.area - inter
                iou = inter / union if union > 0 else 0.0
                best_iou = max(best_iou, iou)
                if iou >= iou_match or inter / det.area >= overlap_match:
                    is_match = True
        out.best_iou.append(best_iou)
        (out.matched if is_match else out.new).append(i)
    out.unconfirmed = len(baseline) - len(touched)
    return out
