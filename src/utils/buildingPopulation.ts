/** Estimated residents per building, written by scripts/estimate_building_population.py. Two estimates share
 *  one layout: building_population.bin ('psa': each barangay's PSA 2020 population spread over its buildings by
 *  the simulation's home weights) and building_population_worldpop.bin ('worldpop': each WorldPop 100 m cell's
 *  people split among the buildings in it, not rescaled to the census). Ids are sorted 16-byte UUIDs; lookup is
 *  a binary search. */

import type { PopulationSource } from '../layers/types';
import { PLACE_SLUG, placeFile } from './place';
import { cachedByPlace } from './placeCache';

export type { PopulationSource };

export const BUILDING_POPULATION_MAGIC = 0x504f5042;
export const AGE_BAND_LABELS: Record<string, string> = {
  age_0_4: 'Under 5',
  age_5_14: '5–14',
  age_15_24: '15–24',
  age_25_59: '25–59',
  age_60_plus: '60+',
};

export interface BarangayPopulation {
  population: number;
  buildings: number;
  buildings_with_residents: number;
  age_shares: Record<string, number>;
  /** Residents by lowest storm-surge advisory reaching their building: [none, 2-3 m, 3-4 m, 4-5 m, >5 m]. */
  surge_residents: number[];
  /** WorldPop-only estimate for the barangay (buildings plus cells holding no building). */
  worldpop?: number;
  worldpop_placed?: number;
}

export const POPULATION_SOURCE_LABELS: Record<PopulationSource, string> = {
  psa: 'Census-matched',
  worldpop: 'WorldPop',
};

export interface WorldPopEstimateMeta {
  source: string;
  method: string;
  note: string;
  file: string;
  population: number;
  placed: number;
  unplacedPopulation: number;
}

export interface BuildingPopulationMeta {
  source: string;
  method: string;
  note: string;
  residentScale: number;
  barangays: string[];
  ageBands: string[];
  surgeLabels: string[];
  perBarangay: Record<string, BarangayPopulation>;
  population: number;
  placed: number;
  unplacedPopulation: number;
  worldpop?: WorldPopEstimateMeta;
}

export interface BuildingPopulationTable {
  n: number;
  ids: Uint8Array;
  residents: Uint16Array;
  barangay: Uint16Array;
  meta: BuildingPopulationMeta;
  source: PopulationSource;
}

export interface BuildingPopulation {
  residents: number;
  barangay: string | null;
  /** Residents by age band (the barangay's age mix applied to this building). */
  byAge: Array<{ band: string; label: string; count: number }>;
}

export function parseBuildingPopulation(
  buf: ArrayBuffer,
  meta: BuildingPopulationMeta,
  source: PopulationSource = 'psa'
): BuildingPopulationTable {
  const head = new Uint32Array(buf, 0, 4);
  if (head[0] !== BUILDING_POPULATION_MAGIC) throw new Error('Bad building_population.bin magic');
  const n = head[2];
  const idsEnd = 16 + n * 16;
  // u16 arrays start right after the ids (16 + 16n is always 2-byte aligned).
  return {
    n,
    ids: new Uint8Array(buf, 16, n * 16),
    residents: new Uint16Array(buf.slice(idsEnd, idsEnd + n * 2)),
    barangay: new Uint16Array(buf.slice(idsEnd + n * 2, idsEnd + n * 4)),
    meta,
    source,
  };
}

export function uuidBytes(id: string): Uint8Array | null {
  const hex = id.replace(/-/g, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return null;
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" for entry i (the building tiles' feature id). */
export function idAt(table: BuildingPopulationTable, i: number): string {
  let hex = '';
  for (let k = 0; k < 16; k += 1) hex += table.ids[i * 16 + k].toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function residentsAt(table: BuildingPopulationTable, i: number): number {
  return table.residents[i] / table.meta.residentScale;
}

export function lookupBuildingPopulation(table: BuildingPopulationTable, gersId: string): BuildingPopulation | null {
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
      const residents = residentsAt(table, mid);
      const bi = table.barangay[mid];
      const barangay = bi === 0xffff ? null : (table.meta.barangays[bi] ?? null);
      const shares = barangay ? table.meta.perBarangay[barangay]?.age_shares ?? {} : {};
      return {
        residents,
        barangay,
        byAge: table.meta.ageBands.map((band) => ({
          band,
          label: AGE_BAND_LABELS[band] ?? band,
          count: residents * (shares[band] ?? 0),
        })),
      };
    }
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

const cached = new Map<string, Promise<BuildingPopulationTable | null>>();

const BIN_FILE: Record<PopulationSource, string> = {
  psa: 'building_population.bin',
  worldpop: 'building_population_worldpop.bin',
};

/** Fetch once per estimate and LGU (the active one unless given). Resolves null when the files are absent. */
export function loadBuildingPopulation(
  base: string,
  source: PopulationSource = 'psa',
  slug: string = PLACE_SLUG
): Promise<BuildingPopulationTable | null> {
  return cachedByPlace(cached, `${source}:${slug}`, async () => {
    try {
      const [b, j] = await Promise.all([
        fetch(`${base}${placeFile(BIN_FILE[source], slug)}`),
        fetch(`${base}${placeFile('building_population.json', slug)}`),
      ]);
      if (!b.ok || !j.ok) return null;
      return parseBuildingPopulation(await b.arrayBuffer(), (await j.json()) as BuildingPopulationMeta, source);
    } catch {
      return null;
    }
  });
}

/**
 * Non-residential building classes that must NOT hold residents.
 * Residential classes and `mixed_use` (e.g. shophouses / residential-over-retail)
 * remain habitable; pure commercial, industrial, civic, office, and institutional
 * buildings are excluded (0 residents).
 */
export const NON_RESIDENTIAL_CLASSES: string[] = [
  'commercial',
  'retail',
  'supermarket',
  'hotel',
  'resort',
  'office',
  'industrial',
  'warehouse',
  'factory',
  'manufacture',
  'civic',
  'public',
  'government',
  'institutional',
  'school',
  'education',
  'college',
  'university',
  'hospital',
  'healthcare',
  'clinic',
  'religious',
  'church',
  'cathedral',
  'chapel',
  'mosque',
  'temple',
  'agricultural',
  'farm',
  'barn',
  'greenhouse',
  'parking',
  'garage',
  'shed',
  'kiosk',
  'service',
  'transportation',
  'stadium',
  'sports_centre',
];

const NON_RES_SET = new Set(NON_RESIDENTIAL_CLASSES);

/** True for residential, mixed_use, and unclassified dwellings; false for commercial/industrial/civic/etc. */
export function isHabitableBuildingClass(bclass: string | null | undefined): boolean {
  if (!bclass) return true;
  return !NON_RES_SET.has(bclass.trim().toLowerCase());
}
