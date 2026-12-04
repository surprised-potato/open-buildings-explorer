#!/usr/bin/env python3
"""Scrape asking prices for property listings in Negros Occidental from Dot Property.

Why Dot Property: Lamudi and MyProperty answer scripted requests with
401 "Access Denied" (bot protection), and OnePropertee's robots.txt
disallows AI crawlers. Dot Property's robots.txt allows its search result
pages, and they render server-side, so plain HTTP works.

Politeness: the scraper checks robots.txt before each URL, waits
--delay seconds (default 3) between requests, and caches every page
under data/market/dotproperty/raw/<date>/. A re-run on the same day
reads the cache and does not fetch again.

These are *asking* prices from listings, not transaction prices. Use
them next to BIR zonal values, not in place of them.

Outputs (data/ is gitignored):
  data/market/dotproperty/listings_<date>.csv  one row per listing
  data/market/dotproperty/summary_<date>.csv   medians by LGU x tenure x type

Run:
  uv run python scripts/scrape_market_prices.py                 # sale + rent, list pages only
  uv run python scripts/scrape_market_prices.py --details       # also fetch each ad: lat/lon, land and usable area
  uv run python scripts/scrape_market_prices.py --tenure sale --max-pages 2
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import html
import re
import statistics
import sys
import time
import urllib.robotparser
from collections import defaultdict
from dataclasses import asdict, dataclass, fields
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from place import REPO_ROOT, all_places  # noqa: E402

BASE = "https://www.dotproperty.com.ph"
LOCATION = "negros-occidental"
TENURE_PATH = {"sale": "properties-for-sale", "rent": "properties-for-rent"}
OUT_DIR = REPO_ROOT / "data" / "market" / "dotproperty"
USER_AGENT = "OpenBuildingsExplorer-market-research/0.1 (polite; 1 req per 3s)"


@dataclass
class Listing:
    uuid: str
    tenure: str
    url: str
    title: str
    location: str
    lgu_slug: str
    property_type: str
    price_php: float | None
    price_period: str  # "" for sale; "month" for rent (Dot Property rents are monthly)
    price_is_from: bool  # "From ₱ ..." = a development's starting price, not one unit
    price_per_sqm_shown: float | None
    beds: int | None
    baths: int | None
    area_sqm: float | None
    featured: bool
    # filled by --details
    lat: float | None = None
    lon: float | None = None
    land_area_sqm: float | None = None
    usable_area_sqm: float | None = None
    scraped_on: str = ""


# ---------------------------------------------------------------- parsing

_ARTICLE_RE = re.compile(r'<article\s+class="listing-snippet[^"]*"\s+data-uuid="([^"]+)"\s*>(.*?)</article>', re.S)
_TAG_RE = re.compile(r"<[^>]+>")


def _text(fragment: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(_TAG_RE.sub(" ", fragment))).strip()


def _num(s: str | None) -> float | None:
    if not s:
        return None
    m = re.search(r"\d[\d,]*(?:\.\d+)?", s)
    return float(m.group(0).replace(",", "")) if m else None


def parse_total(page_html: str) -> int | None:
    m = re.search(r'"totalProperty":(\d+)', page_html) or re.search(r'id="properties_total">(\d+)<', page_html)
    return int(m.group(1)) if m else None


def parse_list_page(page_html: str, tenure: str, lgu_index: dict[str, str]) -> list[Listing]:
    out: list[Listing] = []
    for uuid, body in _ARTICLE_RE.findall(page_html):
        # The info column starts after the gallery; take the first ad link in it.
        info_at = body.find('class="col-span-6')
        info = body[info_at:] if info_at >= 0 else body
        url_m = re.search(r'href="(https://www\.dotproperty\.com\.ph/ads/[^"]+)"', info)
        title_m = re.search(r'<div class="text-2xl[^"]*"\s+title="([^"]*)"', info)
        loc_m = re.search(r'location-[0-9a-f]+\.svg.*?</span>(.*?)</div>', info, re.S)
        price_m = re.search(r'<div class="inline-block text-secondary-base[^"]*">(.*?)</div>', info, re.S)
        psqm_m = re.search(r"\(₱\s*([\d,]+)\s*/\s*m", info)

        price_text = _text(price_m.group(1)) if price_m else ""
        period_m = re.search(r"/\s*([A-Za-z]+)", price_text)

        def icon_value(icon: str) -> str | None:
            m = re.search(icon + r'-[0-9a-f]+\.svg.*?</span>(.*?)</li>', info, re.S)
            return _text(m.group(1)) if m else None

        beds = icon_value("bed")
        baths = icon_value("bathtub")
        area = icon_value("resize")
        title = html.unescape(title_m.group(1)).strip() if title_m else ""
        ptype = icon_value("home") or type_from_title(title)
        location = _text(loc_m.group(1)) if loc_m else ""
        area_sqm = _num(area)

        out.append(
            Listing(
                uuid=uuid,
                tenure=tenure,
                url=url_m.group(1) if url_m else "",
                title=title,
                location=location,
                lgu_slug=match_lgu(location, lgu_index),
                property_type=ptype,
                price_php=_num(price_text),
                price_period=period_m.group(1).lower() if period_m else ("month" if tenure == "rent" else ""),
                price_is_from=price_text.lower().startswith("from"),
                price_per_sqm_shown=_num(psqm_m.group(1)) if psqm_m else None,
                beds=int(_num(beds)) if _num(beds) is not None else None,
                baths=int(_num(baths)) if _num(baths) is not None else None,
                area_sqm=area_sqm,
                featured='title="Featured"' in body,
                # A land card's one area figure is the lot; detail pages may refine it.
                land_area_sqm=area_sqm if ptype == "Land" else None,
            )
        )
    return out


def type_from_title(title: str) -> str:
    """'3 Bedroom House for sale in ...' -> 'House'; 'Land for sale in ...' -> 'Land'."""
    m = re.match(r"(?:\d+\s+Bedrooms?\s+|Studio\s+)?(.+?)\s+for\s+(?:sale|rent)\b", title, re.I)
    return m.group(1).strip() if m else ""


def parse_detail_page(page_html: str) -> dict[str, float | None]:
    lat = re.search(r'itemprop="latitude"\s+content="([-\d.]+)"', page_html)
    lon = re.search(r'itemprop="longitude"\s+content="([-\d.]+)"', page_html)
    land = re.search(r"Land area:\s*([\d,.]+)\s*m", page_html)
    usable = re.search(r"Usable area:\s*([\d,.]+)\s*m", page_html)
    return {
        "lat": float(lat.group(1)) if lat else None,
        "lon": float(lon.group(1)) if lon else None,
        "land_area_sqm": _num(land.group(1)) if land else None,
        "usable_area_sqm": _num(usable.group(1)) if usable else None,
    }


# ---------------------------------------------------------------- LGU matching

def _norm(s: str) -> str:
    s = s.lower().replace("city of", "").replace(" city", "")
    return re.sub(r"[^a-z]", "", s)


def build_lgu_index() -> dict[str, str]:
    index: dict[str, str] = {}
    for p in all_places():
        for name in {p.name, p.display_name, p.psa_name, p.slug.replace("-", " ")}:
            if name:
                index[_norm(name)] = p.slug
    # Common spellings on listing sites
    index[_norm("E.B. Magalona")] = "enrique-b-magalona"
    index[_norm("EB Magalona")] = "enrique-b-magalona"
    index[_norm("Hinobaan")] = "hinoba-an"
    return index


def match_lgu(location: str, index: dict[str, str]) -> str:
    """'Talisay, Negros Occidental' -> 'talisay'. Empty when no LGU part matches."""
    for part in location.split(","):
        slug = index.get(_norm(part))
        if slug:
            return slug
    return ""


# ---------------------------------------------------------------- fetching

class PoliteFetcher:
    def __init__(self, cache_dir: Path, delay: float, user_agent: str, offline: bool = False):
        self.cache_dir = cache_dir
        self.delay = delay
        self.offline = offline
        self.session = requests.Session()
        self.session.headers["User-Agent"] = user_agent
        self.robots = urllib.robotparser.RobotFileParser(BASE + "/robots.txt")
        self.user_agent = user_agent
        self._last = 0.0
        self._robots_loaded = False
        self.fetched = 0

    def _allowed(self, url: str) -> bool:
        if not self._robots_loaded:
            # Fetch with our own session: the site 403s urllib's default UA, which
            # RobotFileParser.read() would take as "disallow everything".
            r = self.session.get(BASE + "/robots.txt", timeout=30)
            if r.status_code == 200:
                self.robots.parse(r.text.splitlines())
            else:
                raise SystemExit(f"robots.txt returned HTTP {r.status_code}; not scraping without it")
            self._robots_loaded = True
            self._last = time.monotonic()
        return self.robots.can_fetch(self.user_agent, url)

    def get(self, url: str, cache_name: str) -> str | None:
        path = self.cache_dir / cache_name
        if path.exists():
            return path.read_text(encoding="utf-8")
        if self.offline:
            return None
        if not self._allowed(url):
            print(f"  robots.txt disallows {url}; skipping", file=sys.stderr)
            return None
        wait = self.delay - (time.monotonic() - self._last)
        if wait > 0:
            time.sleep(wait)
        for attempt in range(3):
            self._last = time.monotonic()
            try:
                r = self.session.get(url, timeout=30)
            except requests.RequestException as e:
                print(f"  {e}; retry {attempt + 1}", file=sys.stderr)
                time.sleep(self.delay * (attempt + 2))
                continue
            if r.status_code == 200:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(r.text, encoding="utf-8")
                self.fetched += 1
                return r.text
            if r.status_code in (429, 503):
                time.sleep(self.delay * 10 * (attempt + 1))
                continue
            print(f"  HTTP {r.status_code} for {url}; giving up on it", file=sys.stderr)
            return None
        return None


# ---------------------------------------------------------------- outputs

def write_listings(rows: list[Listing], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=[fl.name for fl in fields(Listing)])
        w.writeheader()
        for r in rows:
            w.writerow(asdict(r))


def summarize(rows: list[Listing]) -> list[dict]:
    groups: dict[tuple[str, str, str], list[Listing]] = defaultdict(list)
    for r in rows:
        if r.price_php:
            groups[(r.lgu_slug or "(unmatched)", r.tenure, r.property_type or "(unknown)")].append(r)
    out = []
    for (lgu, tenure, ptype), items in sorted(groups.items()):
        prices = [r.price_php for r in items if r.price_php]
        psqm = [r.price_per_sqm_shown for r in items if r.price_per_sqm_shown]
        land_psqm = [r.price_php / r.land_area_sqm for r in items if r.price_php and r.land_area_sqm]
        out.append({
            "lgu_slug": lgu,
            "tenure": tenure,
            "property_type": ptype,
            "n": len(items),
            "median_price_php": round(statistics.median(prices)),
            "min_price_php": round(min(prices)),
            "max_price_php": round(max(prices)),
            "n_price_per_sqm": len(psqm),
            "median_price_per_sqm_shown": round(statistics.median(psqm)) if psqm else "",
            "n_price_per_land_sqm": len(land_psqm),
            "median_price_per_land_sqm": round(statistics.median(land_psqm)) if land_psqm else "",
        })
    return out


def write_summary(rows: list[dict], path: Path) -> None:
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


# ---------------------------------------------------------------- main

def scrape(args: argparse.Namespace) -> list[Listing]:
    day = args.date
    fetcher = PoliteFetcher(OUT_DIR / "raw" / day, args.delay, args.user_agent, offline=args.offline)
    lgu_index = build_lgu_index()
    by_uuid: dict[str, Listing] = {}

    for tenure in args.tenure:
        base_url = f"{BASE}/{TENURE_PATH[tenure]}/{LOCATION}"
        page, total, pages = 1, None, None
        while True:
            url = base_url if page == 1 else f"{base_url}?page={page}"
            body = fetcher.get(url, f"{tenure}/page-{page:03d}.html")
            if body is None:
                break
            if total is None:
                total = parse_total(body)
            listings = parse_list_page(body, tenure, lgu_index)
            if page == 1 and listings:
                pages = -(-total // len(listings)) if total else None
            print(f"{tenure} page {page}{'/' + str(pages) if pages else ''}: {len(listings)} listings")
            for l in listings:
                l.scraped_on = day
                by_uuid.setdefault(l.uuid, l)  # featured ads repeat across pages
            if not listings or (pages and page >= pages) or (args.max_pages and page >= args.max_pages):
                break
            page += 1
        print(f"{tenure}: site reports {total} listings")

    rows = list(by_uuid.values())
    if args.details:
        todo = [r for r in rows if r.url]
        for i, r in enumerate(todo, 1):
            body = fetcher.get(r.url, f"ads/{r.uuid}.html")
            if body:
                for k, v in parse_detail_page(body).items():
                    if v is not None:
                        setattr(r, k, v)
            if i % 25 == 0:
                print(f"details {i}/{len(todo)}")
    print(f"fetched {fetcher.fetched} pages over the network (rest from cache)")
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tenure", nargs="+", choices=list(TENURE_PATH), default=list(TENURE_PATH))
    ap.add_argument("--details", action="store_true", help="fetch each ad page for lat/lon and land/usable area")
    ap.add_argument("--max-pages", type=int, default=0, help="stop after N list pages per tenure (0 = all)")
    ap.add_argument("--delay", type=float, default=3.0, help="seconds between requests (minimum 1)")
    ap.add_argument("--date", default=dt.date.today().isoformat(), help="snapshot date; picks the cache folder")
    ap.add_argument("--offline", action="store_true", help="re-parse cached pages only, no network")
    ap.add_argument("--user-agent", default=USER_AGENT)
    args = ap.parse_args(argv)
    args.delay = max(args.delay, 1.0)

    rows = scrape(args)
    listings_path = OUT_DIR / f"listings_{args.date}.csv"
    summary_path = OUT_DIR / f"summary_{args.date}.csv"
    write_listings(rows, listings_path)
    write_summary(summarize(rows), summary_path)
    matched = sum(1 for r in rows if r.lgu_slug)
    print(f"{len(rows)} unique listings, {matched} matched to an LGU")
    print(f"wrote {listings_path.relative_to(REPO_ROOT)} and {summary_path.relative_to(REPO_ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
