/**
 * BIR zonal value schedule rows per barangay (bir_zonal_entries.json, one file per LGU), for the barangay
 * inspector's street table. Zonal values are the BIR's tax floor per street and vicinity, not market prices.
 */
import { placeFile, PLACE_SLUG } from './place';
import { cachedByPlace } from './placeCache';
import { seqSteps } from '../theme/palette';

export interface BirZonalEntry {
  street: string;
  vicinity: string;
  /** BIR classification code: RR, RC, CR, … */
  code: string;
  group: 'residential' | 'commercial' | 'agricultural' | 'industrial' | 'institutional' | 'other';
  /** PHP per square metre. */
  value: number;
  /** The street's name is also a named road in the OSM network; absent when street names were not built. */
  mapped?: boolean;
}

export interface BirZonalFile {
  source: string;
  department_order: string | null;
  revision: string | null;
  /** ISO date the schedule took effect. */
  effectivity: string | null;
  barangays: Record<string, BirZonalEntry[]>;
}

const cache = new Map<string, Promise<BirZonalFile | null>>();

/** The LGU's schedule rows, once per LGU; null where there is no BIR workbook for it. */
export function loadBirZonal(base: string, slug: string = PLACE_SLUG): Promise<BirZonalFile | null> {
  return cachedByPlace(cache, `bir:${slug}`, async () => {
    try {
      const r = await fetch(`${base}${placeFile('bir_zonal_entries.json', slug)}`);
      if (!r.ok) return null;
      const j = (await r.json()) as BirZonalFile;
      return j && typeof j === 'object' && j.barangays ? j : null;
    } catch {
      return null;
    }
  });
}

export interface BirZonalSummary {
  entries: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  /** Most common classification code among the rows, e.g. RR. */
  topCode: string | null;
  /** Rows whose street is also drawn on the map, and distinct streets overall. */
  mappedStreets: number;
  streets: number;
}

function median(sorted: number[]): number {
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

/** Figures for a barangay's rows; `residentialOnly` keeps just the residential group. */
export function summarizeEntries(rows: BirZonalEntry[], residentialOnly = false): BirZonalSummary {
  const use = residentialOnly ? rows.filter((r) => r.group === 'residential') : rows;
  const values = use.map((r) => r.value).sort((a, b) => a - b);
  const codes = new Map<string, number>();
  for (const r of use) codes.set(r.code, (codes.get(r.code) ?? 0) + 1);
  const topCode = [...codes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const streets = new Map<string, boolean>();
  for (const r of use) streets.set(r.street, (streets.get(r.street) ?? false) || r.mapped === true);
  return {
    entries: use.length,
    mean: values.length ? values.reduce((s, v) => s + v, 0) / values.length : null,
    median: values.length ? median(values) : null,
    min: values.length ? values[0] : null,
    max: values.length ? values[values.length - 1] : null,
    topCode,
    mappedStreets: [...streets.values()].filter(Boolean).length,
    streets: streets.size,
  };
}

/** Same breakpoints and ramp as the Residential Land Value choropleth, so a row's dot matches the map. */
const DOT_BREAKS = [1500, 3000, 6000, 12000, 20000];
const DOT_COLORS = seqSteps(DOT_BREAKS.length, 'dark');

export function zonalDotColor(value: number): string {
  let i = 0;
  while (i + 1 < DOT_BREAKS.length && value >= DOT_BREAKS[i + 1]) i += 1;
  return DOT_COLORS[i];
}

const csvCell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** CSV of the rows: street, vicinity, class, group, PHP/m². */
export function entriesToCsv(rows: BirZonalEntry[]): string {
  return [
    'street,vicinity,class,group,php_per_sqm',
    ...rows.map((r) => [r.street, r.vicinity, r.code, r.group, r.value].map(csvCell).join(',')),
  ].join('\n');
}
