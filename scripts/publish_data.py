"""Publish public/data/ so the app can load it. Two targets:

  object storage (Cloudflare R2, any S3-compatible bucket)   --remote r2:open-buildings   (or env DATA_REMOTE)
      rclone sync of every file the app needs. The app reads it from there when built with
      VITE_DATA_BASE=https://<bucket>.r2.dev/ (see src/utils/appBase.ts); the Pages site then holds only the app.
      One-time setup: create the bucket, make it public, add a CORS rule that allows GET and HEAD from the Pages
      origin with the Range header (PMTiles reads byte ranges), and `rclone config` a remote for it.
  `data` branch (default without --remote): a single commit force-pushed to origin/data; the Pages workflow
      combines main (app) with it. The Pages site must stay under 1 GB, so this stops at 950 MB.

Both skip the per-LGU buildings, roads and base tiles, building labels and overlay GeoJSON (new sites, hazards,
transit, campuses) when province-wide tiles exist
(_region/tiles.json, scripts/build_region_tiles.py): the app reads the region tiles instead, and the pipeline
keeps using the local per-LGU files.
Run: uv run python scripts/publish_data.py [--remote r2:bucket] [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DATA = REPO / "public" / "data"
PAGES_LIMIT_MB = 1000
FILE_LIMIT_MB = 100


def git(*args: str, cwd: Path) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def superseded_by_region() -> set[Path]:
    """Per-LGU files the region tiles replace, when the region tiles are there."""
    if not (DATA / "_region" / "tiles.json").exists() or not any((DATA / "_region").glob("buildings_*.pmtiles")):
        return set()
    out: set[Path] = set()
    for place_dir in DATA.iterdir():
        if not place_dir.is_dir() or place_dir.name.startswith("_"):
            continue
        out.update(p for p in place_dir.glob("*_buildings.pmtiles"))
        out.update(p for p in place_dir.glob("*_roads.pmtiles"))
        out.update(p for p in place_dir.glob("*_base.pmtiles"))
        out.update(p for p in place_dir.glob("building_labels.geojson"))
        # Pipeline-only: nothing in the app reads these.
        out.update(p for p in place_dir.glob("campus_labels.geojson"))
        out.update(p for p in place_dir.glob("campus_members.json"))
        # Per-building electricity weights: the app shows electricity sales per utility (_region/power_use.json),
        # not split onto buildings (docs/data-audit.md), so only the pipeline reads them.
        out.update(p for p in place_dir.glob("building_power.bin"))
        out.update(p for p in place_dir.glob("building_power.json"))
        # The unelectrified clusters layer and the Reports panel both read the province file (_region/unelectrified_clusters.geojson).
        if (DATA / "_region" / "unelectrified_clusters.geojson").exists():
            out.update(p for p in place_dir.glob("unelectrified_clusters.geojson"))
        # The overlay layers (new building sites, surge hazards, transit, campuses) read the province-wide
        # overlays.pmtiles when it exists (src/utils/regionTiles.ts overlaySource); the per-LGU GeoJSON is only
        # their fallback without region tiles.
        if (DATA / "_region" / "overlays.pmtiles").exists():
            for name in ("new_building_sites.geojson", "hazards.geojson", "transit_routes.geojson", "campuses.geojson"):
                out.update(p for p in place_dir.glob(name))
    return out


# Optional extras left off the Pages site to keep it well under the 1 GB cap (a ~950 MB site timed out in the
# Pages deploy step). They stay in public/data for local use and for --remote, which has no such limit.
#   _region/contours.pmtiles   province 20 m contours (Bacolod keeps its own 5 m set); manifests pointing at it get
#                              "contours": null so the layer draws nothing (contoursLayer.ts)
#   _region/dem/fabdem, gedtm30   the alternative elevation models; terrain.json keeps only Copernicus, so their
#                              buttons in the layer dock are disabled
PAGES_TRIM_FILES = ("_region/contours.pmtiles",)
PAGES_TRIM_DIRS = ("_region/dem/fabdem", "_region/dem/gedtm30")
PAGES_TRIM_VARIANTS = ("fabdem", "gedtm30")


def pages_trimmed() -> set[Path]:
    out = {DATA / f for f in PAGES_TRIM_FILES if (DATA / f).exists()}
    for d in PAGES_TRIM_DIRS:
        out.update(p for p in (DATA / d).rglob("*") if p.is_file())
    return out


def rewrite_trimmed_manifests(root: Path) -> None:
    """In the published copy at root/data: drop the trimmed DEM variants and the contours that point at removed files."""
    data = root / "data"
    terrain = data / "_region" / "terrain.json"
    if terrain.exists():
        t = json.loads(terrain.read_text(encoding="utf-8"))
        for v in PAGES_TRIM_VARIANTS:
            (t.get("variants") or {}).pop(v, None)
        if (t.get("contours") or {}).get("file", "").removeprefix("data/") in PAGES_TRIM_FILES:
            t["contours"] = None
        terrain.write_text(json.dumps(t, indent=1), encoding="utf-8")
    for m in data.glob("*/dem/dem_manifest.json"):
        d = json.loads(m.read_text(encoding="utf-8"))
        if (d.get("contours") or {}).get("file", "").removeprefix("data/") in PAGES_TRIM_FILES:
            d["contours"] = None
            m.write_text(json.dumps(d, indent=2), encoding="utf-8")


def sync_remote(files: list[Path], remote: str, dry_run: bool) -> int:
    """rclone sync of exactly `files` (paths relative to public/data) to `remote` (e.g. r2:open-buildings/data)."""
    if shutil.which("rclone") is None:
        raise SystemExit("rclone is not installed (https://rclone.org/install/); or publish the data branch without --remote")
    with tempfile.TemporaryDirectory(prefix="publish_") as tmp:
        listing = Path(tmp) / "files.txt"
        listing.write_text("\n".join(sorted(str(p.relative_to(DATA)) for p in files)) + "\n", encoding="utf-8")
        cmd = ["rclone", "sync", str(DATA), remote, "--files-from", str(listing), "--transfers", "8", "--checksum",
               "--header-upload", "Cache-Control: public, max-age=3600", "--progress"]
        if dry_run:
            cmd.append("--dry-run")
        subprocess.run(cmd, check=True)
    print(f"{'Would sync' if dry_run else 'Synced'} {len(files):,} files to {remote}.")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--remote", default=os.environ.get("DATA_REMOTE"),
                    help="rclone destination such as r2:open-buildings (default: env DATA_REMOTE; without it the data branch is published)")
    args = ap.parse_args()
    skip = superseded_by_region()
    files = [p for p in DATA.rglob("*") if p.is_file() and p not in skip]
    if skip:
        print(f"Leaving out {len(skip)} per-LGU files replaced by the region tiles ({sum(p.stat().st_size for p in skip) / 1e6:.0f} MB)")
    total = sum(p.stat().st_size for p in files) / 1e6
    print(f"{len(files):,} files, {total:.0f} MB")
    if args.remote:
        return sync_remote(files, args.remote, args.dry_run)
    trimmed = pages_trimmed()
    if trimmed:
        print(f"Leaving out {len(trimmed)} optional files for the Pages size cap ({sum(p.stat().st_size for p in trimmed) / 1e6:.0f} MB): "
              f"{', '.join(PAGES_TRIM_FILES + PAGES_TRIM_DIRS)}")
        skip |= trimmed
        files = [p for p in files if p not in trimmed]
        total = sum(p.stat().st_size for p in files) / 1e6
        print(f"{len(files):,} files, {total:.0f} MB on the data branch")
    big = [(str(p.relative_to(DATA)), round(p.stat().st_size / 1e6)) for p in files if p.stat().st_size / 1e6 > FILE_LIMIT_MB]
    if big:
        raise SystemExit(f"Files over {FILE_LIMIT_MB} MB (GitHub rejects them): {big}")
    # The site is the app build plus this data; keep 2% headroom under GitHub's limit.
    dist = REPO / "dist"
    app_mb = (sum(p.stat().st_size for p in dist.rglob("*") if p.is_file() and "data" not in p.relative_to(dist).parts[:1]) / 1e6
              if dist.exists() else 10.0)
    if total + app_mb > PAGES_LIMIT_MB * 0.98:
        raise SystemExit(f"{total:.0f} MB of data + {app_mb:.0f} MB of app is too close to the {PAGES_LIMIT_MB} MB Pages limit; "
                         "use --remote to publish to object storage instead")
    print(f"Site about {total + app_mb:.0f} MB of the {PAGES_LIMIT_MB} MB Pages limit")
    if args.dry_run:
        return 0
    remote = git("remote", "get-url", "origin", cwd=REPO)
    with tempfile.TemporaryDirectory(prefix="data_branch_") as tmp:
        work = Path(tmp)
        git("init", "-q", "-b", "data", cwd=work)
        shutil.copytree(DATA, work / "data", ignore=lambda d, names: [n for n in names if Path(d) / n in skip])
        rewrite_trimmed_manifests(work)
        (work / "README.md").write_text("Generated data for the Pages site (scripts/publish_data.py). Replaced on every refresh.\n")
        git("add", "-A", cwd=work)
        git("-c", "user.name=pipeline", "-c", "user.email=pipeline@localhost", "commit", "-q", "-m", "Data snapshot", cwd=work)
        git("remote", "add", "origin", remote, cwd=work)
        subprocess.run(["git", "push", "-f", "origin", "data"], cwd=work, check=True)
    print("Pushed the data branch; the Pages workflow deploys it.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
