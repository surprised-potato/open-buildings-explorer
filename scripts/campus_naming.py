"""Name a campus from the names of the buildings and POIs inside it (pure Python, no geometry).

Used by build_campuses.py for verified campuses with no OSM name and for auto-detected candidates.
See plan: normalise -> candidate names -> vote -> top-3 alternatives.
"""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Iterable

# Words that name one building or room of a campus, not the campus itself.
BUILDING_WORDS = re.compile(
    r"\b(building|bldg|hall|annex|gym|gymnasium|canteen|cafeteria|library|room|wing|block|phase|guard\s*house|"
    r"faculty|clinic|chapel|covered\s*court|stage|quadrangle|dormitory|dorm|laboratory|lab|office|admin(?:istration)?|"
    r"canopy|extension|ext|south|north|east|west|new|old|main)\b",
    re.I,
)
TRAILING_ID = re.compile(r"[\s,\-#]+(?:\d+[a-z]?|[ivx]+|[a-d])$", re.I)

INSTITUTION_WORDS: dict[str, tuple[str, ...]] = {
    "school": ("elementary school", "national high school", "integrated school", "high school", "school", "academy",
               "institute", "learning center", "kindergarten"),
    "higher_ed": ("university", "college", "polytechnic", "institute", "academy", "state university"),
    "mall": ("mall", "plaza", "supermarket", "savemore", "department store", "town center", "shopping center", "sm city",
             "citymall", "city mall"),
    "sugar_mill": ("sugar central", "sugar mill", "milling", "sugar company", "sugar corporation", "refinery",
                   "distillery", "central", "sugar"),
    "hospital": ("hospital", "medical center", "medical centre", "clinic"),
}
ALL_INSTITUTION = tuple(sorted({w for ws in INSTITUTION_WORDS.values() for w in ws}, key=len, reverse=True))


def normalise(name: str) -> str:
    """Lower-case, strip punctuation and building / room words and trailing numbers."""
    s = re.sub(r"[‘’'`.]", "", str(name or "")).lower()
    s = re.sub(r"[^a-z0-9ñ\s\-&]", " ", s)
    s = BUILDING_WORDS.sub(" ", s)
    s = re.sub(r"\s+", " ", s).strip()
    while True:
        t = TRAILING_ID.sub("", s).strip()
        if t == s:
            break
        s = t
    return s


def tokens(s: str) -> list[str]:
    return [t for t in re.split(r"[\s&]+", s) if t]


def acronym(s: str) -> str:
    stop = {"of", "the", "and", "de", "del", "ng", "sa"}
    return "".join(t[0] for t in tokens(s.lower()) if t not in stop)


def jaccard(a: str, b: str) -> float:
    ta, tb = set(tokens(a)), set(tokens(b))
    return len(ta & tb) / len(ta | tb) if ta and tb else 0.0


def same_name(a: str, b: str) -> bool:
    """Near-duplicate: token Jaccard >= 0.8, or one is the initials of the other."""
    if a == b or jaccard(a, b) >= 0.8:
        return True
    for x, y in ((a, b), (b, a)):
        if len(x) >= 3 and " " not in x and acronym(y) == x.replace("-", ""):
            return True
    return False


def _spans(norm: str, category: str) -> list[str]:
    """The full name plus contiguous word runs that end in an institution word."""
    out = {norm}
    toks = tokens(norm)
    words = INSTITUTION_WORDS.get(category, ()) + ALL_INSTITUTION
    for end in range(1, len(toks) + 1):
        tail = " ".join(toks[:end])
        if any(tail.endswith(w) for w in words):
            for start in range(0, end):
                span = " ".join(toks[start:end])
                if len(tokens(span)) >= 2:
                    out.add(span)
    return [o for o in out if o]


def length_prior(n_words: int) -> float:
    if 2 <= n_words <= 6:
        return 1.0
    return 0.6 if n_words == 1 else 0.4


def title(norm: str) -> str:
    small = {"of", "the", "and", "de", "del", "ng", "sa", "for"}
    return " ".join(t if t in small and i else (t.upper() if len(t) <= 3 and t.isalpha() and t not in small and t in {"sm", "usls", "uno", "ctu", "csjp", "wvsu"} else t.capitalize())
                    for i, t in enumerate(tokens(norm)))


def name_campus(
    building_names: Iterable[str],
    poi_names: Iterable[tuple[str, str | None]],
    category: str,
    osm_name: str | None = None,
    fallback: str | None = None,
    strict: bool = False,
) -> dict:
    """Pick the most likely campus name.

    building_names: names of member buildings (one entry per building; duplicates mean separate buildings).
    poi_names: (name, category-or-None) for POIs in / near the outline; a POI whose category equals `category` counts 1.5x.
    Returns {name, name_source, name_confidence, name_alternatives:[{name, score}]}.
    """
    if osm_name and osm_name.strip():
        return {"name": osm_name.strip(), "name_source": "osm", "name_confidence": "high", "name_alternatives": []}

    support: dict[str, set[int]] = defaultdict(set)  # candidate -> distinct supporting building ids
    poi_bonus: dict[str, float] = defaultdict(float)
    for i, raw in enumerate(building_names):
        norm = normalise(raw)
        if len(norm) < 3:
            continue
        for span in _spans(norm, category):
            support[span].add(i)
    n_buildings = len(support)
    for raw, cat in poi_names:
        norm = normalise(raw)
        if len(norm) < 3:
            continue
        for span in _spans(norm, category):
            poi_bonus[span] = max(poi_bonus[span], 1.5 if cat == category else 1.2)
            support.setdefault(span, set())

    # merge near-duplicates under the most-supported spelling
    ordered = sorted(support, key=lambda c: (-len(support[c]), -len(c)))
    groups: list[list[str]] = []
    for c in ordered:
        for g in groups:
            if same_name(g[0], c):
                g.append(c)
                break
        else:
            groups.append([c])

    inst = INSTITUTION_WORDS.get(category, ())
    if strict:  # candidates: only names that carry a word of this category (drops "Eas Acupuncture" as a mall name)
        groups = [g for g in groups if any(any(w in (" " + c + " ") for w in (" " + x + " " for x in inst)) for c in g)]
    scored: list[tuple[float, str, bool]] = []
    for g in groups:
        head = g[0]
        ids: set[int] = set()
        bonus = 1.0
        for c in g:
            ids |= support[c]
            bonus = max(bonus, poi_bonus.get(c, 1.0))
        score = (len(ids) + (1 if bonus > 1.0 and not ids else 0)) * bonus * length_prior(len(tokens(head)))
        if any(head.endswith(w) or (" " + w + " ") in (" " + head + " ") for w in inst):
            score *= 2
        from_poi = bonus > 1.0
        scored.append((score, head, from_poi))
    scored.sort(key=lambda t: (-t[0], -len(t[1])))
    scored = [s for s in scored if s[0] > 0]
    if not scored:
        return {"name": fallback or "", "name_source": "fallback", "name_confidence": "low", "name_alternatives": []}
    top = scored[0]
    conf = "high" if top[0] >= 4 else "medium" if top[0] >= 2 else "low"
    return {
        "name": title(top[1]),
        "name_source": "poi" if top[2] and n_buildings == 0 else "building_vote",
        "name_confidence": conf,
        "name_alternatives": [{"name": title(h), "score": round(s, 2)} for s, h, _ in scored[:3]],
    }
