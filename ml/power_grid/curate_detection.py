#!/usr/bin/env python3
"""Approve or reject an ML-detected power feature from CLI or the Vite dev-mode review UI.

- approve: promotes the feature into overrides/_region/power_manual.geojson (source='manual',
           confidence='verified', replaces=[orig_id]) and rebuilds public/data/_region/power_grid.geojson.
- reject : adds orig_id to overrides/_region/power_suppress.json, appends its coordinate to
           data/power/ml/hard_negatives_feedback.json for Round-2 retraining, and rebuilds power_grid.geojson.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "scripts"))

import build_power_grid as bpg  # noqa: E402


def _strip_marker_suffix(feature_id: str) -> str:
    return feature_id[:-7] if feature_id.endswith("#marker") else feature_id


def _feature_center(geom: dict[str, Any]) -> tuple[float, float]:
    c = bpg._geom_centroid(geom)
    if c is None:
        return (122.9509, 10.6765)
    return float(c[0]), float(c[1])


def curate_power_feature(
    feature_id: str,
    action: str,
    *,
    osm_power_path: Path | None = None,
    sources_dir: Path | None = None,
    overrides_dir: Path | None = None,
    ml_dir: Path | None = None,
    served_geojson_path: Path | None = None,
    served_meta_path: Path | None = None,
) -> dict[str, Any]:
    if action not in ("approve", "reject"):
        raise ValueError(f"Unsupported action {action!r}")

    clean_id = _strip_marker_suffix(feature_id.strip())
    if not clean_id:
        raise ValueError("Feature ID cannot be empty")

    src_dir = sources_dir or (REPO_ROOT / "data" / "power" / "sources")
    ovr_dir = overrides_dir or (REPO_ROOT / "overrides")
    target_ml_dir = ml_dir or (REPO_ROOT / "data" / "power" / "ml")
    out_geo = served_geojson_path or (REPO_ROOT / "public" / "data" / "_region" / "power_grid.geojson")
    out_meta = served_meta_path or (REPO_ROOT / "public" / "data" / "_region" / "power_grid_meta.json")
    osm_path = osm_power_path or (REPO_ROOT / "data" / "osm" / "negros-occidental" / "power.json")

    # Locate target feature in sources/*.geojson or served power_grid.geojson
    found: dict[str, Any] | None = None
    search_files = sorted(src_dir.glob("*.geojson")) if src_dir.exists() else []
    if out_geo.exists():
        search_files.append(out_geo)

    for gpath in search_files:
        fc = json.loads(gpath.read_text(encoding="utf-8"))
        for feat in fc.get("features", []):
            props = feat.get("properties") or {}
            if props.get("id") == clean_id and not props.get("marker_only"):
                found = feat
                break
        if found is not None:
            break

    if found is None:
        raise KeyError(f"Feature {clean_id!r} not found in power sources or served grid")

    region_ovr = ovr_dir / "_region"
    region_ovr.mkdir(parents=True, exist_ok=True)
    manual_path = region_ovr / "power_manual.geojson"
    suppress_path = region_ovr / "power_suppress.json"

    if action == "approve":
        manual_fc = (
            json.loads(manual_path.read_text(encoding="utf-8"))
            if manual_path.exists()
            else {"type": "FeatureCollection", "features": []}
        )
        safe_slug = clean_id.replace("/", "_")
        manual_id = f"manual/approved_{safe_slug}"
        existing_ids = {
            (f.get("properties") or {}).get("id") for f in manual_fc.get("features", [])
        }
        if manual_id not in existing_ids:
            old_props = dict(found.get("properties") or {})
            old_props.pop("marker_only", None)
            new_props = {
                **old_props,
                "id": manual_id,
                "source": "manual",
                "confidence": "verified",
                "replaces": [clean_id],
            }
            manual_fc.setdefault("features", []).append(
                {
                    "type": "Feature",
                    "geometry": found["geometry"],
                    "properties": new_props,
                }
            )
            manual_path.write_text(json.dumps(manual_fc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        result_msg = f"Promoted {clean_id} -> {manual_id}"
    else:
        sup_data = (
            json.loads(suppress_path.read_text(encoding="utf-8"))
            if suppress_path.exists()
            else {"suppress": []}
        )
        sup_list: list[str] = list(sup_data.get("suppress") or [])
        if clean_id not in sup_list:
            sup_list.append(clean_id)
        sup_data["suppress"] = sup_list
        suppress_path.write_text(json.dumps(sup_data, indent=2) + "\n", encoding="utf-8")

        target_ml_dir.mkdir(parents=True, exist_ok=True)
        fb_path = target_ml_dir / "hard_negatives_feedback.json"
        fb_list: list[dict[str, Any]] = (
            json.loads(fb_path.read_text(encoding="utf-8")) if fb_path.exists() else []
        )
        lon, lat = _feature_center(found["geometry"])
        if not any(item.get("id") == clean_id for item in fb_list):
            fb_list.append(
                {
                    "id": clean_id,
                    "kind": (found.get("properties") or {}).get("kind", "tower"),
                    "center_lon": lon,
                    "center_lat": lat,
                    "rejected_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            fb_path.write_text(json.dumps(fb_list, indent=2) + "\n", encoding="utf-8")
        result_msg = f"Rejected {clean_id} and logged as Round-2 hard negative"

    meta = bpg.build_power_grid(
        osm_power_path=osm_path,
        sources_dir=src_dir,
        overrides_dir=ovr_dir,
        out_path=out_geo,
        meta_out_path=out_meta,
    )
    return {"action": action, "id": clean_id, "message": result_msg, "grid_features": meta["features"]}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--id", required=True, help="Feature ID to approve or reject")
    ap.add_argument("--action", choices=("approve", "reject"), required=True)
    args = ap.parse_args()
    res = curate_power_feature(args.id, args.action)
    print(json.dumps(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
