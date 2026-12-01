/** Estimated floors per building (building_floors.bin, written by scripts/estimate_building_floors.py).
 *  Sorted 16-byte UUIDs, then one byte of floors and one byte of rule id per building. Mapped floor counts and measured
 *  heights are kept; the rest comes from class, footprint, name and place-of-interest rules (scripts/floor_rules.py). */

import { findUuid, makeTableLoader, readTableHeader } from './buildingTable';

export const BUILDING_FLOORS_MAGIC = 0x524c4642;

export interface BuildingFloorsMeta {
  rules: string[];
  note?: string;
}

export interface BuildingFloorsTable {
  n: number;
  ids: Uint8Array;
  floors: Uint8Array;
  rules: Uint8Array;
  meta: BuildingFloorsMeta;
}

export interface BuildingFloors {
  floors: number;
  /** Rule id name, e.g. "name_single", "measured_floors". */
  rule: string;
}

/** Plain-language reason shown in the inspector. */
export const FLOOR_RULE_TEXT: Record<string, string> = {
  measured_floors: 'mapped floor count',
  measured_height: 'measured height',
  name_single: 'name says one tall hall (market, gym, church, warehouse ...)',
  poi_single: 'place of interest says one tall hall',
  class_single: 'this kind of building is one storey',
  tiny_shop: 'very small shop',
  shophouse: 'small shop-house',
  big_box: 'large shop, one or two storeys',
  school: 'school footprint',
  civic: 'civic footprint',
  health: 'clinic or hospital footprint',
  higher_ed: 'college footprint',
  fast_food: 'fast-food outlet',
  legacy: 'height ÷ 3.2 m',
  mall_keep: 'mall: height ÷ 3.2 m',
  commercial: 'shop footprint',
};

export function parseBuildingFloors(buf: ArrayBuffer, meta: BuildingFloorsMeta): BuildingFloorsTable {
  const n = readTableHeader(buf, BUILDING_FLOORS_MAGIC, 'building_floors.bin');
  return {
    n,
    ids: new Uint8Array(buf, 16, n * 16),
    floors: new Uint8Array(buf, 16 + n * 16, n),
    rules: new Uint8Array(buf, 16 + n * 17, n),
    meta,
  };
}

export function lookupBuildingFloors(table: BuildingFloorsTable, gersId: string): BuildingFloors | null {
  const i = findUuid(table.ids, table.n, gersId);
  if (i < 0) return null;
  return { floors: table.floors[i], rule: table.meta.rules[table.rules[i]] ?? 'legacy' };
}

/** Fetch once per LGU (the active one unless given). Resolves null when the files are absent. */
export const loadBuildingFloors = makeTableLoader('building_floors.bin', 'building_floors.json', parseBuildingFloors);
