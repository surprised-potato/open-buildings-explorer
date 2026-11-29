/** Likely electricity access per building from night lights (building_electrification.bin, written by
 *  scripts/estimate_building_electrification.py from HREA v1.1, 2013-2020). Ids are sorted 16-byte UUIDs;
 *  lookup is a binary search. After the ids come five u8 arrays: class, lightscore x250, nights-lit share
 *  x250 (255 = no settlement pixel), lit-since code, distance to the nearest lit pixel in 100 m steps. */

import { PLACE_SLUG, placeFile } from './place';
import { cachedByPlace } from './placeCache';
import { uuidBytes } from './buildingPopulation';

export const BUILDING_ELECTRIFICATION_MAGIC = 0x454c4542;
export const HREA_FIRST_YEAR = 2013;

/** Class codes, in file order. */
export const ELECTRIFICATION_CLASSES = [
  'No data',
  'Built after 2020',
  'Likely electrified',
  'Uncertain',
  'Likely unelectrified',
  'Unelectrified, remote',
  'Remote, no settlement score',
] as const;

export interface BarangayElectrification {
  buildings: number[];
  peoplePsa: number[];
  peopleWorldpop: number[];
  litShareByYear: Array<number | null>;
}

export interface BuildingElectrificationMeta extends BarangayElectrification {
  source: string;
  citation: string;
  method: string;
  note: string;
  classes: string[];
  thresholds: { lit: number; unlit: number; remoteM: number; bufferM: number; clusterM: number };
  years: number[];
  clusters: number;
  perBarangay: Record<string, BarangayElectrification>;
}

export interface BuildingElectrificationTable {
  n: number;
  ids: Uint8Array;
  cls: Uint8Array;
  lightscore: Uint8Array;
  prplit: Uint8Array;
  litSince: Uint8Array;
  remote: Uint8Array;
  meta: BuildingElectrificationMeta;
}

export interface BuildingElectrification {
  cls: number;
  label: string;
  /** HREA 2020 probability the settlement is electrified (0-1), or null without a settlement pixel. */
  lightscore: number | null;
  /** Share of 2020 nights lit (0-1), or null. */
  nightsLit: number | null;
  /** "Since 2013 or earlier", "Since 2018", "Not lit in 2020", or null without data. */
  litSince: string | null;
  /** Metres to the nearest lit settlement pixel (null = over 25 km). */
  distanceToLitM: number | null;
}

export function parseBuildingElectrification(
  buf: ArrayBuffer,
  meta: BuildingElectrificationMeta
): BuildingElectrificationTable {
  const head = new Uint32Array(buf, 0, 4);
  if (head[0] !== BUILDING_ELECTRIFICATION_MAGIC) throw new Error('Bad building_electrification.bin magic');
  const n = head[2];
  const at = (k: number) => new Uint8Array(buf, 16 + n * 16 + k * n, n);
  return {
    n,
    ids: new Uint8Array(buf, 16, n * 16),
    cls: at(0),
    lightscore: at(1),
    prplit: at(2),
    litSince: at(3),
    remote: at(4),
    meta,
  };
}

export function electrificationIdAt(table: BuildingElectrificationTable, i: number): string {
  let hex = '';
  for (let k = 0; k < 16; k += 1) hex += table.ids[i * 16 + k].toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function litSinceLabel(code: number): string {
  if (code === 0) return 'Not lit in 2020';
  if (code === 1) return `Since ${HREA_FIRST_YEAR} or earlier`;
  return `Since ${HREA_FIRST_YEAR + code - 1}`;
}

export function lookupBuildingElectrification(
  table: BuildingElectrificationTable,
  gersId: string
): BuildingElectrification | null {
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
      const cls = table.cls[mid];
      const ls = table.lightscore[mid];
      const pl = table.prplit[mid];
      const rm = table.remote[mid];
      return {
        cls,
        label: ELECTRIFICATION_CLASSES[cls] ?? 'No data',
        lightscore: ls === 255 ? null : ls / 250,
        nightsLit: pl === 255 ? null : pl / 250,
        litSince: ls === 255 ? null : litSinceLabel(table.litSince[mid]),
        distanceToLitM: rm === 255 ? null : rm * 100,
      };
    }
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

const cached = new Map<string, Promise<BuildingElectrificationTable | null>>();

/** Fetch once per LGU (the active one unless given). Resolves null when the files are absent (place not processed yet). */
export function loadBuildingElectrification(base: string, slug: string = PLACE_SLUG): Promise<BuildingElectrificationTable | null> {
  return cachedByPlace(cached, slug, async () => {
    try {
      const [b, j] = await Promise.all([
        fetch(`${base}${placeFile('building_electrification.bin', slug)}`),
        fetch(`${base}${placeFile('building_electrification.json', slug)}`),
      ]);
      if (!b.ok || !j.ok) return null;
      return parseBuildingElectrification(await b.arrayBuffer(), (await j.json()) as BuildingElectrificationMeta);
    } catch {
      return null;
    }
  });
}
