"""Province-wide percentile cut points of the numeric building attributes, for colouring buildings by percentile
(Building lenses, Percentile | Value switch).

Each building is counted once (tile-edge duplicates removed by id). Cut points are the 10th..90th percentiles:
- height: effective_height, else height (metres), as the map colours it;
- res / res_wp: residents (census-matched / WorldPop) of buildings with at least one resident;
- zv: BIR zonal land value (PHP/m2) of buildings with a matched value.

Inputs : public/data/_region/buildings_<k>.pmtiles (layer buildings, z14; attributes baked by build_region_tiles.py)
Outputs: public/data/_region/building_percentiles.json  {attr: {"deciles": [p10..p90], "n": count}, "source": ...}
Run    : uv run python scripts/build_building_percentiles.py
"""
from __future__ import annotations

import csv
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
REGION = ROOT / "public" / "data" / "_region"
FIELDS = ["id", "effective_height", "height", "res", "res_wp", "zv"]


def num(v: str) -> float | None:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if np.isfinite(x) else None


def main() -> int:
    tiles = json.loads((REGION / "tiles.json").read_text(encoding="utf-8"))
    shards = tiles.get("buildingShards") or [tiles["files"]["buildings"]]
    seen: set[str] = set()
    cols: dict[str, list[float]] = {"height": [], "res": [], "res_wp": [], "zv": []}
    with tempfile.TemporaryDirectory() as tmp:
        for shard in shards:
            out = Path(tmp) / f"{Path(shard).stem}.csv"
            subprocess.run(
                ["ogr2ogr", "-f", "CSV", "-oo", "ZOOM_LEVEL=14", "-select", ",".join(FIELDS), str(out), str(REGION / shard), "buildings"],
                check=True,
            )
            with out.open(encoding="utf-8", newline="") as fh:
                for row in csv.DictReader(fh):
                    fid = row.get("id") or ""
                    if not fid or fid in seen:
                        continue
                    seen.add(fid)
                    h = num(row.get("effective_height", "")) or num(row.get("height", ""))
                    if h and h > 0:
                        cols["height"].append(h)
                    for a in ("res", "res_wp"):
                        r = num(row.get(a, ""))
                        if r and r > 0:
                            cols[a].append(r)
                    z = num(row.get("zv", ""))
                    if z and z > 0:
                        cols["zv"].append(z)
            print(f"{shard}: {len(seen):,} buildings so far", file=sys.stderr)
    result: dict[str, object] = {
        "source": "Region building tiles (z14), one value per building; percentiles 10..90",
        "buildings": len(seen),
    }
    for a, vals in cols.items():
        if not vals:
            continue
        arr = np.asarray(vals, dtype=float)
        dec = np.percentile(arr, np.arange(10, 100, 10))
        result[a] = {"deciles": [round(float(x), 2) for x in dec], "n": int(arr.size)}
        print(f"{a}: n={arr.size:,} deciles={result[a]['deciles']}", file=sys.stderr)
    (REGION / "building_percentiles.json").write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
