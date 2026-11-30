"""Small helpers shared by several pipeline scripts (shell commands, OSM extracts, POI matching)."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

from place import REPO_ROOT

GEOFABRIK_DIR = REPO_ROOT / "data" / "osm" / "geofabrik"


def run_cmd(cmd: list[str]) -> str:
    """Run a command (GDAL tools, mostly); stdout on success, RuntimeError with stderr otherwise."""
    res = subprocess.run(cmd, check=False, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}\n{res.stderr.strip()}")
    return res.stdout


def newest_pbf(folder: Path = GEOFABRIK_DIR) -> Path:
    """The latest Geofabrik Philippines extract (see the avoid-Overpass note: bulk OSM comes from PBFs)."""
    files = sorted(folder.glob("philippines-*.osm.pbf"))
    if not files:
        raise SystemExit(f"No philippines-*.osm.pbf in {folder}. Download it from download.geofabrik.de first.")
    return files[-1]


def normalize_phone(phone: str | None) -> str:
    """Normalize a PH phone number for cross-source matching ("" when unusable).

    Uses the first number when several are listed, strips the +63 / 0 trunk prefix,
    and drops Metro Manila (02) landlines: in Bacolod those are national chain
    hotlines (McDonald's, Shell, Seaoil...) shared by unrelated branches.
    """
    first = re.split(r"[;,/]", str(phone or ""), maxsplit=1)[0]
    digits = re.sub(r"\D", "", first)
    if digits.startswith("63"):
        digits = digits[2:]
    digits = digits.lstrip("0")
    if len(digits) < 7 or digits.startswith("2"):
        return ""
    return digits
