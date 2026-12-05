/**
 * Lens map: any registry indicator drawn on the main map at one of its levels: barangays, LGUs, congressional
 * districts or utility areas. Classes are computed over all units of that level in the province, so colours mean the
 * same everywhere. Districts and utility areas colour their member LGUs' outlines with the group's value. An
 * indicator is never drawn below its native unit (registry `levels`).
 *
 * The stored choice is "indicator" (its default level) or "indicator@level".
 */
import { useSyncExternalStore } from 'react';
import { INDICATORS, INDICATOR_BY_ID, formatIndicator, type Indicator, type Level } from './registry';
import { classOf, quantileBreaks } from './rankings';
import { loadProvince, type ProvinceData } from '../reports/units';
import { DATA_BASE } from '../utils/appBase';
import { LATEST_YEAR, PARTY_MAP_RACES, type RaceId } from '../reports/elections';

export const DEFAULT_LENS_MAP_INDICATOR = 'poverty';

/** Every indicator that exists below the province can be mapped (a function: candidate and party indicators are
 *  registered when the province loads). */
export const mapIndicators = (): Indicator[] => INDICATORS.filter((i) => i.levels.length > 0);

const LEVEL_ORDER: Level[] = ['barangay', 'lgu', 'district', 'utility'];
export const LENS_MAP_LEVEL_LABELS: Record<Level, string> = { barangay: 'Barangays', lgu: 'LGUs', district: 'Districts', utility: 'Utility areas' };

/** Levels an indicator can be drawn at, small to large. */
export const lensMapLevels = (ind: Indicator): Level[] => LEVEL_ORDER.filter((l) => ind.levels.includes(l));

/** Default level: the smallest level it is ranked at, else the smallest it exists at. */
export const lensMapLevel = (ind: Indicator): Level =>
  LEVEL_ORDER.find((l) => ind.rankAt.includes(l)) ?? lensMapLevels(ind)[0] ?? 'lgu';

/** "id" or "id@level" → indicator and level (the default level when missing or not allowed). */
export function parseLensMapChoice(choice: string | null | undefined): { indicator: Indicator; level: Level } {
  const [id, lv] = (choice ?? '').split('@');
  const indicator = INDICATOR_BY_ID.get(id) ?? INDICATOR_BY_ID.get(DEFAULT_LENS_MAP_INDICATOR)!;
  const level = lv && indicator.levels.includes(lv as Level) ? (lv as Level) : lensMapLevel(indicator);
  return { indicator, level };
}

export const lensMapChoice = (id: string, level?: Level) => (level ? `${id}@${level}` : id);

// ------------------------------------------------------------ party map: LGUs coloured by the leading party in a race
/** Colour LGUs by national party, or by local alliance (UNEGA, ATUN: alone or on a ticket). */
export type PartyMode = 'party' | 'alliance';
/** "party:2025:mayor" or "alliance:2025:mayor" → year, race and mode, else null. */
export function parsePartyChoice(choice: string | null | undefined): { year: string; race: RaceId; mode: PartyMode } | null {
  const m = /^(party|alliance):(\d{4}):([a-z-]+)$/.exec(choice ?? '');
  return m && (PARTY_MAP_RACES as string[]).includes(m[3]) ? { year: m[2], race: m[3] as RaceId, mode: m[1] as PartyMode } : null;
}
export const partyChoice = (year: string, race: RaceId, mode: PartyMode = 'party') => `${mode}:${year}:${race}`;
export const DEFAULT_PARTY_CHOICE = partyChoice(LATEST_YEAR, 'mayor');

/** True when the lens map shows election results (a party map, or an indicator from the two election lenses). While it
 *  does, the map is locked to LGUs: barangay borders go off and a click opens the LGU's election inspector. */
export function isElectionChoice(choice: string | null | undefined): boolean {
  if (parsePartyChoice(choice)) return true;
  const id = (choice ?? '').split('@')[0];
  const ind = INDICATOR_BY_ID.get(id);
  return ind ? ind.lens === 'elections' || ind.lens === 'national-vote' : /^(vote-|mayor-party-|mayors-won-)/.test(id);
}

export interface LensMapData {
  indicator: Indicator;
  level: Level;
  /** Class breaks (4, for 5 classes), low to high. */
  breaks: number[];
  /** Value by feature key: "lgu/barangay" at barangay level, the LGU slug otherwise (a group's value on each member). */
  values: Map<string, number | null>;
}

// ------------------------------------------------------------ province, loaded once and shared
let province: ProvinceData | null = null;
let loading: Promise<ProvinceData> | null = null;
const listeners = new Set<() => void>();

export function ensureLensMapProvince(load: () => Promise<ProvinceData> = () => loadProvince(DATA_BASE)): Promise<ProvinceData> {
  if (province) return Promise.resolve(province);
  loading ??= load().then(
    (p) => {
      province = p;
      cache.clear();
      for (const l of listeners) l();
      return p;
    },
    (e: unknown) => {
      loading = null;
      throw e;
    }
  );
  return loading;
}

export const lensMapProvince = () => province;

/** Re-render when the province has loaded. */
export function useLensMapProvince(): ProvinceData | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => province,
    () => null
  );
}

// ------------------------------------------------------------ values and classes
const cache = new Map<string, LensMapData>();

export function lensMapData(choice: string | null | undefined, p: ProvinceData | null = province): LensMapData | null {
  const { indicator, level } = parseLensMapChoice(choice);
  if (!p) return null;
  const key = `${indicator.id}@${level}`;
  const hit = cache.get(key);
  if (hit && p === province) return hit;
  const values = new Map<string, number | null>();
  let unitValues: Array<number | null>;
  if (level === 'barangay' || level === 'lgu') {
    const units = level === 'barangay' ? p.barangays : p.lgus;
    for (const u of units) values.set(level === 'barangay' ? `${u.lgu}/${u.name}` : u.lgu!, indicator.get(u));
    unitValues = [...values.values()];
  } else {
    const groups = level === 'district' ? p.districts : p.utilities;
    unitValues = groups.map((g) => indicator.get(g));
    groups.forEach((g, i) => g.children.forEach((c) => values.set(c.lgu!, unitValues[i])));
  }
  const data: LensMapData = { indicator, level, breaks: quantileBreaks(unitValues), values };
  if (p === province) cache.set(key, data);
  return data;
}

/** Colour of each feature key: a MapLibre `match` over the keys, grey where there is no value. */
export function lensMapColorExpression(data: LensMapData, ramp: string[], none: string): unknown {
  const pairs: unknown[] = [];
  for (const [key, v] of data.values) if (v !== null) pairs.push(key, ramp[classOf(v, data.breaks)]);
  const key = data.level === 'barangay' ? ['concat', ['get', 'lgu'], '/', ['get', 'name']] : ['get', 'lgu'];
  return pairs.length ? ['match', key, ...pairs, none] : none;
}

/** Legend rows for the five classes, low to high. */
export function lensMapLegendLabels(data: LensMapData): string[] {
  const f = (v: number) => formatIndicator(data.indicator, v, false);
  const b = data.breaks;
  if (!b.length) return [];
  return [`Under ${f(b[0])}`, `${f(b[0])} to ${f(b[1])}`, `${f(b[1])} to ${f(b[2])}`, `${f(b[2])} to ${f(b[3])}`, `${f(b[3])} or more`];
}
