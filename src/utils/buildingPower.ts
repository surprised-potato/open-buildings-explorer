/** Estimated electricity use per building (building_power.bin, written by scripts/estimate_building_power.py).
 *  Sorted 16-byte UUIDs, then a float32 demand weight, a u8 sales class and a u8 flags byte per building. The weight is a
 *  share of demand inside the class (people for homes, floor area x intensity otherwise); kWh per year is the weight times
 *  the factor of the LGU's utility from _region/power_use.json (scripts/calibrate_power_use.py), which spreads the
 *  utility's reported sales (NOSEPT 2022, NONECO PSPP) over its buildings. */

import { findUuid, makeTableLoader, readTableHeader } from './buildingTable';

export const BUILDING_POWER_MAGIC = 0x52575042;
export const POWER_CLASSES = ['residential', 'commercial', 'industrial', 'public'] as const;
export const FLAG_MILL = 1;
export const FLAG_DARK = 2;
export const FLAG_UNCERTAIN = 4;
export const FLAG_NO_PEOPLE = 8;

export interface BuildingPowerMeta {
  classes?: string[];
  note?: string;
}

export interface BuildingPowerTable {
  n: number;
  ids: Uint8Array;
  weights: Float32Array;
  classes: Uint8Array;
  flags: Uint8Array;
  meta: BuildingPowerMeta;
}

export interface BuildingPowerRow {
  weight: number;
  /** 0 residential, 1 commercial, 2 industrial, 3 public. */
  salesClass: number;
  flags: number;
}

export interface PowerUseUtility {
  factors: number[];
  weightSums: number[];
  mwh: number[];
  year: number;
  unallocatedMwh: number;
  assumedShares: boolean;
  lgus: string[];
}

export interface PowerUseLgu {
  utility: string | null;
  mwh: number[];
  totalMwh?: number;
  perBarangayMwh?: Record<string, number[]>;
}

export interface PowerUse {
  referenceYear: number | null;
  classes: string[];
  utilities: Record<string, PowerUseUtility>;
  lgus: Record<string, PowerUseLgu>;
  notes?: string[];
}

export function parseBuildingPower(buf: ArrayBuffer, meta: BuildingPowerMeta): BuildingPowerTable {
  const n = readTableHeader(buf, BUILDING_POWER_MAGIC, 'building_power.bin');
  return {
    n,
    ids: new Uint8Array(buf, 16, n * 16),
    weights: new Float32Array(buf, 16 + n * 16, n),
    classes: new Uint8Array(buf, 16 + n * 20, n),
    flags: new Uint8Array(buf, 16 + n * 21, n),
    meta,
  };
}

export function lookupBuildingPower(table: BuildingPowerTable, gersId: string): BuildingPowerRow | null {
  const i = findUuid(table.ids, table.n, gersId);
  if (i < 0) return null;
  return { weight: table.weights[i], salesClass: table.classes[i], flags: table.flags[i] };
}

export interface BuildingKwh {
  kwhPerYear: number;
  salesClass: string;
  utility: string;
  year: number | null;
  /** True when the class shares were assumed rather than reported for this utility. */
  assumedShares: boolean;
  flags: number;
}

/** kWh per year of one building, or null when its LGU has no utility totals or the building draws nothing. */
export function buildingKwh(row: BuildingPowerRow, use: PowerUse, lgu: string): BuildingKwh | null {
  const u = use.lgus[lgu]?.utility;
  const util = u ? use.utilities[u] : undefined;
  if (!u || !util) return null;
  return {
    kwhPerYear: row.weight * (util.factors[row.salesClass] ?? 0),
    salesClass: POWER_CLASSES[row.salesClass] ?? 'residential',
    utility: u,
    year: util.year,
    assumedShares: util.assumedShares,
    flags: row.flags,
  };
}

/** Two significant figures: the estimate is not more exact than that. */
export function roundKwh(kwh: number): number {
  if (kwh <= 0) return 0;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(kwh)) - 1);
  return Math.round(kwh / mag) * mag;
}

/** Fetch once per LGU. Resolves null when the files are absent. */
export const loadBuildingPower = makeTableLoader('building_power.bin', 'building_power.json', parseBuildingPower);

const useCache = new Map<string, Promise<PowerUse | null>>();

/** The province calibration file (public/data/_region/power_use.json). */
export function loadPowerUse(base: string): Promise<PowerUse | null> {
  let p = useCache.get(base);
  if (!p) {
    p = fetch(`${base}data/_region/power_use.json`)
      .then((r) => (r.ok ? (r.json() as Promise<PowerUse>) : null))
      .catch(() => null);
    useCache.set(base, p);
  }
  return p;
}
