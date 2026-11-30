/** First year each building shows up in Google Open Buildings 2.5D Temporal (building_first_seen.bin,
 *  written by scripts/estimate_building_first_seen.py). Ids are sorted 16-byte UUIDs; lookup is a binary
 *  search. Code 0 = no building signal in 2023, 1 = built by 2016, 2..8 = first seen 2017..2023. */

import { findUuid, makeTableLoader, readTableHeader, uuidAt } from './buildingTable';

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
  const n = readTableHeader(buf, BUILDING_FIRST_SEEN_MAGIC, 'building_first_seen.bin');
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
  return uuidAt(table.ids, i);
}

export function firstSeenLabel(code: number): string {
  if (code === 0) return 'No building signal in 2023';
  if (code === 1) return 'By 2016';
  return String(FIRST_SEEN_BASE_YEAR + code);
}

export function lookupBuildingFirstSeen(table: BuildingFirstSeenTable, gersId: string): BuildingFirstSeen | null {
  const mid = findUuid(table.ids, table.n, gersId);
  if (mid < 0) return null;
  const code = table.code[mid];
  const h = table.height[mid];
  return { code, label: firstSeenLabel(code), height2023: h === 255 ? null : h / 2 };
}

/** Fetch once per LGU (the active one unless given). Resolves null when the files are absent (place not processed yet). */
export const loadBuildingFirstSeen = makeTableLoader('building_first_seen.bin', 'building_first_seen.json', parseBuildingFirstSeen);
