/** First year each building shows up in Google Open Buildings 2.5D Temporal (building_first_seen.bin,
 *  written by scripts/estimate_building_first_seen.py). Ids are sorted 16-byte UUIDs; lookup is a binary
 *  search. Code 0 = no building signal in 2023, 1 = built by 2016, 2..8 = first seen 2017..2023. */

import { PLACE_SLUG, placeFile } from './place';
import { cachedByPlace } from './placeCache';
import { uuidBytes } from './buildingPopulation';

export const BUILDING_FIRST_SEEN_MAGIC = 0x4e534642;
export const FIRST_SEEN_BASE_YEAR = 2015;

export interface BarangayFirstSeen {
  byCode: number[];
  newSites: number;
}

export interface BuildingFirstSeenMeta {
  source: string;
  citation: string;
  method: string;
  note: string;
  codes: string[];
  presentThreshold: number;
  buildings: number;
  byCode: number[];
  newSites: number;
  newSitesByYear: Record<string, number>;
  newSiteAreaM2: number;
  perBarangay: Record<string, BarangayFirstSeen>;
}

export interface BuildingFirstSeenTable {
  n: number;
  ids: Uint8Array;
  code: Uint8Array;
  height: Uint8Array;
  meta: BuildingFirstSeenMeta;
}

export interface BuildingFirstSeen {
  code: number;
  /** "By 2016", "2019", or "No building signal in 2023". */
  label: string;
  /** Measured 2023 height in metres from the same model, or null. */
  height2023: number | null;
}

export function parseBuildingFirstSeen(buf: ArrayBuffer, meta: BuildingFirstSeenMeta): BuildingFirstSeenTable {
  const head = new Uint32Array(buf, 0, 4);
  if (head[0] !== BUILDING_FIRST_SEEN_MAGIC) throw new Error('Bad building_first_seen.bin magic');
  const n = head[2];
  const idsEnd = 16 + n * 16;
  return {
    n,
    ids: new Uint8Array(buf, 16, n * 16),
    code: new Uint8Array(buf, idsEnd, n),
    height: new Uint8Array(buf, idsEnd + n, n),
    meta,
  };
}

export function firstSeenIdAt(table: BuildingFirstSeenTable, i: number): string {
  let hex = '';
  for (let k = 0; k < 16; k += 1) hex += table.ids[i * 16 + k].toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function firstSeenLabel(code: number): string {
  if (code === 0) return 'No building signal in 2023';
  if (code === 1) return 'By 2016';
  return String(FIRST_SEEN_BASE_YEAR + code);
}

export function lookupBuildingFirstSeen(table: BuildingFirstSeenTable, gersId: string): BuildingFirstSeen | null {
  const key = uuidBytes(gersId);
  if (!key) return null;
  let lo = 0;
  let hi = table.n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const o = mid * 16;
    let cmp = 0;
    for (let i = 0; i < 16 && cmp === 0; i += 1) cmp = table.ids[o + i] - key[i];
    if (cmp === 0) {
      const code = table.code[mid];
      const h = table.height[mid];
      return { code, label: firstSeenLabel(code), height2023: h === 255 ? null : h / 2 };
    }
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

const cached = new Map<string, Promise<BuildingFirstSeenTable | null>>();

/** Fetch once per LGU (the active one unless given). Resolves null when the files are absent (place not processed yet). */
export function loadBuildingFirstSeen(base: string, slug: string = PLACE_SLUG): Promise<BuildingFirstSeenTable | null> {
  return cachedByPlace(cached, slug, async () => {
    try {
      const [b, j] = await Promise.all([
        fetch(`${base}${placeFile('building_first_seen.bin', slug)}`),
        fetch(`${base}${placeFile('building_first_seen.json', slug)}`),
      ]);
      if (!b.ok || !j.ok) return null;
      return parseBuildingFirstSeen(await b.arrayBuffer(), (await j.json()) as BuildingFirstSeenMeta);
    } catch {
      return null;
    }
  });
}
