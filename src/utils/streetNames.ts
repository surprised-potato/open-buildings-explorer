/** Street-name key shared with the data pipeline: a port of `normalize_street` in scripts/estimate_building_zonal_values.py. */
const SUFFIX = /\b(STREET|ST|AVENUE|AVE|ROAD|RD|BOULEVARD|BLVD|HIGHWAY|HWY|DRIVE|DR|EXTENSION|EXT|NATIONAL|NAT|THE|OF|DEL|DE|GEN|GENERAL|SUBDIVISION|SUBD|VILLAGE)\b/g;

/** 'A. Locsin St.' / 'LOCSIN STREET' -> 'LOCSIN'; ordinals kept ('17TH STREET' -> '17TH'). */
export function normalizeStreet(name: string): string {
  const s = name
    .toUpperCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(SUFFIX, ' ');
  return s
    .split(/\s+/)
    .filter((t) => t.length > 1 || /^\d$/.test(t))
    .join(' ');
}
