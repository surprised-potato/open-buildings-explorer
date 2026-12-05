"""Fetch the 2025 election-return header (registered voters, voters, turnout) for every Negros Occidental precinct.

The precinct CSVs (klescosia/ph-elections2025, data/sources/comelec-2025-er/extract) carry votes but not turnout. The
raw election returns on 2025electionresults.comelec.gov.ph do, in their "information" block; this keeps only that
block, one JSON line per clustered precinct, in data/sources/comelec-2025-er/er_info.jsonl. The URL pattern follows
ianalis/scraper2025 (MIT): data/er/{first 3 digits}/{precinct}.json.

Polite and resumable: one request at a time, a fixed delay, precincts already saved are skipped.

    uv run python scripts/fetch_comelec_2025_er.py [--delay 0.5]
"""
import argparse
import json
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "data" / "sources" / "comelec-2025-er"
TREE = SRC / "extract" / "NEGROS_OCCIDENTAL"
OUT = SRC / "er_info.jsonl"
BASE = "https://2025electionresults.comelec.gov.ph/data/er"
HEADERS = {"User-Agent": "Mozilla/5.0 (research data fetch; open-buildings-explorer)"}


def precinct_ids(tree: Path = TREE) -> list[str]:
    return sorted(p.stem for p in tree.glob("*/*/*.csv"))


def done_ids(out: Path = OUT) -> set[str]:
    if not out.exists():
        return set()
    return {json.loads(l)["precinctId"] for l in out.read_text(encoding="utf-8").splitlines() if l.strip()}


def fetch(pid: str) -> dict:
    req = urllib.request.Request(f"{BASE}/{pid[:3]}/{pid}.json", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.load(r)
        info = dict(data["information"])
        info["precinctId"] = str(info.get("precinctId") or pid)
        info["lastModified"] = r.headers.get("Last-Modified")
        return info


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--delay", type=float, default=0.5)
    args = ap.parse_args()
    ids = precinct_ids()
    todo = [p for p in ids if p not in done_ids()]
    print(f"{len(ids)} precincts, {len(todo)} to fetch", flush=True)
    failed = []
    with OUT.open("a", encoding="utf-8") as f:
        for i, pid in enumerate(todo, 1):
            for attempt in range(3):
                try:
                    f.write(json.dumps(fetch(pid), ensure_ascii=False) + "\n")
                    f.flush()
                    break
                except Exception as e:  # network hiccup: back off and retry
                    if attempt == 2:
                        failed.append(pid)
                        print(f"failed {pid}: {e}", flush=True)
                    time.sleep(5 * (attempt + 1))
            if i % 100 == 0:
                print(f"{i}/{len(todo)}", flush=True)
            time.sleep(args.delay)
    print(f"done; {len(failed)} failed", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
