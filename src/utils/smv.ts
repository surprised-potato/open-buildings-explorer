/**
 * Bacolod City's proposed 2028 Schedule of Market Values (SMV): street rows, residential subdivisions, agricultural,
 * building, condominium and cemetery schedules, with a per-barangay summary for the lens. These are PROPOSED values,
 * not adopted ones, and are a separate schedule from the BIR zonal values.
 */
import { placeFile, PLACE_SLUG } from './place';
import { cachedByPlace } from './placeCache';
import { normalizeStreet } from './streetNames';
import type { BirZonalEntry } from './birZonal';

export const SMV_CAVEAT = 'Proposed 2028 values, not yet adopted. BIR zonal values are a separate schedule.';

export interface SmvUrbanRow {
  street: string;
  from_to: string;
  barangays: string[];
  barangays_raw: string;
  /** Block heading for the barangays listed by name (the last part of the schedule); null for numbered barangays. */
  zone: string | null;
  smv2017: number | null;
  subclass: string;
  smv2028: number | null;
  street_key: string;
}

export interface SmvSubdivision {
  name: string;
  zone: string | null;
  barangays: string[];
  smv2017: number | null;
  smv2028: number | null;
}

export interface SmvFile {
  meta: {
    source: string;
    source_url: string;
    status: string;
    note: string;
    downloaded: string;
    agri_unit: string;
    not_published: string[];
    counts: Record<string, number>;
  };
  subclass: {
    residential: Record<string, number | null>;
    commercial: Record<string, { smv2028: number | null; smv2017: number | null; change: string }>;
    industrial: Record<string, number | null>;
  };
  urban: SmvUrbanRow[];
  subdivisions: SmvSubdivision[];
  agri: Array<{ class: string; subclass: string; smv2017: number | null; smv2028: number | null; note?: string }>;
  buildings: Array<{ type_code: string; type: string; subclass: string; cost_per_m2: number | null }>;
  accessories: Array<{ group: string; code: string; description: string; value: number | null; unit: string }>;
  condos: Array<{ developer: string; project: string; unit: string; floor_area_m2: number; selling_price: number | null; smv_per_m2: number | null }>;
  cemeteries: Array<{ park: string; category: string; item: string; size: string | null; smv2017: number | null; smv2028: number | null; other_numbers?: string[] }>;
  banoceh: Array<{ street: string; from_to: string; barangay: string; subclass: string; smv2017: number | null; bir2023: number | null; smv2028: number | null }>;
}

/** barangay_smv.json: per barangay, the street rows' and subdivisions' 2028 values (and the values themselves). */
export interface SmvBlock {
  n: number;
  min2028: number;
  median2028: number;
  max2028: number;
  median2017: number | null;
  change_pct: number | null;
  v28: number[];
  v17: number[];
  chg: number[];
}
export interface BarangaySmvData {
  source: string;
  status: string;
  unit: string;
  barangays: Record<string, { com: SmvBlock | null; subd: SmvBlock | null; by_subclass: Record<string, number> }>;
}

const cache = new Map<string, Promise<SmvFile | null>>();

/** The whole schedule for an LGU (null when the LGU has none: only Bacolod City does). */
export function loadSmv(base: string, slug: string = PLACE_SLUG): Promise<SmvFile | null> {
  return cachedByPlace(cache, `smv:${slug}`, async () => {
    try {
      const r = await fetch(`${base}${placeFile('smv_2028.json', slug)}`);
      if (!r.ok) return null;
      const j = (await r.json()) as SmvFile;
      return j && Array.isArray(j.urban) ? j : null;
    } catch {
      return null;
    }
  });
}

export const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Street rows of a barangay (rows listing several barangays appear in each). */
export function smvRowsFor(file: SmvFile, barangay: string): SmvUrbanRow[] {
  return file.urban.filter((r) => r.barangays.includes(barangay));
}

export function smvSubdivisionsFor(file: SmvFile, barangay: string): SmvSubdivision[] {
  return file.subdivisions.filter((r) => r.barangays.includes(barangay));
}

export const changePct = (smv2017: number | null, smv2028: number | null): number | null =>
  smv2017 && smv2028 ? (smv2028 / smv2017 - 1) * 100 : null;

export interface SmvStreetLine extends SmvUrbanRow {
  changePct: number | null;
  /** BIR commercial zonal value on the same street name in this barangay (median when several rows), if any. */
  birCommercial: number | null;
  /** BIR residential zonal value on the same street name, if any. */
  birResidential: number | null;
}

/** Each SMV street row of a barangay with its % change since 2017 and the BIR zonal values on the same street. */
export function compareWithBir(rows: SmvUrbanRow[], bir: BirZonalEntry[] | undefined): SmvStreetLine[] {
  const byStreet = new Map<string, { com: number[]; res: number[] }>();
  for (const e of bir ?? []) {
    const k = normalizeStreet(e.street);
    const cur = byStreet.get(k) ?? { com: [], res: [] };
    if (e.group === 'commercial') cur.com.push(e.value);
    if (e.group === 'residential') cur.res.push(e.value);
    byStreet.set(k, cur);
  }
  return rows.map((r) => {
    const hit = byStreet.get(normalizeStreet(r.street));
    return { ...r, changePct: changePct(r.smv2017, r.smv2028), birCommercial: hit ? median(hit.com) : null, birResidential: hit ? median(hit.res) : null };
  });
}

/** Median 2028 SMV on a street name across all its rows (for the road and building inspectors). */
export function smvForStreet(file: SmvFile, street: string, barangay?: string): { median2028: number; median2017: number | null; rows: SmvUrbanRow[] } | null {
  const key = normalizeStreet(street);
  if (!key) return null;
  let rows = file.urban.filter((r) => r.street_key === key || normalizeStreet(r.street) === key);
  if (barangay) {
    const here = rows.filter((r) => r.barangays.includes(barangay));
    if (here.length) rows = here;
  }
  const v28 = rows.map((r) => r.smv2028).filter((v): v is number => !!v);
  if (!v28.length) return null;
  return { median2028: median(v28) as number, median2017: median(rows.map((r) => r.smv2017).filter((v): v is number => !!v)), rows };
}

export function smvStreetsToCsv(rows: SmvStreetLine[]): string {
  const cell = (v: string | number | null) => (v === null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [
    'street,stretch,barangays,subclass,smv_2017,smv_2028,change_pct,bir_commercial,bir_residential',
    ...rows.map((r) => [r.street, r.from_to, r.barangays.join('; '), r.subclass, r.smv2017, r.smv2028, r.changePct === null ? null : r.changePct.toFixed(1), r.birCommercial, r.birResidential].map(cell).join(',')),
  ].join('\n');
}

/** The building map's land-value bands (Land value and SMV 2028 colourings, buildingsLayer.ts), for dots in tables. */
const BAND_BREAKS = [500, 1500, 4000, 10000, 25000];
const BAND_COLORS = ['#1e3a5f', '#0d9488', '#10b981', '#eab308', '#f97316', '#ef4444'];
export function landValueBandColor(value: number): string {
  let i = 0;
  while (i < BAND_BREAKS.length && value >= BAND_BREAKS[i]) i += 1;
  return BAND_COLORS[i];
}
