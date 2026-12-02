/** Estimated residents per building, written by scripts/estimate_building_population.py. Two estimates share
 *  one layout: building_population.bin ('psa': each barangay's PSA 2024 POPCEN population spread over its buildings by
 *  the simulation's home weights) and building_population_worldpop.bin ('worldpop': each WorldPop 100 m cell's
 *  people split among the buildings in it, not rescaled to the census). Ids are sorted 16-byte UUIDs; lookup is
 *  a binary search. */

import type { PopulationSource } from '../layers/types';
import { PLACE_SLUG } from './place';
import { findUuid, makeTableLoader, readTableHeader, uuidAt } from './buildingTable';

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
  const n = readTableHeader(buf, BUILDING_POPULATION_MAGIC, 'building_population.bin');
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

/** "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" for entry i (the building tiles' feature id). */
export function idAt(table: BuildingPopulationTable, i: number): string {
  return uuidAt(table.ids, i);
}

export function residentsAt(table: BuildingPopulationTable, i: number): number {
  return table.residents[i] / table.meta.residentScale;
}

export function lookupBuildingPopulation(table: BuildingPopulationTable, gersId: string): BuildingPopulation | null {
  const mid = findUuid(table.ids, table.n, gersId);
  if (mid < 0) return null;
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

const LOADERS: Record<PopulationSource, (base: string, slug?: string) => Promise<BuildingPopulationTable | null>> = {
  psa: makeTableLoader('building_population.bin', 'building_population.json', (buf, meta: BuildingPopulationMeta) =>
    parseBuildingPopulation(buf, meta, 'psa')
  ),
  worldpop: makeTableLoader('building_population_worldpop.bin', 'building_population.json', (buf, meta: BuildingPopulationMeta) =>
    parseBuildingPopulation(buf, meta, 'worldpop')
  ),
};

/** Fetch once per estimate and LGU (the active one unless given). Resolves null when the files are absent. */
export function loadBuildingPopulation(
  base: string,
  source: PopulationSource = 'psa',
  slug: string = PLACE_SLUG
): Promise<BuildingPopulationTable | null> {
  return LOADERS[source](base, slug);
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
