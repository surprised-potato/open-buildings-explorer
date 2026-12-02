#!/usr/bin/env python3
"""Parse NOSEPT 2022 Tables 5.3a / 5.3b (PSA business register, Negros Occidental, 2021) into a small JSON.

Input : data/sources/nosept-2022/15-Chapter-05-Tables-Establishment-Characteristics-Tables.pdf
        (untrusted PDF; read with pdftotext only)
Output: config/employment_nosept_2021.json
  - province_industry_jobs: total employment per industry section (Table 5.3a, MSMEs and larger, registered
    establishments only; agriculture is badly undercounted because farms are rarely registered establishments)
  - lgu_jobs: total registered-establishment employment per city/municipality (Table 5.3b; Bacolod is absent)

Run with `uv run python -I scripts/parse_nosept_employment.py`.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PDF = (REPO_ROOT / "data" / "sources" / "nosept-2022"
               / "15-Chapter-05-Tables-Establishment-Characteristics-Tables.pdf")
DEFAULT_OUT = REPO_ROOT / "config" / "employment_nosept_2021.json"

# Table 5.3a section label (as printed, wrapped lines joined) -> short key.
SECTIONS = [
    ("Agriculture, Forestry, and Fishing", "agriculture"),
    ("Mining and Quarrying", "mining"),
    ("Manufacturing", "manufacturing"),
    ("Electricity, Gas, Steam, and Air Conditioning Supply", "utilities"),
    ("Water Supply; Sewerage, Waste Management and Remediation Activities", "water_waste"),
    ("Construction", "construction"),
    ("Wholesale and Retail Trade; Repair of Motor Vehicles and Motorcycles", "trade"),
    ("Transport and Storage", "transport"),
    ("Accommodation and Food Service Activities", "food_lodging"),
    ("Information and Communication", "information"),
    ("Fianancial and Insurance Activities", "finance"),  # sic, as printed
    ("Real Estate Activities", "real_estate"),
    ("Professional, Scientific and Technical Activities", "professional"),
    ("Administrative and Support Service Activities", "admin_support"),
    ("Education", "education"),
    ("Human Health and Social Work Activities", "health"),
    ("Arts, Entertainment, and Recreation", "arts"),
    ("Orther Service Activities", "other_services"),  # sic
]

# PSA LFS 2024P employed persons (thousands, male + female), from the October 2026 NIR Quickstat
# (rssonir.psa.gov.ph). Negros Occidental excludes Bacolod City (a separate HUC row in the release).
LFS_EMPLOYED_2024P_THOUSANDS = {
    "source": "PSA NIR Quickstat October 2026, Number of Employed by Sex and Province: 2024P (preliminary)",
    "negros_occidental_excl_bacolod": {"male": 673, "female": 404, "total": 1077},
    "bacolod_city": {"male": 146, "female": 131, "total": 277},
}

NUM = r"-|\d[\d,]*"


def pdf_text(pdf: Path) -> str:
    return subprocess.run(["pdftotext", "-layout", str(pdf), "-"], check=True, capture_output=True, text=True).stdout


def to_int(tok: str) -> int:
    return 0 if tok == "-" else int(tok.replace(",", ""))


def table_block(text: str, start: str, end: str) -> list[str]:
    a = text.index(start)
    b = text.index(end, a + len(start))
    return text[a:b].splitlines()


def parse_numbers(line: str) -> list[int] | None:
    toks = re.findall(rf"(?<![\w,])({NUM})(?![\w,])", line)
    return [to_int(t) for t in toks] if len(toks) >= 10 else None


def parse_province(text: str) -> dict[str, int]:
    block = table_block(text, "Table 5.3a", "Table 5.3b")
    # Rows are label (may wrap onto the previous line) followed by 10 numbers: 5 establishments, 5 employment.
    out: dict[str, int] = {}
    pending = ""
    for line in block:
        nums = parse_numbers(line)
        label_part = re.split(rf"\s{{2,}}(?={NUM})", line.strip(), maxsplit=1)[0] if nums else line.strip()
        if nums is None:
            if label_part and not label_part.startswith(("Source", "Negros", "Industry", "Number", "Table", "Medium", "Large", "Total")):
                pending = (pending + " " + label_part).strip()
            continue
        label = (pending + " " + label_part).strip() if pending else label_part
        pending = ""
        norm = re.sub(r"\s+", " ", label)
        key = next((k for lab, k in SECTIONS if lab in norm), None)
        if key is not None and key not in out:
            out[key] = nums[5]  # total employment
    return out


def parse_lgus(text: str) -> dict[str, int]:
    block = table_block(text, "Table 5.3b", "Table 5.4a")
    out: dict[str, int] = {}
    for line in block:
        m = re.match(rf"^\s*([A-Za-z][A-Za-z .\-'()ñÑ]+?)\s{{2,}}((?:{NUM})(?:\s+(?:{NUM})){{9}})\s*$", line)
        if not m:
            continue
        nums = [to_int(t) for t in m.group(2).split()]
        out[m.group(1).strip()] = nums[5]
    return out


def main() -> int:
    text = pdf_text(DEFAULT_PDF)
    province = parse_province(text)
    lgus = parse_lgus(text)
    missing = [k for _, k in SECTIONS if k not in province]
    if missing or len(lgus) != 31:
        print(f"parse problem: missing sections {missing}, LGU rows {len(lgus)} (expected 31)", file=sys.stderr)
        return 1
    payload = {
        "source": "NOSEPT 2022 Tables 5.3a/5.3b (PSA business register, Negros Occidental, 2021)",
        "note": "Registered establishments only; agriculture, fishing and informal work are undercounted. "
                "Bacolod City is not in Table 5.3b.",
        "lfs_employed_2024p_thousands": LFS_EMPLOYED_2024P_THOUSANDS,
        "province_industry_jobs": province,
        "lgu_jobs": lgus,
    }
    DEFAULT_OUT.parent.mkdir(parents=True, exist_ok=True)
    DEFAULT_OUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {DEFAULT_OUT}: {len(province)} sections (sum {sum(province.values()):,}), "
          f"{len(lgus)} LGUs (sum {sum(lgus.values()):,})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
