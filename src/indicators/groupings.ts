/**
 * Groupings of LGUs above the LGU level. Each one partitions the 32 LGUs, so every LGU figure rolls up to them by
 * the same rule it rolls up to the province.
 *
 * Congressional districts: Wikipedia, "Legislative districts of Negros Occidental" (read 2026-12-04; members of the
 * 20th Congress), with Bacolod City as its own lone district.
 * Utility franchise areas: the LGU-to-utility table in _region/power_use.json (NOSEPT 2022 Table 13.1A).
 */

export type GroupLevel = 'district' | 'utility';

export interface Group {
  id: string;
  level: GroupLevel;
  name: string;
  lgus: string[];
}

export const DISTRICTS: Group[] = [
  { id: 'bacolod-lone', level: 'district', name: 'Bacolod (lone district)', lgus: ['bacolod'] },
  { id: 'district-1', level: 'district', name: '1st District', lgus: ['calatrava', 'escalante', 'salvador-benedicto', 'san-carlos', 'toboso'] },
  { id: 'district-2', level: 'district', name: '2nd District', lgus: ['cadiz', 'manapla', 'sagay'] },
  { id: 'district-3', level: 'district', name: '3rd District', lgus: ['enrique-b-magalona', 'murcia', 'silay', 'talisay', 'victorias'] },
  { id: 'district-4', level: 'district', name: '4th District', lgus: ['bago', 'la-carlota', 'pontevedra', 'pulupandan', 'san-enrique', 'valladolid'] },
  { id: 'district-5', level: 'district', name: '5th District', lgus: ['binalbagan', 'himamaylan', 'hinigaran', 'isabela', 'la-castellana', 'moises-padilla'] },
  { id: 'district-6', level: 'district', name: '6th District', lgus: ['candoni', 'cauayan', 'hinoba-an', 'ilog', 'kabankalan', 'sipalay'] },
];

export const UTILITY_NAMES: Record<string, string> = {
  CENECO: 'CENECO (Central Negros)',
  NOCECO: 'NOCECO (Negros Occidental)',
  NONECO: 'NONECO (Northern Negros)',
};

/** Utility areas from power_use.json's `utilities` (id → its LGUs). */
export function utilityGroups(utilities: Record<string, { lgus: string[] }> | null | undefined): Group[] {
  return Object.entries(utilities ?? {})
    .map(([id, u]) => ({ id, level: 'utility' as const, name: UTILITY_NAMES[id] ?? id, lgus: [...u.lgus] }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export const GROUP_LEVEL_LABELS: Record<GroupLevel, { one: string; many: string }> = {
  district: { one: 'District', many: 'Districts' },
  utility: { one: 'Utility area', many: 'Utility areas' },
};
