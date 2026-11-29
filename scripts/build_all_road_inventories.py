#!/usr/bin/env python3
"""Build the road inventory for every LGU, check it, and write the province rollup.

  uv run scripts/build_all_road_inventories.py               # every live/pilot place, 4 at a time
  uv run scripts/build_all_road_inventories.py -j 8 --force  # rebuild all, 8 at a time
  uv run scripts/build_all_road_inventories.py --place bago --place silay
  uv run scripts/build_all_road_inventories.py --dry-run     # what would run
  uv run scripts/build_all_road_inventories.py --rollup-only # just re-read the outputs

Each place runs `pipeline.py --place <slug> --only road-inventory --offline`, so the pipeline's stamps
decide what is out of date and the stage's inputs (mobility network, trafficsim state, OSM snapshot)
are never re-fetched. Per-place logs go to build/<slug>/logs/road-inventory.log.

Afterwards every place's road_inventory.json is read into a QA table and the province rollup
public/data/_region/road_inventory_index.json (km by class, jurisdiction and surface, bridges, signals,
data gaps per LGU, plus province totals), which the Roads report shows at province scope.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, Place, all_places, get_place  # noqa: E402

RUNNABLE_STATUSES = ("live", "pilot")  # same as pipeline.RUNNABLE_STATUSES
INDEX_PATH = REPO_ROOT / "public" / "data" / "_region" / "road_inventory_index.json"
MIN_MATCH_RATE = 0.98
MAJOR = ("motorway", "trunk", "primary", "secondary", "tertiary")
INDEX_VERSION = 1


# ---------------------------------------------------------------- running


def run_one(place: Place, force: bool, dry_run: bool) -> tuple[str, bool, float, str]:
    cmd = ["uv", "run", "scripts/pipeline.py", "--place", place.slug, "--only", "road-inventory", "--offline"]
    if force:
        cmd.append("--force")
    if dry_run:
        cmd.append("--dry-run")
    t = time.time()
    proc = subprocess.run(cmd, cwd=REPO_ROOT, capture_output=True, text=True)
    out = proc.stdout + proc.stderr
    if not dry_run:
        log = REPO_ROOT / "build" / place.slug / "logs" / "road-inventory.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(f"$ {' '.join(cmd)}\n{out}", encoding="utf-8")
    return place.slug, proc.returncode == 0, time.time() - t, out


def stage_line(out: str) -> str:
    for line in out.splitlines():
        if "road-inventory" in line and ("RUN" in line or "skip" in line or "keep" in line or "BLOCK" in line):
            return line.strip()
    return out.strip().splitlines()[-1] if out.strip() else ""


def ensure_minor_roads() -> None:
    """Tracks and service roads (extract_osm_minor_roads.py), cut again when a newer Geofabrik file arrives."""
    pbfs = sorted((REPO_ROOT / "data" / "osm" / "geofabrik").glob("philippines-*.osm.pbf"))
    path = REPO_ROOT / "data" / "osm" / "negros-occidental" / "minor_roads.json"
    if not pbfs:
        return
    if path.exists():
        with path.open(encoding="utf-8") as fh:
            head = fh.read(200)
        if f'"pbf":"{pbfs[-1].name}"' in head:
            return
    print(f"== tracks and service roads from {pbfs[-1].name}")
    subprocess.run([sys.executable, "-I", str(REPO_ROOT / "scripts" / "extract_osm_minor_roads.py")], cwd=REPO_ROOT, check=True)


# ---------------------------------------------------------------- rollup and QA


def _add(acc: dict[str, float], rec: dict[str, float]) -> None:
    for k, v in rec.items():
        acc[k] = round(acc.get(k, 0.0) + v, 2)


def place_entry(slug: str, name: str, inv: dict[str, Any]) -> dict[str, Any]:
    s = inv["summary"]
    km = s["km"]
    link = inv.get("edge_link") or {}
    classes: dict[str, float] = {}
    for k, v in s["km_by_class"].items():
        base = k.removesuffix("_link")
        classes[base] = round(classes.get(base, 0.0) + v, 2)
    return {
        "slug": slug,
        "name": name,
        "segments": s["segments"],
        "km": km,
        "km_sim": s.get("km_sim", km),
        "km_by_network": s.get("km_by_network", {"simulation": km}),
        "km_major": round(sum(classes.get(c, 0.0) for c in MAJOR), 2),
        "km_by_class": classes,
        "km_by_jurisdiction": s["km_by_jurisdiction"],
        "km_by_paved": s["km_by_paved"],
        "km_oneway": s["km_oneway"],
        "bridges": len(inv.get("bridges", [])),
        "bridge_m": round(sum(b.get("length_m", 0.0) for b in inv.get("bridges", [])), 1),
        "junctions": s["junctions"],
        "signals": s["junctions_by_control"].get("signal", 0),
        "roundabouts": s["junctions_by_control"].get("roundabout", 0),
        "share_not_from_osm": s["share_not_from_osm"],
        "edge_match_rate": link.get("rate"),
        "barangays": len(s.get("by_barangay", {})),
        "km_by_lanes_src": (s.get("lanes_qa") or {}).get("km_by_lanes_src", {}),
        "km_by_friction": (s.get("lanes_qa") or {}).get("km_by_friction", {}),
        "source": inv.get("source", ""),
    }


def qa_flags(e: dict[str, Any]) -> list[str]:
    flags = []
    if e["edge_match_rate"] is None:
        flags.append("no simulation edge link")
    elif e["edge_match_rate"] < MIN_MATCH_RATE:
        flags.append(f"edge match {100 * e['edge_match_rate']:.1f}% < {100 * MIN_MATCH_RATE:.0f}%")
    if e["km_by_class"].get("primary", 0) + e["km_by_class"].get("secondary", 0) + e["km_by_class"].get("trunk", 0) <= 0:
        flags.append("no trunk, primary or secondary road")
    if e["segments"] == 0:
        flags.append("empty inventory")
    return flags


def rollup(entries: list[dict[str, Any]], missing: list[str]) -> dict[str, Any]:
    tot: dict[str, Any] = {
        "lgus": len(entries),
        "segments": 0,
        "km": 0.0,
        "km_sim": 0.0,
        "km_major": 0.0,
        "km_oneway": 0.0,
        "bridges": 0,
        "bridge_m": 0.0,
        "junctions": 0,
        "signals": 0,
        "roundabouts": 0,
        "km_by_class": {},
        "km_by_jurisdiction": {},
        "km_by_paved": {},
        "km_by_network": {},
        "km_by_lanes_src": {},
        "km_by_friction": {},
        "share_not_from_osm": {},
    }
    gaps_km: dict[str, float] = {}
    for e in entries:
        for k in ("segments", "bridges", "junctions", "signals", "roundabouts"):
            tot[k] += e[k]
        for k in ("km", "km_sim", "km_major", "km_oneway", "bridge_m"):
            tot[k] = round(tot[k] + e[k], 2)
        _add(tot["km_by_class"], e["km_by_class"])
        _add(tot["km_by_jurisdiction"], e["km_by_jurisdiction"])
        _add(tot["km_by_paved"], e["km_by_paved"])
        _add(tot["km_by_network"], e["km_by_network"])
        _add(tot["km_by_lanes_src"], e.get("km_by_lanes_src", {}))
        _add(tot["km_by_friction"], e.get("km_by_friction", {}))
        for k, v in e["share_not_from_osm"].items():
            gaps_km[k] = gaps_km.get(k, 0.0) + v * e["km"]
    tot["share_not_from_osm"] = {k: round(v / max(tot["km"], 1e-9), 3) for k, v in gaps_km.items()}
    for e in entries:
        e["qa"] = qa_flags(e)
    return {
        "version": INDEX_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "places": sorted(entries, key=lambda e: -e["km"]),
        "missing": sorted(missing),
        "totals": tot,
    }


def collect(places: list[Place]) -> tuple[list[dict[str, Any]], list[str]]:
    entries, missing = [], []
    for p in places:
        path = p.out_dir / "road_inventory.json"
        if not path.exists():
            missing.append(p.slug)
            continue
        entries.append(place_entry(p.slug, p.display_name, json.loads(path.read_text(encoding="utf-8"))))
    return entries, missing


def _share(rec: dict[str, float], keys: tuple[str, ...]) -> float:
    tot = sum(rec.values())
    return 100.0 * sum(rec.get(k, 0.0) for k in keys) / tot if tot else 0.0


def print_table(index: dict[str, Any]) -> None:
    hdr = (f"{'LGU':<20} {'segs':>6} {'km':>7} {'sim km':>7} {'major':>6} {'brdg':>5} {'junc':>6} {'sig':>4} {'match':>6} "
           f"{'lanes?':>6} {'surf?':>6} {'ln osm':>6} {'fr H+':>6}  QA")
    print("\n" + hdr + "\n" + "-" * len(hdr))
    for e in index["places"]:
        rate = f"{100 * e['edge_match_rate']:.1f}" if e["edge_match_rate"] is not None else "–"
        g = e["share_not_from_osm"]
        print(
            f"{e['slug']:<20} {e['segments']:>6} {e['km']:>7.0f} {e['km_sim']:>7.0f} {e['km_major']:>6.0f} {e['bridges']:>5} "
            f"{e['junctions']:>6} {e['signals']:>4} {rate:>6} {100 * g.get('lanes', 0):>5.0f}% {100 * g.get('surface', 0):>5.0f}% "
            f"{_share(e.get('km_by_lanes_src', {}), ('osm', 'derived', 'override')):>5.0f}% "
            f"{_share(e.get('km_by_friction', {}), ('H', 'VH')):>5.0f}%  "
            f"{'; '.join(e['qa']) or 'ok'}"
        )
    t = index["totals"]
    print("-" * len(hdr))
    print(f"{'PROVINCE (' + str(t['lgus']) + ')':<20} {t['segments']:>6} {t['km']:>7.0f} {t['km_sim']:>7.0f} {t['km_major']:>6.0f} {t['bridges']:>5} {t['junctions']:>6} {t['signals']:>4}")
    if index["missing"]:
        print(f"\nNo inventory: {', '.join(index['missing'])}")


# ---------------------------------------------------------------- CLI


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--place", action="append", help="place slug (repeatable); default every live/pilot place")
    ap.add_argument("-j", "--jobs", type=int, default=4, help="places built at the same time (default 4)")
    ap.add_argument("--force", action="store_true", help="rebuild even if up to date")
    ap.add_argument("--dry-run", action="store_true", help="show what would run; no rollup")
    ap.add_argument("--rollup-only", action="store_true", help="skip building; re-read outputs and write the rollup")
    args = ap.parse_args()

    places = [get_place(s) for s in args.place] if args.place else [p for p in all_places() if p.status in RUNNABLE_STATUSES]
    failed: list[str] = []
    if not args.rollup_only:
        if not args.dry_run:
            # Cut the shared province OSM extract once, before the workers start, so they never race on it.
            import pipeline

            pipeline.ensure_region_extract(args)
            ensure_minor_roads()
        t0 = time.time()
        with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
            futs = [pool.submit(run_one, p, args.force, args.dry_run) for p in places]
            for i, f in enumerate(as_completed(futs), 1):
                slug, ok, secs, out = f.result()
                if not ok:
                    failed.append(slug)
                print(f"[{i:>2}/{len(places)}] {'ok  ' if ok else 'FAIL'} {slug:<20} {secs:6.1f}s  {stage_line(out)}", flush=True)
                if not ok:
                    print("     " + "\n     ".join(out.strip().splitlines()[-8:]))
        print(f"\nBuilt in {time.time() - t0:.0f}s")
        if args.dry_run:
            return 1 if failed else 0

    entries, missing = collect(places)
    # A partial run (--place) updates those places inside the existing rollup instead of dropping the rest.
    if args.place and INDEX_PATH.exists():
        old = json.loads(INDEX_PATH.read_text(encoding="utf-8"))
        have = {e["slug"] for e in entries} | set(missing)
        entries += [e for e in old.get("places", []) if e["slug"] not in have]
        missing += [m for m in old.get("missing", []) if m not in have]
    index = rollup(entries, missing)
    INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
    INDEX_PATH.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print_table(index)
    flagged = [e["slug"] for e in index["places"] if e["qa"]]
    print(f"\nWrote {INDEX_PATH.relative_to(REPO_ROOT)}  ({len(index['places'])} LGUs, {len(flagged)} with QA warnings)")
    if failed:
        print(f"Failed: {', '.join(sorted(failed))}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
