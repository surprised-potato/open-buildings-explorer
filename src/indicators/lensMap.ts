/**
 * Lens map: any registry indicator drawn on the main map. An indicator ranked at barangay level colours the
 * barangays (classes over all barangays of the province, so colours mean the same everywhere); any other colours
 * the LGUs, since its barangay values would only show the rule that spread an LGU figure.
 */
import { useSyncExternalStore } from 'react';
import { INDICATORS, INDICATOR_BY_ID, formatIndicator, type Indicator } from './registry';
import { classOf, quantileBreaks } from './rankings';
import { loadProvince, type ProvinceData } from '../reports/units';
import { DATA_BASE } from '../utils/appBase';

export const DEFAULT_LENS_MAP_INDICATOR = 'poverty';

/** Every indicator that has an LGU value can be mapped. */
export const MAP_INDICATORS: Indicator[] = INDICATORS.filter((i) => i.levels.includes('lgu'));

export const lensMapLevel = (ind: Indicator): 'barangay' | 'lgu' => (ind.rankAt.includes('barangay') ? 'barangay' : 'lgu');

export interface LensMapData {
  indicator: Indicator;
  level: 'barangay' | 'lgu';
  /** Class breaks (4, for 5 classes), low to high. */
  breaks: number[];
  /** Value by feature key: "lgu/barangay" at barangay level, "lgu" at LGU level. */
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

export function lensMapData(indicatorId: string | null | undefined, p: ProvinceData | null = province): LensMapData | null {
  const indicator = INDICATOR_BY_ID.get(indicatorId ?? '') ?? INDICATOR_BY_ID.get(DEFAULT_LENS_MAP_INDICATOR)!;
  if (!p) return null;
  const hit = cache.get(indicator.id);
  if (hit && p === province) return hit;
  const level = lensMapLevel(indicator);
  const units = level === 'barangay' ? p.barangays : p.lgus;
  const values = new Map(units.map((u) => [level === 'barangay' ? `${u.lgu}/${u.name}` : u.lgu!, indicator.get(u)]));
  const data: LensMapData = { indicator, level, breaks: quantileBreaks([...values.values()]), values };
  if (p === province) cache.set(indicator.id, data);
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
