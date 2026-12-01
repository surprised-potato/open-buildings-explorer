#!/usr/bin/env python3
"""Merge regional OSM power infrastructure, external/ML GeoJSON sources, and manual overrides
into public/data/_region/power_grid.geojson + power_grid_meta.json.

Priority (lowest -> highest):
  1. data/osm/<region>/power.json
  2. data/power/sources/*.geojson  (sorted alphabetically; e.g. co-op 69kV, NGCP TDP, ML detections)
  3. overrides/_region/power_manual.geojson + overrides/*/power_manual.geojson

Features can override by matching `id`, hide lower-priority features via `replaces: [id, ...]`,
or be suppressed via `suppress: true` or overrides/_region/power_suppress.json.
"""
from __future__ import annotations

import argparse
import collections
import json
import math
import re
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
VALID_KINDS = {"line", "minor_line", "cable", "tower", "substation", "plant"}
# Extra plant attributes a drop-in source (scripts/build_power_plants.py) can carry through to the layer.
PLANT_EXTRA_KEYS = ("installed_mw", "dependable_mw", "owner", "technology", "municipality", "province", "lgu", "sources",
                    "conflicts", "location_source", "match", "units")
LINE_KINDS = {"line", "minor_line", "cable"}
POLYGON_MARKER_KINDS = {"substation", "plant"}
KEEP_NODE_KINDS = {"tower", "substation"}
ML_TOWER_DEDUP_M = 40.0
M_PER_DEG_LAT = 110_570.0
M_PER_DEG_LON = 111_320.0 * math.cos(math.radians(10.5))

OPERATOR_ALIASES: dict[str, str] = {
    "national grid corporation of the philippines": "NGCP",
    "ngcp": "NGCP",
    "central negros electric cooperative": "Negros Power / CENECO",
    "ceneco": "Negros Power / CENECO",
    "negros power": "Negros Power / CENECO",
    "northern negros electric cooperative": "NONECO",
    "noneco": "NONECO",
    "negros occidental electric cooperative": "NOCECO",
    "noceco": "NOCECO",
    "more electric and power corporation": "MORE Power",
    "more power iloilo": "MORE Power",
}

_NUM_UNIT_RE = re.compile(r"([0-9]+(?:\.[0-9]+)?)\s*(kv|v)?", re.IGNORECASE)


def parse_voltage_kv(raw: Any) -> float | None:
    """Parse OSM/external voltage tag or number into max kV (e.g. '230000;138000' -> 230.0)."""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
        if not math.isfinite(val) or val <= 0:
            return None
        return round(val / 1000.0 if val >= 1000.0 else val, 2)

    text = str(raw).strip()
    if not text:
        return None
    best_kv: float | None = None
    for part in re.split(r"[;,/|]+", text):
        for m in _NUM_UNIT_RE.finditer(part.strip()):
            num = float(m.group(1))
            if num <= 0:
                continue
            unit = (m.group(2) or "").lower()
            if unit == "kv":
                kv = num
            elif unit == "v":
                kv = num / 1000.0
            else:
                kv = num / 1000.0 if num >= 1000.0 else num
            if best_kv is None or kv > best_kv:
                best_kv = kv
    return round(best_kv, 2) if best_kv is not None else None


def voltage_tier(voltage_kv: float | None, kind: str) -> str:
    """Bucket nominal voltage into UI filter tiers."""
    if voltage_kv is not None:
        if voltage_kv >= 200.0:
            return "230+"
        if voltage_kv >= 100.0:
            return "138"
        if voltage_kv >= 50.0:
            return "69"
        if voltage_kv > 0.0:
            return "dist"
    if kind == "minor_line":
        return "dist"
    return "unknown"


def normalize_operator(raw: Any) -> str | None:
    """Normalize utility operator names (e.g. NGCP, CENECO, NONECO, NOCECO)."""
    if raw is None:
        return None
    text = re.sub(r"\s+", " ", str(raw).strip())
    if not text:
        return None
    parts = [OPERATOR_ALIASES.get(p.strip().lower(), p.strip()) for p in re.split(r"[;]+", text) if p.strip()]
    seen: list[str] = []
    for part in parts:
        if part not in seen:
            seen.append(part)
    return "; ".join(seen) if seen else None


def _round_coords(coords: Any) -> Any:
    if isinstance(coords, list):
        if coords and isinstance(coords[0], (int, float)):
            return [round(float(coords[0]), 6), round(float(coords[1]), 6)]
        return [_round_coords(item) for item in coords]
    return coords


def line_length_km(coords: Any) -> float:
    """Planar segment length in km for a LineString coordinate array."""
    if not isinstance(coords, list) or len(coords) < 2:
        return 0.0
    total_m = 0.0
    for i in range(len(coords) - 1):
        p1, p2 = coords[i], coords[i + 1]
        if not (isinstance(p1, list) and isinstance(p2, list) and len(p1) >= 2 and len(p2) >= 2):
            continue
        dx = (float(p2[0]) - float(p1[0])) * M_PER_DEG_LON
        dy = (float(p2[1]) - float(p1[1])) * M_PER_DEG_LAT
        total_m += math.hypot(dx, dy)
    return round(total_m / 1000.0, 2)


def _geom_centroid(geom: dict[str, Any]) -> list[float] | None:
    gtype = geom.get("type")
    coords = geom.get("coordinates")
    if not coords:
        return None
    if gtype == "Point":
        return [round(float(coords[0]), 6), round(float(coords[1]), 6)]
    pts: list[list[float]] = []
    if gtype == "LineString":
        pts = coords
    elif gtype == "Polygon":
        pts = coords[0] if coords else []
    elif gtype == "MultiPolygon":
        if coords and coords[0]:
            pts = max((ring for poly in coords for ring in poly[:1]), key=len, default=[])
    if not pts:
        return None
    ring = pts[:-1] if len(pts) > 1 and pts[0] == pts[-1] else pts
    lon = sum(float(p[0]) for p in ring) / len(ring)
    lat = sum(float(p[1]) for p in ring) / len(ring)
    return [round(lon, 6), round(lat, 6)]


def _normalize_feature(
    fid: str,
    kind: str,
    geom: dict[str, Any],
    *,
    name: str | None = None,
    voltage_raw: Any = None,
    voltage_kv_override: Any = None,
    operator_raw: Any = None,
    source: str = "osm",
    confidence: str | None = None,
    status: str = "operational",
    plant_source: str | None = None,
    output_mw: str | None = None,
    notes: str | None = None,
    replaces: list[str] | None = None,
    suppress: bool = False,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    kv = parse_voltage_kv(voltage_kv_override if voltage_kv_override is not None else voltage_raw)
    tier = voltage_tier(kv, kind)
    op = normalize_operator(operator_raw)
    clean_geom = {"type": geom["type"], "coordinates": _round_coords(geom["coordinates"])}
    conf = confidence
    if conf not in {"verified", "medium", "inferred"}:
        if "ml" in source.lower():
            conf = "inferred"
        elif source == "manual":
            conf = "verified"
        elif kind in POLYGON_MARKER_KINDS or kv is not None or name or op:
            conf = "verified"
        else:
            conf = "medium"

    props: dict[str, Any] = {
        "id": fid,
        "kind": kind,
        "voltage_tier": tier,
        "source": source,
        "confidence": conf,
        "status": status or "operational",
    }
    if name:
        props["name"] = str(name).strip()
    if kv is not None:
        props["voltage_kv"] = int(kv) if kv.is_integer() else kv
    if voltage_raw not in (None, ""):
        props["voltage_raw"] = str(voltage_raw)
    if op:
        props["operator"] = op
    if kind in LINE_KINDS and clean_geom["type"] == "LineString":
        props["length_km"] = line_length_km(clean_geom["coordinates"])
    if plant_source:
        props["plant_source"] = str(plant_source).strip()
    if output_mw:
        props["output_mw"] = str(output_mw).strip()
    if notes:
        props["notes"] = str(notes).strip()
    if replaces:
        props["replaces"] = [str(r) for r in replaces if r]
    if suppress:
        props["suppress"] = True
    for k, v in (extra or {}).items():
        if v not in (None, "", []):
            props[k] = v

    return {"type": "Feature", "geometry": clean_geom, "properties": props}


def load_osm_power(osm_power_path: Path) -> list[dict[str, Any]]:
    """Load and canonicalize OSM power nodes, ways, and multipolygon areas."""
    if not osm_power_path.exists():
        return []
    payload = json.loads(osm_power_path.read_text(encoding="utf-8"))
    feats: list[dict[str, Any]] = []

    for node in payload.get("nodes", []):
        tags = node.get("tags") or {}
        kind = tags.get("power")
        if kind not in KEEP_NODE_KINDS:
            continue
        lon, lat = node.get("lon"), node.get("lat")
        if lon is None or lat is None:
            continue
        feats.append(
            _normalize_feature(
                f"osm/node/{node['id']}",
                kind,
                {"type": "Point", "coordinates": [float(lon), float(lat)]},
                name=tags.get("name") or tags.get("ref"),
                voltage_raw=tags.get("voltage"),
                operator_raw=tags.get("operator"),
                source="osm",
            )
        )

    for way in payload.get("ways", []):
        tags = way.get("tags") or {}
        raw_power = tags.get("power")
        status = "operational"
        kind = raw_power
        if raw_power == "construction":
            status = "construction"
            c_kind = (tags.get("construction:power") or tags.get("construction") or "line").strip()
            kind = c_kind if c_kind in VALID_KINDS else "line"
        if kind not in VALID_KINDS:
            continue

        pts = way.get("geometry") or []
        ring = [[float(p["lon"]), float(p["lat"])] for p in pts if "lon" in p and "lat" in p]
        if len(ring) < 2:
            continue
        is_closed = len(ring) >= 4 and ring[0] == ring[-1]
        if kind in POLYGON_MARKER_KINDS and is_closed:
            geom: dict[str, Any] = {"type": "Polygon", "coordinates": [ring]}
        elif kind in LINE_KINDS:
            geom = {"type": "LineString", "coordinates": ring}
        else:
            c = _geom_centroid({"type": "LineString", "coordinates": ring})
            if c is None:
                continue
            geom = {"type": "Point", "coordinates": c}

        feats.append(
            _normalize_feature(
                f"osm/way/{way['id']}",
                kind,
                geom,
                name=tags.get("name") or tags.get("ref"),
                voltage_raw=tags.get("voltage"),
                operator_raw=tags.get("operator"),
                source="osm",
                status=status,
                plant_source=tags.get("plant:source") or tags.get("generator:source"),
                output_mw=tags.get("plant:output:electricity"),
            )
        )

    for area in payload.get("areas", []):
        props = area.get("properties") or {}
        tags = props.get("tags") or {}
        rel_id = props.get("osm_relation")
        kind = tags.get("power")
        geom = area.get("geometry")
        if kind not in POLYGON_MARKER_KINDS or not geom or rel_id is None:
            continue
        feats.append(
            _normalize_feature(
                f"osm/rel/{rel_id}",
                kind,
                geom,
                name=tags.get("name") or tags.get("ref"),
                voltage_raw=tags.get("voltage"),
                operator_raw=tags.get("operator"),
                source="osm",
                plant_source=tags.get("plant:source") or tags.get("generator:source"),
                output_mw=tags.get("plant:output:electricity"),
            )
        )

    return feats


def load_geojson_source(
    path: Path,
    default_source: str,
    default_confidence: str | None = None,
) -> list[dict[str, Any]]:
    """Load, validate, and normalize an external, ML, or manual GeoJSON FeatureCollection."""
    if not path.exists():
        return []
    fc = json.loads(path.read_text(encoding="utf-8"))
    if fc.get("type") != "FeatureCollection":
        raise ValueError(f"{path} must be a GeoJSON FeatureCollection")

    out: list[dict[str, Any]] = []
    for idx, feat in enumerate(fc.get("features", [])):
        if feat.get("type") != "Feature":
            raise ValueError(f"{path} feature #{idx} has invalid type {feat.get('type')!r}")
        props = feat.get("properties") or {}
        geom = feat.get("geometry")
        if not geom or not geom.get("type") or geom.get("coordinates") is None:
            raise ValueError(f"{path} feature #{idx} is missing a valid geometry")

        kind = str(props.get("kind") or "").strip().lower()
        if kind not in VALID_KINDS:
            raise ValueError(f"{path} feature #{idx} has unsupported kind {kind!r} (expected one of {sorted(VALID_KINDS)})")

        src = str(props.get("source") or default_source).strip()
        fid = str(props.get("id") or f"{src}/{idx}").strip()
        replaces_raw = props.get("replaces")
        replaces = [str(r) for r in replaces_raw] if isinstance(replaces_raw, list) else None

        out.append(
            _normalize_feature(
                fid,
                kind,
                geom,
                name=props.get("name"),
                voltage_raw=props.get("voltage_raw") or props.get("voltage"),
                voltage_kv_override=props.get("voltage_kv"),
                operator_raw=props.get("operator"),
                source=src,
                confidence=props.get("confidence") or default_confidence,
                status=str(props.get("status") or "operational"),
                plant_source=props.get("plant_source"),
                output_mw=props.get("output_mw"),
                notes=props.get("notes"),
                replaces=replaces,
                suppress=bool(props.get("suppress")),
                extra={k: props[k] for k in PLANT_EXTRA_KEYS if k in props} if kind == "plant" else None,
            )
        )
    return out


def merge_power_features(
    osm_feats: list[dict[str, Any]],
    source_feats: list[dict[str, Any]],
    manual_feats: list[dict[str, Any]],
    extra_suppress: set[str] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Deterministically merge OSM -> external/ML sources -> manual overrides, emitting companion markers."""
    suppressed: set[str] = set(extra_suppress or set())
    for layer in (source_feats, manual_feats):
        for feat in layer:
            p = feat["properties"]
            if p.get("suppress"):
                suppressed.add(p["id"])
            for target_id in p.get("replaces") or ():
                suppressed.add(target_id)

    merged_by_id: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    overridden = 0
    for feat in (*osm_feats, *source_feats, *manual_feats):
        fid = feat["properties"]["id"]
        if fid in merged_by_id:
            overridden += 1
        else:
            order.append(fid)
        merged_by_id[fid] = feat

    kept: list[dict[str, Any]] = []
    suppressed_dropped = 0
    for fid in order:
        feat = merged_by_id[fid]
        p = feat["properties"]
        if fid in suppressed or p.get("suppress"):
            suppressed_dropped += 1
            continue
        p.pop("replaces", None)
        p.pop("suppress", None)
        kept.append(feat)

    # Spatial proximity dedup: skip inferred (ML) towers within 40 m of any verified/medium tower
    verified_grid: dict[tuple[int, int], list[tuple[float, float]]] = collections.defaultdict(list)
    cell_deg = ML_TOWER_DEDUP_M / M_PER_DEG_LAT
    for feat in kept:
        p = feat["properties"]
        if p["kind"] == "tower" and p["confidence"] != "inferred" and feat["geometry"]["type"] == "Point":
            lon, lat = feat["geometry"]["coordinates"][:2]
            verified_grid[(int(math.floor(lon / cell_deg)), int(math.floor(lat / cell_deg)))].append((lon, lat))

    final_base: list[dict[str, Any]] = []
    ml_deduped = 0
    for feat in kept:
        p = feat["properties"]
        if p["kind"] == "tower" and p["confidence"] == "inferred" and feat["geometry"]["type"] == "Point":
            lon, lat = feat["geometry"]["coordinates"][:2]
            cx, cy = int(math.floor(lon / cell_deg)), int(math.floor(lat / cell_deg))
            too_close = False
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for vlon, vlat in verified_grid.get((cx + dx, cy + dy), ()):
                        d = math.hypot((lon - vlon) * M_PER_DEG_LON, (lat - vlat) * M_PER_DEG_LAT)
                        if d <= ML_TOWER_DEDUP_M:
                            too_close = True
                            break
                    if too_close:
                        break
                if too_close:
                    break
            if too_close:
                ml_deduped += 1
                continue
        final_base.append(feat)

    # Emit companion centroid markers for Polygon/MultiPolygon substations and plants
    with_markers: list[dict[str, Any]] = []
    for feat in final_base:
        with_markers.append(feat)
        p = feat["properties"]
        if p["kind"] in POLYGON_MARKER_KINDS and feat["geometry"]["type"] in ("Polygon", "MultiPolygon"):
            c = _geom_centroid(feat["geometry"])
            if c is not None:
                marker_props = {**p, "id": f"{p['id']}#marker", "marker_only": True}
                with_markers.append(
                    {"type": "Feature", "geometry": {"type": "Point", "coordinates": c}, "properties": marker_props}
                )

    return with_markers, {"overridden": overridden, "suppressed": suppressed_dropped, "ml_towers_deduped": ml_deduped}


def summarize_power_grid(features: list[dict[str, Any]], stats: dict[str, int]) -> dict[str, Any]:
    """Compute counts and line lengths excluding marker_only helper centroids."""
    by_kind: collections.Counter[str] = collections.Counter()
    by_tier: collections.Counter[str] = collections.Counter()
    by_source: collections.Counter[str] = collections.Counter()
    by_operator: collections.Counter[str] = collections.Counter()
    km_by_tier: collections.Counter[str] = collections.Counter()

    primary_count = 0
    for feat in features:
        p = feat["properties"]
        if p.get("marker_only"):
            continue
        primary_count += 1
        by_kind[p["kind"]] += 1
        by_source[p["source"]] += 1
        if p.get("operator"):
            by_operator[p["operator"]] += 1
        if p["kind"] in LINE_KINDS:
            by_tier[p["voltage_tier"]] += 1
            km_by_tier[p["voltage_tier"]] += float(p.get("length_km") or 0.0)

    return {
        "features": primary_count,
        "by_kind": dict(by_kind),
        "lines_by_voltage_tier": dict(by_tier),
        "line_km_by_tier": {k: round(v, 1) for k, v in km_by_tier.items()},
        "by_source": dict(by_source),
        "top_operators": dict(by_operator.most_common(12)),
        "merge_stats": stats,
    }


def build_power_grid(
    *,
    osm_power_path: Path,
    sources_dir: Path,
    overrides_dir: Path,
    out_path: Path,
    meta_out_path: Path,
) -> dict[str, Any]:
    osm_feats = load_osm_power(osm_power_path)

    source_feats: list[dict[str, Any]] = []
    if sources_dir.exists():
        for src_path in sorted(sources_dir.glob("*.geojson")):
            source_feats.extend(load_geojson_source(src_path, default_source=src_path.stem))

    manual_feats: list[dict[str, Any]] = []
    region_manual = overrides_dir / "_region" / "power_manual.geojson"
    if region_manual.exists():
        manual_feats.extend(load_geojson_source(region_manual, default_source="manual", default_confidence="verified"))
    if overrides_dir.exists():
        for place_manual in sorted(overrides_dir.glob("*/power_manual.geojson")):
            if place_manual.parent.name == "_region":
                continue
            manual_feats.extend(load_geojson_source(place_manual, default_source="manual", default_confidence="verified"))

    suppress_ids: set[str] = set()
    suppress_file = overrides_dir / "_region" / "power_suppress.json"
    if suppress_file.exists():
        sup_data = json.loads(suppress_file.read_text(encoding="utf-8"))
        suppress_ids.update(str(x) for x in sup_data.get("suppress", []))

    merged, merge_stats = merge_power_features(osm_feats, source_feats, manual_feats, extra_suppress=suppress_ids)
    meta = summarize_power_grid(merged, merge_stats)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_geo = out_path.with_suffix(".geojson.tmp")
    tmp_geo.write_text(
        json.dumps({"type": "FeatureCollection", "features": merged}, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    tmp_geo.replace(out_path)

    tmp_meta = meta_out_path.with_suffix(".json.tmp")
    tmp_meta.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp_meta.replace(meta_out_path)

    print(
        f"Wrote {meta['features']:,} power features ({len(merged):,} incl. markers) -> {out_path} "
        f"({out_path.stat().st_size / 1024:.1f} KB) | km_by_tier={meta['line_km_by_tier']}"
    )
    return meta


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--region", default="negros-occidental")
    ap.add_argument("--osm-power", type=Path, default=None)
    ap.add_argument("--sources-dir", type=Path, default=REPO_ROOT / "data" / "power" / "sources")
    ap.add_argument("--overrides-dir", type=Path, default=REPO_ROOT / "overrides")
    ap.add_argument("--out", type=Path, default=REPO_ROOT / "public" / "data" / "_region" / "power_grid.geojson")
    ap.add_argument("--meta-out", type=Path, default=REPO_ROOT / "public" / "data" / "_region" / "power_grid_meta.json")
    args = ap.parse_args()

    osm_power = args.osm_power or (REPO_ROOT / "data" / "osm" / args.region / "power.json")
    build_power_grid(
        osm_power_path=osm_power,
        sources_dir=args.sources_dir,
        overrides_dir=args.overrides_dir,
        out_path=args.out,
        meta_out_path=args.meta_out,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
