#!/usr/bin/env python3
"""Extract the tables we use from the Negros Occidental Socio-Economic Profile 2022 (NOSEPT 2022) PDFs.

Input : data/sources/nosept-2022/*.pdf (download list in SOURCE_URLS.txt; Provincial Planning and Development
        Office, https://www.negros-occ.gov.ph/new-full-disclosure/ -> "NOSEPT 2022")
        public/data/<lgu>/barangay_demographics.json (PSA census population, for the cross-checks)
        config/demographics/nosept_2022_overrides.json (hand-checked values for what the PDFs lack or garble)
Output: config/demographics/nosept_2022.json

Every value keeps the table it came from. The PDFs are typeset tables; some columns are shifted or empty
(Table 1.6A's 2020 household counts are in the wrong rows, several enrolment rows don't add up), so each
table is checked and anything that fails is dropped rather than guessed:

  1.6A  households and average household size by LGU (2015 counts; 2020 household size)
  2.3C  2018 small-area poverty incidence by LGU (PSA)
  12.1-12.3  registered motor vehicles 2021 by classification, type and fuel (LTO, province only)
  12.6  road distance of each LGU from Bacolod (DPWH)
  12.9  port passengers 2018 (PPA)            12.16A  Bacolod-Silay airport passengers 2019
  13.6  households by water-supply level 2021 (PHO)   8.13A  households with basic sanitation 2021
  9.3A / 9.3B / 9.3B.1 / 9.3E  enrolment by LGU: elementary, junior high, senior high, kindergarten
  8.14  hospitals (name, LGU, government/private, level)   8.10A  bed capacity of provincial hospitals

Bacolod City is a highly urbanised city and is not in most NOSEPT tables; its values come from the overrides
file, each with a source or an explicit "assumed" flag.

Run: uv run python -I scripts/extract_nosept.py
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT  # noqa: E402

SRC = REPO_ROOT / "data" / "sources" / "nosept-2022"
OUT = REPO_ROOT / "config" / "demographics" / "nosept_2022.json"
OVERRIDES = REPO_ROOT / "config" / "demographics" / "nosept_2022_overrides.json"

FILES = {
    "pop": "Chapter-1-Tables-Population-and-Housing-2022-Part-II-FINAL.pdf",
    "income": "Chapter-2-Tables-Income-2022-Part-II.pdf",
    "transport": "Chapter-12-Tables-Transportation-Communication-2022.pdf",
    "water": "Chapter-13-Tables-Energy-Water-Resources-2022-Part-II.pdf",
    "health": "Chapter-08-Tables-Vital-Health-Nutrition-2022-Part-II.pdf",
    "education": "Chapter-09-Tables-Education-2022.pdf",
}

LGUS = {
    "bacolod": "Bacolod City", "bago": "Bago City", "binalbagan": "Binalbagan", "cadiz": "Cadiz City",
    "calatrava": "Calatrava", "candoni": "Candoni", "cauayan": "Cauayan", "enrique-b-magalona": "Enrique B. Magalona",
    "escalante": "Escalante City", "himamaylan": "Himamaylan City", "hinigaran": "Hinigaran", "hinoba-an": "Hinoba-an",
    "ilog": "Ilog", "isabela": "Isabela", "kabankalan": "Kabankalan City", "la-carlota": "La Carlota City",
    "la-castellana": "La Castellana", "manapla": "Manapla", "moises-padilla": "Moises Padilla", "murcia": "Murcia",
    "pontevedra": "Pontevedra", "pulupandan": "Pulupandan", "sagay": "Sagay City", "salvador-benedicto": "Salvador Benedicto",
    "san-carlos": "San Carlos City", "san-enrique": "San Enrique", "silay": "Silay City", "sipalay": "Sipalay City",
    "talisay": "Talisay City", "toboso": "Toboso", "valladolid": "Valladolid", "victorias": "Victorias City",
}
ALIASES = {
    "eb magalona": "enrique-b-magalona", "e b magalona": "enrique-b-magalona", "saravia": "enrique-b-magalona",
    "enrique b magalona saravia": "enrique-b-magalona",
    "s benedicto": "salvador-benedicto", "d s benedicto": "salvador-benedicto", "ds benedicto": "salvador-benedicto",
    "don salvador benedicto": "salvador-benedicto",
    "hinobaan": "hinoba-an", "hinoba an asia": "hinoba-an", "hinoba an": "hinoba-an",
    "moises padilla magallon": "moises-padilla", "victorias": "victorias",
}

NUM = re.compile(r"(?<![\w.,])(NDA|…|-|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\w,])")


def lgu_slug(name: str) -> str | None:
    s = name.lower()
    s = re.sub(r"^\s*\d+\.?\s+", "", s)
    s = re.sub(r"[().,\-]", " ", s)
    s = re.sub(r"\b(city|of|the|municipality)\b", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if s in ALIASES:
        return ALIASES[s]
    for slug, full in LGUS.items():
        f = re.sub(r"[().,\-]", " ", full.lower())
        f = re.sub(r"\b(city)\b", " ", f)
        f = re.sub(r"\s+", " ", f).strip()
        if s == f or s.replace(" ", "") == f.replace(" ", ""):
            return slug
    s2 = re.sub(r"\b(asia|magallon|saravia)\b", "", s).strip()
    return ALIASES.get(s2) or next((k for k, v in LGUS.items() if re.sub(r"\bcity\b", "", v.lower()).replace(".", "").replace("-", " ").split() == s2.split()), None)


def num(tok: str) -> float | None:
    if tok in ("NDA", "…", "-", ""):
        return None
    return float(tok.replace(",", ""))


def split_row(line: str) -> tuple[str, list[float | None]]:
    """Leading label and the numbers after it (label = text before the first number that follows 2+ spaces)."""
    m = re.search(r"\s{2,}(?=(NDA|…|-|\d))", line.strip())
    stripped = line.strip()
    if not m:
        return stripped, []
    label = stripped[: m.start()].strip()
    rest = stripped[m.start():]
    return label, [num(t) for t in NUM.findall(rest)]


def tokens_with_pos(line: str) -> list[tuple[int, float | None]]:
    """Numbers with the column (character index of their right end)."""
    out = []
    for m in NUM.finditer(line):
        if m.start() < 20:  # the LGU name column
            continue
        out.append((m.end(), num(m.group(1))))
    return out


def pdf_text(name: str) -> str:
    return subprocess.run(["pdftotext", "-layout", str(SRC / name), "-"], capture_output=True, text=True, check=True).stdout


def section(text: str, title: str) -> list[str]:
    """Lines from the line naming `title` to the next table heading."""
    lines = text.splitlines()
    pat = re.compile(r"^\s*" + re.escape(title) + r"(\s|$)")
    for i, ln in enumerate(lines):
        if pat.match(ln):
            out = []
            for ln2 in lines[i + 1:]:
                if re.match(r"^\s*Table \d+\.\d", ln2):
                    break
                out.append(ln2)
            return out
    raise SystemExit(f"table not found: {title}")


class Problems(list):
    def add(self, msg: str) -> None:
        self.append(msg)
        print("  !", msg, flush=True)


# ------------------------------------------------------------------------------------------------ tables


def households(text: str, probs: Problems) -> dict:
    rows, prov = {}, None
    for ln in section(text, "Table 1.6A"):
        label, v = split_row(ln)
        if len(v) != 10:
            continue
        if label.lower().startswith("negros occidental"):
            prov = v
            continue
        slug = lgu_slug(label)
        if slug:
            rows[slug] = {"households_2015": int(v[6]), "hh_size_2015": v[7], "hh_size_2020": v[9]}
    if prov and abs(sum(r["households_2015"] for r in rows.values()) - prov[6]) > 5:
        probs.add("1.6A: 2015 households do not sum to the provincial row")
    for slug, r in rows.items():
        if not (3.0 <= r["hh_size_2020"] <= 5.5) or abs(r["hh_size_2020"] - r["hh_size_2015"]) > 0.8:
            probs.add(f"1.6A: {slug} 2020 household size {r['hh_size_2020']} implausible; using 2015")
            r["hh_size_2020"] = None
    return rows


def poverty(text: str, probs: Problems) -> dict:
    out = {}
    for ln in section(text, "Table 2.3C"):
        label, v = split_row(ln)
        slug = lgu_slug(label) if label else None
        if slug and len(v) >= 2 and v[0] is not None:
            if not 0 <= v[0] <= 100:
                probs.add(f"2.3C: {slug} poverty {v[0]} out of range")
                continue
            out[slug] = {"poverty_pct_2018": v[0], "poverty_se_2018": v[1]}
    return out


def vehicles(text: str) -> dict:
    def block(title: str, start: str) -> dict:
        out, on = {}, False
        for ln in section(text, title):
            s = ln.strip()
            if s.startswith(start):
                on = True
                continue
            if on:
                if s.startswith("Source"):
                    break
                label, v = split_row(ln)
                if not v:
                    if label and label != "-":  # sub-block heading (Private / For Hire ...)
                        out.setdefault("_blocks", []).append(label)
                    continue
                key = label.lower().replace(" ", "_").replace("/", "_")
                if key.startswith("type_of") or key == "-":
                    continue
                prefix = out["_blocks"][-1].lower().replace(" ", "_") + "." if out.get("_blocks") else ""
                out[prefix + key] = int(v[0] or 0)
        out.pop("_blocks", None)
        return out

    cls = block("Table 12.1", "Negros Occidental")
    typ = block("Table 12.2", "Negros Occidental")
    fuel = block("Table 12.3", "Negros Occidental")
    return {"by_classification": cls, "by_type": typ, "by_classification_and_fuel": fuel}


def distances(text: str) -> dict:
    out = {}
    for ln in section(text, "Table 12.6"):
        m = re.match(r"^\s*\d+\s+(.+?)\s{2,}([\d.]+)\s*$", ln)
        if m and (slug := lgu_slug(m.group(1))):
            out[slug] = float(m.group(2))
    return out


def ports(text: str) -> dict:
    out = {}
    for ln in section(text, "Table 12.9"):
        label, v = split_row(ln)
        if len(v) >= 4 and label and v[0] is not None:
            out[label] = {"total_2018": int(v[0]), "disembarked_2018": int(v[1] or 0), "embarked_2018": int(v[2] or 0)}
    return out


def airport(text: str, probs: Problems) -> dict:
    months = ("JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER")
    total = 0.0
    seen = 0
    for ln in section(text, "Table 12.16A"):
        s = ln.strip()
        if s.split(" ")[0] in months:
            vals = [x for x in (num(t) for t in NUM.findall(s)) if x is not None]
            total += sum(vals) / 2.0  # incoming + outgoing + total per airline
            seen += 1
    if seen < 12:
        probs.add(f"12.16A: only {seen} month rows found")
    if not 1.0e6 <= total <= 3.5e6:
        probs.add(f"12.16A: 2019 airport passengers {total:,.0f} implausible")
    return {"passengers_2019": int(round(total)), "month_rows": seen}


def water(text: str, probs: Problems) -> dict:
    out = {}
    for ln in section(text, "Table 13.6"):
        label, v = split_row(ln)
        slug = lgu_slug(label) if label else None
        if not slug or len(v) < 7 or v[0] is None:
            continue
        hh = v[0]
        l1, l2, l3 = (v[1] or 0), (v[3] or 0), (v[5] or 0)
        base = hh
        if l1 + l2 + l3 > hh * 1.02:
            probs.add(f"13.6: {slug} water levels sum to {l1 + l2 + l3:,.0f} > {hh:,.0f} households; shares normalised to their sum")
            base = l1 + l2 + l3
        out[slug] = {"water_hh_2021": int(hh), "water_level1_share": round(l1 / base, 4),
                     "water_level2_share": round(l2 / base, 4), "water_level3_share": round(l3 / base, 4)}
    return out


def sanitation(text: str, probs: Problems) -> dict:
    out = {}
    for ln in section(text, "Table 8.13A"):
        label, v = split_row(ln)
        slug = lgu_slug(label) if label else None
        if not slug or len(v) < 4 or not v[0]:
            continue
        hh, basic = v[0], v[3]
        if basic is None or basic > hh * 1.02:
            probs.add(f"8.13A: {slug} basic sanitation {basic} vs {hh} households; dropped")
            continue
        out[slug] = {"basic_sanitation_share_2021": round(min(1.0, basic / hh), 4)}
    return out


def enrolment(text: str, title: str, key: str, probs: Problems) -> dict:
    """Positional parse: 4 school years x (government, private, total); keep the latest year that adds up."""
    lines = section(text, title)
    hdr = next((ln for ln in lines if "Gov't." in ln and "Total" in ln), None)
    if hdr is None:
        probs.add(f"{title}: header not found")
        return {}
    cols = sorted([m.end() for m in re.finditer(r"Gov't\.|Private|Total", hdr)])
    years = [ln for ln in lines if len(re.findall(r"20\d\d\s*-\s*20\d\d", ln)) >= 4]
    labels = [f"{a}-{b}" for a, b in re.findall(r"(20\d\d)\s*-\s*(20\d\d)", years[0])][:4] if years else []
    labels = labels or ["y1", "y2", "y3", "y4"]
    out = {}
    for ln in lines:
        label = ln[:38].strip()
        slug = lgu_slug(label) if label and not label[0].isdigit() else None
        if not slug:
            continue
        cells: list[float | None] = [None] * len(cols)
        for end, val in tokens_with_pos(ln):
            j = min(range(len(cols)), key=lambda k: abs(cols[k] - end))
            if abs(cols[j] - end) <= 9:
                cells[j] = val
        best = None
        for y in range(len(cols) // 3):
            g, p, t = cells[3 * y: 3 * y + 3]
            if t and g is not None and abs((g + (p or 0)) - t) <= max(5, 0.02 * t):
                best = (labels[y] if y < len(labels) else f"y{y}", int(t))
            elif t and g is None and p is None:
                best = (labels[y] if y < len(labels) else f"y{y}", int(t))
        if best and best[1] > 0:
            out[slug] = {f"{key}_enrolment": best[1], f"{key}_school_year": best[0]}
    return out


def hospitals(text: str) -> list[dict]:
    """Rows: [no.] [location] name  Government|Private  [level]; long names wrap onto the line above."""
    out: list[dict] = []
    loc = None
    carry = ""
    for ln in section(text, "Table 8.14"):
        st = ln.strip()
        if st.startswith("Source"):
            break
        if not st or st.startswith("No.") or "Location" in st:
            continue
        m = re.match(r"^\s*(\d+)?\s*(.*?)\s{2,}(Government|Private)\b\s*(.*)$", ln)
        if not m:
            # First half of a wrapped name sits in the name column (deeply indented); anything else is a title.
            if len(ln) - len(ln.lstrip()) >= 20:
                carry = (carry + " " + st).strip()
            continue
        head = m.group(2).strip()
        head_col = m.start(2)
        parts = re.split(r"\s{2,}", head, maxsplit=1)
        name = head
        if head_col >= 22:
            pass  # name column only: same location as the row above
        elif len(parts) == 2 and lgu_slug(parts[0]):
            loc, name = lgu_slug(parts[0]), parts[1]
        else:
            for slug, nm in sorted(LGUS.items(), key=lambda kv: -len(kv[1])):
                for cand in (nm, nm.replace(" City", ""), "Victorias"):
                    if head.lower().startswith(cand.lower() + " ") and (lgu_slug(cand) == slug):
                        loc, name = slug, head[len(cand):].strip()
                        break
                else:
                    continue
                break
        if carry:
            name = (carry + " " + name).strip()
            carry = ""
        level = m.group(4).strip() or None
        out.append({"name": re.sub(r"\s+", " ", name), "lgu": loc, "ownership": m.group(3), "level": level})
    return out


def bed_capacity(text: str) -> dict:
    out = {}
    for ln in section(text, "Table 8.10A"):
        m = re.match(r"^(\S.{0,24}?)\s{2,}(.+?)\s{2,}(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$", ln)
        if m:
            out[m.group(2).strip()] = int(m.group(6))
    return out


# ------------------------------------------------------------------------------------------------ checks


def psa_totals() -> dict:
    out = {}
    for slug in LGUS:
        p = REPO_ROOT / "public" / "data" / slug / "barangay_demographics.json"
        if not p.exists():
            continue
        d = json.loads(p.read_text())
        b = d["barangays"]
        rows = b.values() if isinstance(b, dict) else [r for _, r in b] if b and isinstance(b[0], list) else b
        pop = sum(r.get("population") or 0 for r in rows)
        a514 = sum(r.get("age_5_14") or 0 for r in rows)
        a1524 = sum(r.get("age_15_24") or 0 for r in rows)
        a04 = sum(r.get("age_0_4") or 0 for r in rows)
        out[slug] = {"population": int(pop), "population_year": int(d.get("population_year", 2020)), "age_0_4": int(a04), "age_5_14": int(a514), "age_15_24": int(a1524)}
    return out


def main() -> int:
    probs = Problems()
    tx = {k: pdf_text(v) for k, v in FILES.items()}
    psa = psa_totals()

    lgu: dict[str, dict] = {s: {"name": n} for s, n in LGUS.items()}
    src: dict[str, str] = {}

    def merge(rows: dict, table: str) -> None:
        for s, r in rows.items():
            lgu[s].update(r)
            for k in r:
                src[k] = table

    merge(households(tx["pop"], probs), "1.6A (PSA census)")
    merge(poverty(tx["income"], probs), "2.3C (PSA 2018 small-area estimates)")
    merge(water(tx["water"], probs), "13.6 (Provincial Health Office, 2021)")
    merge(sanitation(tx["health"], probs), "8.13A (Provincial Health Office, 2021)")
    for title, key in (("Table 9.3E", "kinder"), ("Table 9.3A", "elementary"), ("Table 9.3B", "jhs"), ("Table 9.3B.1", "shs")):
        merge(enrolment(tx["education"], title, key, probs), f"{title[6:]} (DepEd)")
    for s, km in distances(tx["transport"]).items():
        lgu[s]["road_km_from_bacolod"] = km
    src["road_km_from_bacolod"] = "12.6 (DPWH)"

    # Checks against the PSA census population in barangay_demographics.json (2024 POPCEN once rebuilt).
    for s, r in lgu.items():
        p = psa.get(s)
        if not p:
            continue
        r["population_psa"] = p["population"]
        r["population_psa_year"] = p["population_year"]
        if "households_2015" in r and r.get("hh_size_2015"):
            implied = r["households_2015"] * r["hh_size_2015"]
            # 2015 population, so allow growth to the census year (province grew ~1%/yr)
            ratio = p["population"] / implied
            hi = 1.0 + 0.04 * (p["population_year"] - 2015)
            if not 0.95 <= ratio <= hi:
                probs.add(f"{s}: PSA {p['population_year']} population / (2015 households x size) = {ratio:.2f}")
        # Enrolment vs the school-age population (shares of PSA age bands, single years assumed even).
        for key, base, lo, hi in (
            ("kinder", 0.2 * p["age_0_4"] + 0.1 * p["age_5_14"], 0.4, 1.6),  # age 5
            ("elementary", 0.6 * p["age_5_14"], 0.55, 1.5),  # ages 6-11
            ("jhs", 0.3 * p["age_5_14"] + 0.1 * p["age_15_24"], 0.45, 1.5),  # ages 12-15
            ("shs", 0.2 * p["age_15_24"], 0.3, 1.6),  # ages 16-17
        ):
            v = r.get(f"{key}_enrolment")
            if v and base > 0 and not lo <= v / base <= hi:
                probs.add(f"{s}: {key} enrolment {v} vs school-age ~{base:.0f} (ratio {v / base:.2f}); dropped")
                r.pop(f"{key}_enrolment")
                r.pop(f"{key}_school_year", None)

    overrides = json.loads(OVERRIDES.read_text()) if OVERRIDES.exists() else {"lgus": {}}
    for s, r in overrides.get("lgus", {}).items():
        for k, v in r.items():
            if k.startswith("_"):
                continue
            lgu[s][k] = v["value"] if isinstance(v, dict) else v
            if isinstance(v, dict):
                lgu[s].setdefault("_override_notes", {})[k] = v.get("source") or ("assumed" if v.get("assumed") else "")

    beds = bed_capacity(tx["health"])
    hosp = hospitals(tx["health"])
    for h in hosp:
        key = next((b for b in beds if _norm_name(b) == _norm_name(h["name"])), None)
        if key:
            h["beds_2021"] = beds[key]

    missing = {k: [s for s in LGUS if k not in lgu[s]] for k in ("hh_size_2015", "poverty_pct_2018", "water_level3_share")}
    for k, ss in missing.items():
        if ss:
            print(f"  missing {k}: {', '.join(ss)}")

    out = {
        "source": {
            "title": "Negros Occidental Socio-Economic Profile and Trends 2018-2021 (NOSEPT 2022)",
            "publisher": "Provincial Planning and Development Office, Negros Occidental",
            "url": "https://www.negros-occ.gov.ph/new-full-disclosure/",
            "files": "data/sources/nosept-2022",
        },
        "field_tables": src,
        "lgus": lgu,
        "province": {
            "vehicles_2021": vehicles(tx["transport"]),
            "ports_2018": ports(tx["transport"]),
            "airport_silay": airport(tx["transport"], probs),
        },
        "hospitals": hosp,
        "problems": probs,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {OUT.relative_to(REPO_ROOT)}: {len(LGUS)} LGUs, {len(hosp)} hospitals, {len(probs)} problems")
    return 0


def _norm_name(s: str) -> str:
    s = s.lower().replace("district", "").replace("memorial", "").replace("sr.", "sr").replace(",", "")
    return re.sub(r"[^a-z]", "", s)


if __name__ == "__main__":
    sys.exit(main())
