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
import { BARANGAY_RACES, BARANGAY_YEAR, LATEST_YEAR, MULTI_SEAT, PARTY_MAP_RACES, type RaceId } from '../reports/elections';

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

// ------------------------------------------------------------ party map: LGUs or barangays by who led a race
/**
 * Colour by national party, by local alliance (UNEGA, ATUN, Love Negros: alone, on a ticket or as reported), or by the
 * race winner's share of the votes (single-seat races; sequential).
 */
export type PartyMode = 'party' | 'alliance' | 'share';
export type PartyLevel = 'lgu' | 'barangay';
export interface PartyChoice {
  year: string;
  race: RaceId;
  mode: PartyMode;
  /** Barangays only for 2025 (precinct returns); every other year is counted per LGU. */
  level: PartyLevel;
}
/** "party:2025:mayor", "alliance:2013:mayor", "share:2025:mayor@barangay" → the choice, else null. */
export function parsePartyChoice(choice: string | null | undefined): PartyChoice | null {
  const m = /^(party|alliance|share):(\d{4}):([a-z-]+)(?:@(lgu|barangay))?$/.exec(choice ?? '');
  if (!m || !(PARTY_MAP_RACES as string[]).includes(m[3])) return null;
  const race = m[3] as RaceId;
  const mode = m[1] === 'share' && MULTI_SEAT.has(race) ? 'party' : (m[1] as PartyMode);
  const level: PartyLevel = m[4] === 'barangay' && m[2] === BARANGAY_YEAR && (BARANGAY_RACES as string[]).includes(race) ? 'barangay' : 'lgu';
  return { year: m[2], race, mode, level };
}
export const partyChoice = (year: string, race: RaceId, mode: PartyMode = 'party', level: PartyLevel = 'lgu') =>
  `${mode}:${year}:${race}${level === 'barangay' ? '@barangay' : ''}`;
export const DEFAULT_PARTY_CHOICE = partyChoice(LATEST_YEAR, 'mayor');

/**
 * Whether the lens map shows election results, and at what level. While it does the map is locked to that level:
 * at LGU level barangay borders go off and a click opens the LGU; at barangay level (2025 only) a click opens the
 * barangay. Null for every other lens.
 */
export function electionLockLevel(choice: string | null | undefined): PartyLevel | null {
  const pc = parsePartyChoice(choice);
  if (pc) return pc.level;
  const [id, lv] = (choice ?? '').split('@');
  const ind = INDICATOR_BY_ID.get(id);
  if (ind?.lens === 'elections-barangay') return 'barangay';
  const election = ind ? ind.lens === 'elections' || ind.lens === 'national-vote' : /^(vote-|mayor-party-|mayors-won-)/.test(id);
  if (!election) return null;
  return ind && parseLensMapChoice(choice).level === 'barangay' ? 'barangay' : lv === 'barangay' && !ind ? 'barangay' : 'lgu';
}
export const isElectionChoice = (choice: string | null | undefined) => electionLockLevel(choice) !== null;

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
