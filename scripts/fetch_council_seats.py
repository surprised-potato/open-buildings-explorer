"""Elected seats of each Negros Occidental council (Sangguniang Bayan / Panlungsod) and of the provincial board
(Sangguniang Panlalawigan) per board district, derived from COMELEC's 2025 certificates of canvass.

A certificate of canvass reports, per contest, `validVotes` = (ballots counted for the contest) x (seats voted for). The
mayor race is vote-for-1 on the same ballots, so council seats = council validVotes / mayor validVotes; a board district
is the congressional district outside Bacolod, so board seats = board validVotes / that district's House validVotes.
Every ratio must be a whole number or the script stops.

Writes scripts/curated/council_seats_2025.json (committed; small). 33 requests, one at a time.

    uv run python scripts/fetch_council_seats.py
"""
import json
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "scripts" / "curated" / "council_seats_2025.json"
PLACES = ROOT / "public" / "data" / "places.json"
BASE = "https://2025electionresults.comelec.gov.ph/data"
PROVINCE_CODE = "4500000"
HEADERS = {"User-Agent": "Mozilla/5.0 (research data fetch; open-buildings-explorer)"}
ORDINALS = {"FIRST": 1, "SECOND": 2, "THIRD": 3, "FOURTH": 4, "FIFTH": 5, "SIXTH": 6}


def get(path: str) -> dict:
    req = urllib.request.Request(f"{BASE}/{path}", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def norm(s: str) -> str:
    import re
    return re.sub(r"[^a-z]", "", s.lower().replace("city of", ""))


def whole(a: int, b: int, what: str) -> int:
    if b <= 0 or a % b:
        raise SystemExit(f"{what}: {a} / {b} is not a whole number of seats")
    return a // b


def main() -> int:
    slugs = {norm(p["slug"].replace("-", "")): p["slug"] for p in json.loads(PLACES.read_text(encoding="utf-8"))["places"]}
    lgus = get(f"regions/local/{PROVINCE_CODE}.json")["regions"]
    councils = {}
    for r in lgus:
        slug = slugs[norm(r["name"])]
        coc = get(f"coc/{r['code']}.json")
        local = {c["contestName"]: c["statistic"]["validVotes"] for c in coc["local"]}
        mayor = next(v for k, v in local.items() if k.startswith("MAYOR"))
        council_name, council = next((k, v) for k, v in local.items() if k.startswith("MEMBER, SANGGUNIANG B") or k.startswith("MEMBER, SANGGUNIANG PANLU"))
        councils[slug] = {"seats": whole(council, mayor, slug), "body": "Sangguniang Panlungsod" if "PANLUNGSOD" in council_name else "Sangguniang Bayan"}
        time.sleep(0.5)
    prov = {c["contestName"]: c["statistic"]["validVotes"] for c in get(f"coc/{PROVINCE_CODE}.json")["local"]}
    board = {}
    for name, v in prov.items():
        if not name.startswith("MEMBER, SANGGUNIANG PANLALAWIGAN"):
            continue
        n = ORDINALS[name.rsplit("- ", 1)[1].split()[0]]
        house = next(hv for hn, hv in prov.items() if hn.startswith("MEMBER, HOUSE") and hn.rsplit("- ", 1)[1].split()[0] == name.rsplit("- ", 1)[1].split()[0])
        board[f"district-{n}"] = whole(v, house, name)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "about": "Elected seats per council and per provincial board district, derived from COMELEC 2025 certificates of canvass "
                 "(2025electionresults.comelec.gov.ph/data/coc/): council validVotes / mayor validVotes, board validVotes / "
                 "the district's House validVotes. Ex officio members (vice mayor or vice governor presiding, liga and SK "
                 "presidents, sectoral representatives) are not elected on this ballot and are not counted.",
        "source": f"{BASE}/coc/",
        "councils": dict(sorted(councils.items())),
        "board": dict(sorted(board.items())),
    }, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"{len(councils)} councils, board {board}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
