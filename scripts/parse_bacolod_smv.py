#!/usr/bin/env python3
"""Parse Bacolod City's proposed 2028 Schedule of Market Values (SMV) PDFs into JSON.

Input : data/sources/bacolod-smv-2028/*.pdf  (the city's General Revision 2028 proposal; untrusted PDFs, read with
        pdftotext only), plus config/bacolod_smv_overrides.json for rows the layout parser cannot read.
Output: public/data/bacolod/smv_2028.json    every schedule (sub-class table, urban street rows, residential
                                              subdivisions, agricultural, buildings, accessories, condominiums,
                                              cemeteries, BANOCEH)
        public/data/bacolod/barangay_smv.json per-barangay medians that feed the lens indicators

Status is "proposed": these values are not adopted yet. Run with `uv run python -I scripts/parse_bacolod_smv.py`.
The script exits non-zero when a self-check fails (e.g. a street row's 2028 value does not match its sub-class).
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import subprocess
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from names import barangay_key, best_match  # noqa: E402
from place import add_place_argument  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[1]
PDF_DIR = REPO_ROOT / "data" / "sources" / "bacolod-smv-2028"
OVERRIDES = REPO_ROOT / "config" / "bacolod_smv_overrides.json"
OUT_DIR = REPO_ROOT / "public" / "data" / "bacolod"
SOURCE_PAGE = "https://bacolodcity.gov.ph/bacolod-city-proposed-schedule-of-market-values-for-real-properties-2028/"

FILES = {
    "subclass": "SMV-SUB-CLASS-2028.pdf",
    "urban": "SMV-URBAN-2028-BACOLOD-CITY.pdf",
    "subdivisions": "SMV-RES-SUBD-2028-BACOLOD-CITY.pdf",
    "agri": "SMV-AGRI-2028-BACOLOD-CITY.pdf",
    "buildings": "SMV-BUILDING-2028-BACOLOD-CITY.pdf",
    "accessories": "SMV-ADDITIONAL-BLDG-COST-BACOLOD-CITY.pdf",
    "condos": "SMV-CONDO-2028-BACOLOD-CITY.pdf",
    "cemeteries": "SMV-CEMETERY-2028-BACOLOD-CITY.pdf",
    "banoceh": "SMV-BANOCEH-2028.pdf",
}


# ---------------------------------------------------------------- helpers
def pdf_text(path: Path) -> str:
    """Layout-preserving text of a PDF (pdftotext, poppler)."""
    return subprocess.run(["pdftotext", "-layout", str(path), "-"], capture_output=True, text=True, check=True).stdout.replace("\f", "\n")


def num(s: str | None) -> float | None:
    """'1,500' -> 1500.0; '17,800.00' -> 17800.0; 'NA' / '-' / '' -> None."""
    if s is None:
        return None
    t = s.strip().replace(",", "").rstrip("%")
    if not t or t.upper() in {"NA", "N/A", "-", "NEW"}:
        return None
    try:
        return float(t)
    except ValueError:
        return None


def integer(v: float | None) -> int | float | None:
    return None if v is None else int(v) if float(v).is_integer() else v


def apply_line_fixes(text: str, overrides: dict[str, Any], section: str) -> str:
    """Overrides can rewrite a source line the layout parser cannot read: {"section", "find", "replace"}."""
    for fix in overrides.get("line_fixes", []):
        if fix.get("section") == section:
            if fix["find"] not in text:
                raise SystemExit(f"Override for {section} no longer matches the source text: {fix['find']!r}")
            text = text.replace(fix["find"], fix["replace"])
    return text


def load_boundary_names() -> list[str]:
    data = json.loads((OUT_DIR / "boundaries.geojson").read_text(encoding="utf-8"))
    return [f["properties"]["name"] for f in data["features"] if f["properties"].get("level") != "city"]


class BarangayMatcher:
    """SMV barangay spellings -> boundary names ('SINGCANG AIRPORT' -> 'Singcang-Airport', '39' -> 'Barangay 39')."""

    def __init__(self, names: list[str], aliases: dict[str, str]):
        self.by_key = {barangay_key(n): n for n in names}
        self.aliases = {barangay_key(k): v for k, v in aliases.items()}
        self.misses: set[str] = set()

    def number(self, n: int) -> str | None:
        name = self.by_key.get(f"barangay {n}")
        if name is None:
            self.misses.add(f"Barangay {n}")
        return name

    def lookup(self, raw: str) -> str | None:
        """Boundary name for a spelling, or None (nothing recorded)."""
        key = barangay_key(raw)
        if key in self.aliases:
            return self.aliases[key]
        hit = best_match(key, set(self.by_key))
        return self.by_key[hit] if hit else None

    def name(self, raw: str) -> str | None:
        found = self.lookup(raw)
        if found is None:
            self.misses.add(raw)
        return found


def normalize_street(name: str) -> str:
    from estimate_building_zonal_values import normalize_street as ns

    return ns(name)


# ---------------------------------------------------------------- sub-class table
def parse_subclass(text: str) -> dict[str, Any]:
    res: dict[str, float | None] = {}
    com: dict[str, dict[str, Any]] = {}
    ind: dict[str, float | None] = {}
    section = ""
    for line in text.splitlines():
        up = line.strip().upper()
        if up in {"RESIDENTIAL", "COMMERCIAL", "INDUSTRIAL"}:
            section = up
            continue
        m = re.match(r"^\s*(\d{1,2})(?:\s+(.*))?$", line)
        if not m or not section:
            continue
        n, rest = m.group(1), (m.group(2) or "").split()
        if section == "COMMERCIAL" and len(rest) >= 3:
            com[f"C-{n}"] = {"smv2028": integer(num(rest[0])), "smv2017": integer(num(rest[1])), "change": rest[2]}
        elif section == "RESIDENTIAL":
            res[n] = integer(num(rest[0])) if rest else None
        elif section == "INDUSTRIAL":
            ind[n] = integer(num(rest[0])) if rest else None
    return {"residential": res, "commercial": com, "industrial": ind}


# ---------------------------------------------------------------- urban streets
URBAN_ROW = re.compile(r"^(?P<left>.*?\S)\s+(?P<v17>\d[\d,]*|na|NA|N/A)\s+(?P<sub>C-\d{1,2})\s+(?P<v28>\d[\d,]*)\s*$")
BRGY_LIST = re.compile(r"\s{2,}(?P<b>\d{1,2}(?:\s*[,.]\s*\d{1,2})*)\s*$")
NAMED_HEADER = re.compile(r"^(?P<n>[A-Z][A-Z .'\-]{2,}?)\s+-\s*$")


def parse_urban(text: str, matcher: BarangayMatcher, overrides: dict[str, Any]) -> tuple[list[dict[str, Any]], list[str]]:
    text = apply_line_fixes(text, overrides, "urban")
    rows: list[dict[str, Any]] = []
    skipped: list[str] = []
    named = False  # after 'RECLAMATION AREA 62' the schedule switches to one block per barangay name
    zone: str | None = None
    street = ""
    for raw in text.splitlines():
        line = raw.rstrip()
        s = line.strip()
        if not s or s == "-" or re.match(r"^\d{1,2}(\s+na)?\s+-$", s):
            continue  # blank, a dash, or a barangay number / 'na' left over from a row with no value
        if re.match(r"^RECLAMATION AREA\s+62$", s):
            named, zone, street = True, "Reclamation Area", ""
            continue
        mh = NAMED_HEADER.match(s) if named else None
        if mh:
            zone, street = mh.group("n").strip(), ""
            continue
        m = URBAN_ROW.match(line)
        if not m:
            if not s.startswith(("BACOLOD", "PROPOSED", "URBAN", "Location", "Classification", "Proposed", "2028", "SMV", "Sub", "(")) and re.search(r"\d", s):
                skipped.append(s)
            continue
        left = m.group("left")
        brgys: list[str] = []
        raw_brgy = ""
        if not named:
            mb = BRGY_LIST.search(left)
            if mb:
                raw_brgy = mb.group("b")
                left = left[: mb.start()]
                for n in re.split(r"\s*[,.]\s*", raw_brgy):
                    name = matcher.number(int(n)) if n else None
                    if name and name not in brgys:
                        brgys.append(name)
        elif zone and zone != "Reclamation Area":
            name = matcher.name(zone)
            brgys = [name] if name else []
        continuation = line.startswith(" " * 6)
        parts = re.split(r"\s{2,}", left.strip(), maxsplit=1)
        if continuation:
            from_to = left.strip()
        else:
            street = parts[0]
            from_to = parts[1] if len(parts) > 1 else ""
        rows.append(
            {
                "street": street,
                "from_to": from_to,
                "barangays": brgys,
                "barangays_raw": raw_brgy or (zone or ""),
                "zone": zone if named else None,
                "smv2017": integer(num(m.group("v17"))),
                "subclass": m.group("sub"),
                "smv2028": integer(num(m.group("v28"))),
            }
        )
    for r in rows:
        r["street_key"] = normalize_street(r["street"])
    return rows, skipped


# ---------------------------------------------------------------- residential subdivisions
SUBD_ROW = re.compile(r"^(?P<name>[A-Za-z0-9….,&()'/ \-]*?\S)\s+(?P<v17>\d[\d,]*)\s+(?P<v28>\d[\d,]*)\s*$")
SUBD_HEADER = re.compile(r"^\s*(?P<n>[A-Z][A-Z .,'\-0-9]{2,}?)(?:\s+-)?\s*$")


def parse_subdivisions(text: str, matcher: BarangayMatcher, overrides: dict[str, Any]) -> tuple[list[dict[str, Any]], list[str]]:
    """Residential subdivisions per barangay. A line that is only a barangay name starts that barangay's block;
    a subdivision with '-' for its values is listed in meta.no_value instead."""
    ignore = set(overrides.get("subdivision_ignore", []))
    rows: list[dict[str, Any]] = []
    skipped: list[str] = []
    zone: str | None = None
    brgy: str | None = None
    for line in text.splitlines():
        s = re.sub(r"\s+", " ", line.strip())
        if not s or s == "-" or s in ignore or s.startswith(("BACOLOD CITY", "2017 SMV", "SUBDIVISON", "NAME OF SUBDIVISION")):
            continue
        m = SUBD_ROW.match(line.strip())
        if m and not re.match(r"^\d", m.group("name")):
            rows.append(
                {
                    "name": re.sub(r"\s+", " ", m.group("name")).strip(),
                    "zone": zone,
                    "barangays": [brgy] if brgy else [],
                    "smv2017": integer(num(m.group("v17"))),
                    "smv2028": integer(num(m.group("v28"))),
                }
            )
            continue
        title = re.sub(r"\s+-$", "", s)
        m39 = re.search(r"^POBLACION,\s*BRGY\.?\s*(\d+)$", title)
        found = matcher.number(int(m39.group(1))) if m39 else matcher.lookup(title) if re.match(r"^[A-Z][A-Z .'\-]+$", title) else None
        if found:
            zone, brgy = title, found
            continue
        if s.endswith(" -"):
            continue  # a subdivision listed without values
        skipped.append(s)
    for extra in overrides.get("subdivision_rows", []):
        rows.append({**extra, "barangays": [matcher.name(b) for b in extra["barangays"]]})
    return rows, skipped


# ---------------------------------------------------------------- agricultural
AGRI_ROW = re.compile(r"^(?P<cls>\S.*?)?\s{2,}(?P<sub>1st|2nd|3rd|4th|5th)\s+(?P<v17>[\d,.]+|NA)\s+(?P<v28>[\d,.]+)\s*$")


def parse_agri(text: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    cls = ""
    for line in text.splitlines():
        m = AGRI_ROW.match(line)
        if not m:
            note = re.match(r"^\s*\((.+)\)\s*$", line)
            if note and out:
                for r in out:
                    if r["class"] == cls:
                        r["note"] = note.group(1)
            continue
        if m.group("cls"):
            cls = m.group("cls").strip()
        out.append({"class": cls, "subclass": m.group("sub"), "smv2017": integer(num(m.group("v17"))), "smv2028": integer(num(m.group("v28")))})
    return out


# ---------------------------------------------------------------- buildings (matrix, three blocks)
BUILDING_ROWS = ["V-A", "V-B", "V-C", "IV-A", "IV-B", "IV-C", "III-A", "III-B", "III-C", "II-A", "II-B", "II-C", "I-A", "I-B"]
BUILDING_TYPES = [
    [
        ("1", "Single-detached, one-family dwelling"),
        ("2-3", "Duplex (2) / single attached (3)"),
        ("4", "Row house or accessoria"),
        ("5-6-7", "Hotels (5), hospitals (6), office buildings (7)"),
    ],
    [
        ("8", "Garage, quarters, laundry, guard house"),
        ("9", "School buildings"),
        ("10-11", "Apartments (10), boarding house (11), lodging house and motels"),
        ("12", "Factory, warehouse, storage, industrial building, supermarket, home depot"),
        ("13", "Store, office, retail stores, service shop, restaurant"),
        ("14", "Gym, coliseum, convention centre, stadiums, cockpit"),
    ],
    [
        ("15", "Public market, saw mill or lumber shed"),
        ("16", "Gasoline station / refilling canopy"),
        ("17", "Recreation, bowling lanes, club house"),
        ("18", "Pig or swine house"),
        ("19", "Poultry house"),
        ("20", "Shopping mall"),
        ("21", "Theater, churches and assembly house"),
    ],
]


def parse_buildings(text: str) -> list[dict[str, Any]]:
    """Base unit construction cost per m² by building type and sub-class.

    Each value is placed in its column by the right edge of the number (bottom rows leave columns blank), using
    the first row that has every column of the block as the guide.
    """
    blocks: list[list[list[tuple[str, int]]]] = []
    current: list[list[tuple[str, int]]] | None = None
    for line in text.splitlines():
        if re.search(r"Single-Detached|Garage,|Public Market", line):
            current = []
            blocks.append(current)
            continue
        cells = [(m.group(0), m.end()) for m in re.finditer(r"\d[\d,]{2,}", line)]
        if current is not None and cells and not re.search(r"[A-Za-z]{4,}", line.replace("V-", "").replace("I-", "")):
            current.append(cells)
        elif current is not None and cells and re.match(r"^\s*(V|IV|III|II|I)-[ABC]\s", line):
            current.append(cells)
    if len(blocks) != 3:
        raise SystemExit(f"Building schedule: expected 3 blocks, found {len(blocks)}")
    out: list[dict[str, Any]] = []
    for types, rows in zip(BUILDING_TYPES, blocks):
        ncol = len(types)
        full = next((r for r in rows if len(r) == ncol), None)
        if full is None:
            raise SystemExit("Building schedule: no complete row to anchor the columns")
        anchors = [end for _, end in full]
        for idx, cells in enumerate(rows):
            if idx >= len(BUILDING_ROWS):
                break
            for text_value, end in cells:
                col = min(range(ncol), key=lambda c: abs(anchors[c] - end))
                if abs(anchors[col] - end) > 6:
                    raise SystemExit(f"Building schedule: cannot place {text_value} at column {end}")
                code, label = types[col]
                out.append({"type_code": code, "type": label, "subclass": BUILDING_ROWS[idx], "cost_per_m2": integer(num(text_value))})
    return out


# ---------------------------------------------------------------- accessories
ACC_VALUE = re.compile(r"(?P<v>\d[\d,]*(?:\.\d+)?%?)(?P<unit>\s+per\s+[\w.]+)?\s*$")


ACC_UNITS = {"unit": "per unit", "sqm.": "per m2", "cu.m.": "per m3"}
BASE_PLUS = "Base Unit Cost plus additional for finishing of materials used"


def parse_accessories(text: str) -> list[dict[str, Any]]:
    """Add-ons and deductions to the base building cost: per m², per unit, per m³ or a % of the base cost."""
    out: list[dict[str, Any]] = []
    group = ""
    pending = ""
    group_unit: dict[str, str] = {}
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith(("SMV GENERAL", "ADDITION/DEDUCTION OF BUILDING ACCESSORY", "CLASS")):
            continue
        mg = re.match(r"^(\d+)\s+([A-Z][A-Z \-/,&]+)$", s)
        if mg:
            group, pending = mg.group(2).strip().title(), ""
            continue
        if s == "ADDITION/DEDUCTION OF BUILDING ACCESSORIES":
            group = ""
            continue
        mv = ACC_VALUE.search(s)
        if not mv:
            if re.match(r"^[A-Z][A-Z /\-]+$", s) and "  " not in s:
                group, pending = s.title(), ""  # DECKS, TERRACE, BASEMENT: a heading with rows below
            elif s.startswith("ROOF"):
                group, pending = "Roof (other than galvanized iron)", ""
            else:
                pending = (pending + " " + s).strip()
            continue
        body = s[: mv.start()].strip()
        lead = pending
        pending = ""
        value = mv.group("v")
        if BASE_PLUS in body:
            label = body.replace(BASE_PLUS, "").strip()
            if label.isupper():  # CARPORTS, MEZZANINE, BALCONY, ENTRY PORCH: their own heading
                row_group, desc = label.title(), BASE_PLUS
            else:
                row_group, desc = group, f"{label}: {BASE_PLUS}" if label else BASE_PLUS
            out.append({"group": row_group, "code": "", "description": desc[0].upper() + desc[1:], "value": integer(num(value)), "unit": "percent of base cost"})
            continue
        mc = re.match(r"^(?P<code>[A-Za-z0-9]{1,2})\s{2,}(?P<desc>.+)$", body) or re.match(r"^(?P<code>\d|[A-Z])\s+(?P<desc>[A-Za-z].+)$", body)
        code, desc = (mc.group("code"), mc.group("desc").strip()) if mc else ("", re.sub(r"\s{2,}", " ", body))
        if lead:
            desc = f"{lead} {desc}"
        raw_unit = (mv.group("unit") or "").replace("per", "").strip()
        if raw_unit:
            group_unit[group] = ACC_UNITS.get(raw_unit, raw_unit)  # the unit is printed on a group's first row only
        out.append(
            {
                "group": group,
                "code": code,
                "description": re.sub(r"\s{2,}", " ", desc),
                "value": integer(num(value)),
                "unit": "percent of base cost" if value.endswith("%") else group_unit.get(group, "per m2"),
            }
        )
    return out


# ---------------------------------------------------------------- BANOCEH
def parse_banoceh(text: str) -> list[dict[str, Any]]:
    out = []
    for line in text.splitlines():
        m = re.match(r"^(BANOCEH \([^)]*\))\s+(.+?)\s{2,}([A-Z .]+?)\s{2,}(C-\d+)\s+(\S+)\s+(\S+)\s+([\d,.]+)\s*$", line.strip())
        if m:
            out.append(
                {
                    "street": m.group(1),
                    "from_to": m.group(2).strip(),
                    "barangay": m.group(3).strip().title(),
                    "subclass": m.group(4),
                    "smv2017": integer(num(m.group(5))),
                    "bir2023": integer(num(m.group(6))),
                    "smv2028": integer(num(m.group(7))),
                }
            )
    return out


# ---------------------------------------------------------------- condominiums and cemeteries
CONDO_ROW = re.compile(r"^(?P<dev>\S.*?)?\s{2,}(?P<unit>[A-Za-z0-9 /.\-]*?)\s+(?P<area>\d+\.\d)\s+(?P<price>\d[\d,]*)\s+(?P<smv>\d[\d,]*)\s*$")
MEGA_ROW = re.compile(r"^(?P<unit>STUDIO|\d BEDROOM)\s+(?P<area>\d+\.\d)\s+(?P<v1>\d[\d,]*)(?:\s+(?P<v2>\d[\d,]*))?\s*$")


def parse_condos(text: str, overrides: dict[str, Any]) -> list[dict[str, Any]]:
    """Condominium units: developer, project, floor area, selling price and SMV per m².

    The Megaworld block's 'SMV per sqm' column is printed one row too low in the source, so each unit's own value is
    the first number after its floor area (the value on its own row), and no selling price is given for it.
    """
    projects = overrides.get("condo_projects", {})
    out: list[dict[str, Any]] = []
    developer, project = "", ""
    mega = False
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith(("BACOLOD CITY", "SMV FOR", "Developer", "Floor", "area", "Sqm")):
            continue
        if s == "MEGAWORLD":
            developer, project, mega = "MEGAWORLD", "", True
            continue
        if mega:
            mm = MEGA_ROW.match(s)
            if mm:
                out.append({"developer": developer, "project": project, "unit": mm.group("unit").title(), "floor_area_m2": float(mm.group("area")), "selling_price": None, "smv_per_m2": integer(num(mm.group("v1")))})
            else:
                mp = re.match(r"^([A-Z0-9 &]+?)\s*:(?:\s+[\d,]+)?$", s)  # 'TWO REGIS :  278,182' (the number is the shifted column)
                if mp:
                    project = mp.group(1).strip().title()
            continue
        m = CONDO_ROW.match(line)
        if m:
            if m.group("dev"):
                developer, project = m.group("dev").strip(), ""
            out.append(
                {
                    "developer": developer,
                    "project": project,
                    "unit": m.group("unit").strip() or "(not stated)",
                    "floor_area_m2": float(m.group("area")),
                    "selling_price": integer(num(m.group("price"))),
                    "smv_per_m2": integer(num(m.group("smv"))),
                }
            )
        elif not re.search(r"\d{3}", s):
            if s in projects:
                developer, project = projects[s], s
            else:
                developer, project = s, ""
    for row in out:
        if row["developer"] in projects:  # a project heading read as a developer
            row["project"], row["developer"] = row["developer"], projects[row["developer"]]
    return out


WORD = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)</word>')
CEM_COL_2017 = (360, 385)  # right edge of the "2017 market value" column, in PDF points
CEM_COL_2028 = (440, 480)


def pdf_words(path: Path) -> list[list[tuple[float, float, str]]]:
    """Per page, the words as (xMin, xMax, text) lines grouped by baseline, from pdftotext -bbox."""
    html = subprocess.run(["pdftotext", "-bbox", str(path), "-"], capture_output=True, text=True, check=True).stdout
    pages = []
    for page in html.split("<page ")[1:]:
        words = [(float(x0), float(y0), float(x1), t) for x0, y0, x1, t in WORD.findall(page)]
        lines: list[list[tuple[float, float, str]]] = []
        for x0, y0, x1, t in sorted(words, key=lambda w: (round(w[1]), w[0])):
            if lines and abs(lines[-1][0][2] - y0) < 3:  # same baseline
                lines[-1].append((x0, x1, y0, t))  # type: ignore[arg-type]
            else:
                lines.append([(x0, x1, y0, t)])  # type: ignore[arg-type]
        pages.append([[(w[0], w[1], w[3]) for w in sorted(line)] for line in lines])  # type: ignore[index]
    return pages


def parse_cemeteries(path: Path, overrides: dict[str, Any]) -> tuple[list[dict[str, Any]], list[str]]:
    """Memorial park prices per m², read by column position (the sheet has two value columns and free-text labels)."""
    parks = {re.sub(r"\s+", " ", p).upper() for p in overrides.get("cemetery_parks", [])}
    label_fixes = overrides.get("cemetery_label_fixes", {})
    out: list[dict[str, Any]] = []
    notes: list[str] = []
    park = category = ""
    pending: list[str] = []
    cat_size: str | None = None
    for page in pdf_words(path):
        for line in page:
            texts = [(x0, x1, t) for x0, x1, t in line]
            label_words = [t for x0, x1, t in texts if x1 < CEM_COL_2017[0] - 40 or not re.match(r"^[\d,.]+$", t)]
            nums = [(x1, t) for x0, x1, t in texts if re.match(r"^[\d,.]+$", t) and x1 > 280]
            label = re.sub(r"\s+", " ", " ".join(label_words)).strip()
            if label.upper() in {"BACOLOD CITY", "SMV CEMETERY 2028"} or label.startswith(("Name of Memorial", "2017 Market", "per square", "2028 Market", "per sqm")) or label == "Market Value Market Value":
                continue
            if label.upper() in parks:
                park, category, pending, cat_size = label.upper().title().replace("Mem Park", "Memorial Park"), "", [], None
                continue
            v17 = v28 = None
            other: list[str] = []
            for x1, t in nums:
                value = num(t.replace(".", "", t.count(".") - 1) if t.count(".") > 1 else t)
                if CEM_COL_2017[0] <= x1 <= CEM_COL_2017[1]:
                    v17 = value
                elif CEM_COL_2028[0] <= x1 <= CEM_COL_2028[1]:
                    v28 = value
                else:
                    other.append(t)
            label = label.replace("N/A", "").replace("SINGLE TIERED DOUBLE TIERED", "").strip()
            label = label_fixes.get(label, label)
            stray = re.search(r"\s+(\d{2,3},\d{3})$", label)  # a figure printed outside the value columns
            if stray:
                other.append(stray.group(1))
                label = label[: stray.start()]
            msize = re.search(r"\s*\b(\d+(?:\.\d+)?)\s*sqm\b", label)
            size = f"{msize.group(1)} sqm" if msize else None
            if msize:
                label = (label[: msize.start()] + label[msize.end():]).replace("DIMENSION", "").strip()
            left = x_left(texts) < 60
            if v17 is None and v28 is None:
                if left or (other and size):
                    category, pending, cat_size = label, [], size
                elif label:
                    pending.append(label)
                continue
            full = " ".join([*pending, label]).strip()
            pending = []
            if full.lower() == "corner" and out:
                full = re.sub(r"\s+Drive$", "", out[-1]["item"], flags=re.I) + " corner"
            full = label_fixes.get(full, full)
            if left:  # a left-aligned label with values is a lot type itself ('Lawn Lots 11,000 28,751')
                category, cat_size, full = label, size, ""
            row = {"park": park, "category": category, "item": full, "size": size or (cat_size if left else None), "smv2017": integer(v17), "smv2028": integer(v28)}
            other = [t for t in other if not (size and t in size)]
            if other:
                row["other_numbers"] = other
                notes.append(f"{park} / {category} / {full}: numbers outside the value columns {other}")
            out.append(row)
    return out, notes


def x_left(texts: list[tuple[float, float, str]]) -> float:
    return min(x0 for x0, _, _ in texts)


# ---------------------------------------------------------------- aggregates and checks
def median(values: list[float]) -> float | None:
    return statistics.median(values) if values else None


def barangay_aggregates(urban: list[dict[str, Any]], subd: list[dict[str, Any]], names: list[str]) -> dict[str, Any]:
    com_rows: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in urban:
        for b in r["barangays"]:
            com_rows[b].append(r)
    sub_rows: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in subd:
        for b in r["barangays"]:
            sub_rows[b].append(r)

    def block(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
        v28 = [r["smv2028"] for r in rows if r["smv2028"]]
        if not v28:
            return None
        v17 = [r["smv2017"] for r in rows if r["smv2017"]]
        change = [(r["smv2028"] / r["smv2017"] - 1) * 100 for r in rows if r["smv2017"] and r["smv2028"]]
        return {
            "n": len(v28),
            "min2028": min(v28),
            "median2028": round(median(v28)),
            "max2028": max(v28),
            "median2017": round(median(v17)) if v17 else None,
            "change_pct": round(median(change), 1) if change else None,
            # the values themselves, so an LGU or province can take a median over several barangays' rows
            "v28": v28,
            "v17": v17,
            "chg": [round(c, 1) for c in change],
        }

    out = {}
    for name in names:
        com, sd = block(com_rows.get(name, [])), block(sub_rows.get(name, []))
        if com or sd:
            sub_class: dict[str, int] = defaultdict(int)
            for r in com_rows.get(name, []):
                sub_class[r["subclass"]] += 1
            out[name] = {"com": com, "subd": sd, "by_subclass": dict(sub_class)}
    return out


def check_urban(rows: list[dict[str, Any]], subclass: dict[str, Any]) -> list[str]:
    problems = []
    table = {k: v["smv2028"] for k, v in subclass["commercial"].items()}
    for r in rows:
        if table.get(r["subclass"]) != r["smv2028"]:
            problems.append(f"{r['street']} / {r['from_to']}: {r['subclass']} is {table.get(r['subclass'])}, row says {r['smv2028']}")
        if r["zone"] is None and not r["barangays"] and r["barangays_raw"]:
            problems.append(f"{r['street']}: barangay '{r['barangays_raw']}' not matched")
    return problems


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    add_place_argument(ap)
    ap.add_argument("--out-dir", type=Path, default=OUT_DIR)
    args = ap.parse_args()
    if args.place not in (None, "bacolod"):
        raise SystemExit("The 2028 SMV is Bacolod City's schedule; run this with --place bacolod")
    overrides = json.loads(OVERRIDES.read_text(encoding="utf-8")) if OVERRIDES.exists() else {}
    texts = {k: pdf_text(PDF_DIR / f) for k, f in FILES.items()}
    names = load_boundary_names()
    matcher = BarangayMatcher(names, overrides.get("barangay_aliases", {}))

    subclass = parse_subclass(texts["subclass"])
    urban, urban_skipped = parse_urban(texts["urban"], matcher, overrides)
    subd, subd_skipped = parse_subdivisions(texts["subdivisions"], matcher, overrides)
    agri = parse_agri(texts["agri"])
    buildings = parse_buildings(texts["buildings"])
    accessories = parse_accessories(texts["accessories"])
    condos = parse_condos(texts["condos"], overrides)
    cemeteries, cemetery_notes = parse_cemeteries(PDF_DIR / FILES["cemeteries"], overrides)
    banoceh = parse_banoceh(texts["banoceh"])

    problems = check_urban(urban, subclass)
    for note in cemetery_notes:
        print("  NOTE:", note)
    problems += [f"unparsed urban line: {s}" for s in urban_skipped]
    problems += [f"unparsed subdivision line: {s}" for s in subd_skipped]
    problems += [f"barangay not matched: {m}" for m in sorted(matcher.misses)]
    for r in subd:
        if r["smv2017"] and abs(r["smv2028"] / r["smv2017"] - 1.6) > 0.02:
            problems.append(f"subdivision {r['name']}: 2028 is {r['smv2028'] / r['smv2017']:.2f} x 2017 (expected 1.6)")
    if len(buildings) < 100:
        problems.append(f"building matrix has only {len(buildings)} values")

    counts = {
        "urban": len(urban), "subdivisions": len(subd), "agri": len(agri), "buildings": len(buildings),
        "accessories": len(accessories), "condos": len(condos), "cemeteries": len(cemeteries), "banoceh": len(banoceh),
    }
    meta = {
        "source": "Bacolod City, proposed Schedule of Market Values for Real Properties, General Revision 2028",
        "source_url": SOURCE_PAGE,
        "status": "proposed",
        "note": "Proposed values, not yet adopted. BIR zonal values are a separate schedule.",
        "downloaded": "2026-12-09",
        "generated": date.today().isoformat(),
        "files": FILES,
        "counts": counts,
        "agri_unit": "PHP per hectare (assumed: the source does not state the unit)",
        "not_published": [
            "Residential sub-class 5 has no value in the source.",
            "Industrial sub-class 4 has no value in the source.",
        ],
        "corrections": overrides.get("line_fixes", []),
    }
    smv = {
        "meta": meta, "subclass": subclass, "urban": urban, "subdivisions": subd, "agri": agri, "buildings": buildings,
        "accessories": accessories, "condos": condos, "cemeteries": cemeteries, "banoceh": banoceh,
    }
    args.out_dir.mkdir(parents=True, exist_ok=True)
    (args.out_dir / "smv_2028.json").write_text(json.dumps(smv, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    agg = {
        "source": meta["source"], "status": "proposed", "unit": "PHP per square metre",
        "barangays": barangay_aggregates(urban, subd, names),
    }
    (args.out_dir / "barangay_smv.json").write_text(json.dumps(agg, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"Parsed {counts}; {len(agg['barangays'])} barangays with SMV rows; {len(problems)} problems")
    for p in problems:
        print("  PROBLEM:", p)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
