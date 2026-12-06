#!/usr/bin/env python3
"""Parse NOSEPT 2022 Table 12.8 (inventory of national and provincial bridges by LGU, 2021) into a small JSON.

Input : data/sources/nosept-2022/Chapter-12-Tables-Transportation-Communication-2022.pdf
        (untrusted PDF; read with pdftotext only)
Output: config/nosept_bridges_2021.json, keyed by LGU slug:
  national          number of national bridges (DPWH)
  national_m        their total length in linear metres, and national_m_by_type (concrete, steel, bailey, ...)
  provincial_by_type  provincial bridge lengths as printed (the column is headed ln.m. but holds values
                      below 1, so it is kept as printed and not used for counts)

Bacolod City is a highly urbanised city and is not in the table (its bridges are DPWH Bacolod's); it is
listed with null values. The road inventory compares these counts with the bridges it finds on national roads.

Run: uv run python -I scripts/parse_nosept_bridges.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from extract_nosept import FILES, LGUS, NUM, lgu_slug, num, pdf_text  # noqa: E402
from place import REPO_ROOT  # noqa: E402

OUT = REPO_ROOT / "config" / "nosept_bridges_2021.json"
TYPES = ["concrete", "steel", "bailey", "overflow", "timber"]
# Column order of the table, left to right, after the LGU name.
COLUMNS = ["national", "provincial", "total", *[f"nat_{t}" for t in TYPES], "nat_total", *[f"prov_{t}" for t in TYPES], "prov_total"]
HEADER_WORDS = ["National", "Provincial", "Total", "Concrete", "Steel", "Bailey", "Overflow", "Timber", "Total",
                "Concrete", "Steel", "Bailey", "Overflow", "Timber", "Total"]
# Abbreviations this table uses that the shared LGU matcher does not know.
NAME_FIXES = {"M. Padilla": "Moises Padilla"}
ROW = re.compile(r"^\s*(\d{1,2})\s{2,}(.+?)(?:\s*/1)?\s{2,}(?=[\d.])")


def header_columns(line: str) -> list[int]:
    """Right-end character positions of the 15 column headings, in order."""
    out: list[int] = []
    at = 0
    for w in HEADER_WORDS:
        i = line.find(w, at)
        if i < 0:
            raise ValueError(f"Table 12.8 header: '{w}' not found")
        out.append(i + len(w))
        at = i + len(w)
    return out


def parse_table(text: str) -> tuple[dict[str, dict], list[str]]:
    lines = text.splitlines()
    start = next((i for i, ln in enumerate(lines) if "Inventory of National and Provincial Bridges" in ln), None)
    if start is None:
        raise ValueError("Table 12.8 not found")
    head = next(i for i in range(start, start + 6) if "Concrete" in lines[i])
    cols = header_columns(lines[head])
    rows: dict[str, dict] = {}
    problems: list[str] = []
    for ln in lines[head + 1:]:
        if ln.strip().startswith("TOTAL"):
            break
        m = ROW.match(ln)
        if not m:
            continue
        label = m.group(2).replace("/1", "").strip()
        slug = lgu_slug(NAME_FIXES.get(label, label))
        if not slug:
            problems.append(f"unknown LGU '{m.group(2).strip()}'")
            continue
        vals: dict[str, float] = {}
        for tok in NUM.finditer(ln, m.end() - 1):
            v = num(tok.group(1))
            if v is None:
                continue
            # the column whose heading ends nearest this number's right end
            k = min(range(len(cols)), key=lambda j: abs(cols[j] - tok.end()))
            if COLUMNS[k] in vals:
                problems.append(f"{slug}: two numbers in column {COLUMNS[k]}")
            vals[COLUMNS[k]] = v
        national = int(vals.get("national", vals.get("total", 0)))
        by_type = {t: vals[f"nat_{t}"] for t in TYPES if f"nat_{t}" in vals}
        nat_m = vals.get("nat_total", 0.0)
        if by_type and abs(sum(by_type.values()) - nat_m) > 0.5:
            problems.append(f"{slug}: national lengths by type sum to {sum(by_type.values()):.2f}, total {nat_m:.2f}")
        rows[slug] = {
            "national": national,
            "national_m": round(nat_m, 2),
            "national_m_by_type": by_type,
            "provincial_by_type": {t: vals[f"prov_{t}"] for t in TYPES if f"prov_{t}" in vals},
        }
    return rows, problems


def main() -> int:
    rows, problems = parse_table(pdf_text(FILES["transport"]))
    for p in problems:
        print("warning:", p, file=sys.stderr)
    out = {
        "source": "NOSEPT 2022 Table 12.8, Inventory of National and Provincial Bridges, Negros Occidental, 2021 "
                  "(Provincial Engineer's Office and DPWH I-IV)",
        "note": "Bacolod City is not in the table. Provincial lengths are kept as printed (values below 1 in a "
                "column headed ln.m.).",
        "lgus": {slug: rows.get(slug) for slug in LGUS},
    }
    OUT.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    n = sum(r["national"] for r in rows.values())
    m = sum(r["national_m"] for r in rows.values())
    print(f"Saved {OUT}: {len(rows)} LGUs, {n} national bridges, {m:,.2f} m")
    return 0


if __name__ == "__main__":
    sys.exit(main())
