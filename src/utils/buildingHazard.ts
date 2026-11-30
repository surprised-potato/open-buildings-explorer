/** Per-building hazard flags (building_hazard.bin, written by scripts/estimate_building_zonal_values.py).
 *  One byte per building, ids sorted as 16-byte UUIDs: bits 0-2 lowest storm-surge advisory reaching it
 *  (0 none, 1-4), bit 3 elevation below the low-lying threshold. */

import { findUuid, makeTableLoader, readTableHeader, uuidAt } from './buildingTable';

export const BUILDING_HAZARD_MAGIC = 0x44485a42;
export const LOW_LYING_BIT = 8;

export interface BuildingHazardMeta {
  surgeLabels: string[];
  lowLyingM: number;
  source?: string;
  note?: string;
}

export interface BuildingHazardTable {
  n: number;
  ids: Uint8Array;
  values: Uint8Array;
  meta: BuildingHazardMeta;
}

export interface BuildingHazard {
  /** 0 not reached, 1-4 lowest surge advisory (2-3 m ... over 5 m) that reaches the building. */
  surgeLevel: number;
  surgeLabel: string;
  lowLying: boolean;
  lowLyingM: number;
}

export function parseBuildingHazard(buf: ArrayBuffer, meta: BuildingHazardMeta): BuildingHazardTable {
  const n = readTableHeader(buf, BUILDING_HAZARD_MAGIC, 'building_hazard.bin');
  return {
    n,
    ids: new Uint8Array(buf, 16, n * 16),
    values: new Uint8Array(buf, 16 + n * 16, n),
    meta,
  };
}

export function lookupBuildingHazard(table: BuildingHazardTable, gersId: string): BuildingHazard | null {
  const mid = findUuid(table.ids, table.n, gersId);
  if (mid < 0) return null;
  const v = table.values[mid];
  const surgeLevel = v & 7;
  return {
    surgeLevel,
    surgeLabel: table.meta.surgeLabels[surgeLevel] ?? '',
    lowLying: (v & LOW_LYING_BIT) !== 0,
    lowLyingM: table.meta.lowLyingM,
  };
}

export function hazardIdAt(table: BuildingHazardTable, index: number): string {
  return uuidAt(table.ids, index);
}

/** 1..4 = storm surge advisory level, 5 = low-lying only (flood-prone), 0 = safe. */
export function hazardCodeAt(table: BuildingHazardTable, index: number): number {
  const v = table.values[index];
  const surge = v & 7;
  if (surge > 0) return surge;
  return (v & LOW_LYING_BIT) !== 0 ? 5 : 0;
}

/** Fetch once per LGU (the active one unless given). Resolves null when the files are absent. */
export const loadBuildingHazard = makeTableLoader('building_hazard.bin', 'building_hazard.json', parseBuildingHazard);
