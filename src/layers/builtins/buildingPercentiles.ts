/**
 * Province-wide percentile cut points of the numeric building attributes (public/data/_region/building_percentiles.json,
 * scripts/build_building_percentiles.py), for colouring buildings by percentile: every building takes the colour of
 * the band of buildings it falls in, the same across the province. Tied cut points (most buildings are estimated at
 * one storey) merge their bands, so a band can cover more than 20%.
 */
import { useSyncExternalStore } from 'react';
import type { BuildingColorMode, PopulationSource } from '../types';
import { rampColor } from '../../indicators/lensMap';
import { DATA_BASE } from '../../utils/appBase';

export type BuildingPctAttr = 'height' | 'res' | 'res_wp' | 'zv';
export interface BuildingPercentiles {
  buildings: number;
  height?: { deciles: number[]; n: number };
  res?: { deciles: number[]; n: number };
  res_wp?: { deciles: number[]; n: number };
  zv?: { deciles: number[]; n: number };
}

/** The colourings that can be shown by percentile, and the attribute each reads. */
export function buildingPctAttr(mode: BuildingColorMode, populationSource: PopulationSource = 'worldpop'): BuildingPctAttr | null {
  if (mode === 'height') return 'height';
  if (mode === 'population') return populationSource === 'worldpop' ? 'res_wp' : 'res';
  if (mode === 'landValue') return 'zv';
  return null;
}

export interface PctBand {
  /** Value range [from, to): from is null for the lowest band, to is null for the highest. */
  from: number | null;
  to: number | null;
  /** Percentile range covered. */
  pFrom: number;
  pTo: number;
}

/** Bands of 20% from the deciles (cut points at the 20th, 40th, 60th and 80th percentiles), tied cut points merged. */
export function percentileBands(deciles: number[]): PctBand[] {
  const cuts = [deciles[1], deciles[3], deciles[5], deciles[7]].map((v, i) => ({ v, p: 20 * (i + 1) }));
  const unique: Array<{ v: number; p: number }> = [];
  for (const c of cuts) {
    if (c.v === undefined || !Number.isFinite(c.v)) continue;
    const last = unique[unique.length - 1];
    // A tied cut point is dropped: the share below it is still the first one's, and the band above it grows.
    if (!last || c.v > last.v) unique.push({ ...c });
  }
  const bands: PctBand[] = [];
  let from: number | null = null;
  let pFrom = 0;
  for (const c of unique) {
    bands.push({ from, to: c.v, pFrom, pTo: c.p });
    from = c.v;
    pFrom = c.p;
  }
  bands.push({ from, to: null, pFrom, pTo: 100 });
  return bands;
}

/** Colour of a band: the ramp at the middle of the percentile range it covers. */
export const bandColor = (b: PctBand, ramp: string[]) => rampColor(ramp, (b.pFrom + b.pTo) / 200);

/** MapLibre `step` over a value expression: one colour per band; `below` for values under 0 (no data). */
export function percentileStepExpression(value: unknown, deciles: number[], ramp: string[], below: string): unknown[] {
  const bands = percentileBands(deciles);
  const expr: unknown[] = ['step', value, below, 0, bandColor(bands[0], ramp)];
  for (const b of bands.slice(1)) expr.push(b.from, bandColor(b, ramp));
  return expr;
}

/** "Bottom 20%" / "20–60%" / "Top 20%" for a band. */
export function bandLabel(b: PctBand): string {
  if (b.pFrom === 0) return `Bottom ${b.pTo}%`;
  if (b.pTo === 100) return `Top ${100 - b.pFrom}%`;
  return `${b.pFrom}–${b.pTo}%`;
}

// ------------------------------------------------------------ loaded once and shared
let loaded: BuildingPercentiles | null = null;
let loading: Promise<BuildingPercentiles | null> | null = null;
const listeners = new Set<() => void>();

export function loadBuildingPercentiles(base: string = DATA_BASE): Promise<BuildingPercentiles | null> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= fetch(`${base}data/_region/building_percentiles.json`)
    .then((r) => (r.ok ? (r.json() as Promise<BuildingPercentiles>) : null))
    .then((d) => {
      loaded = d;
      for (const l of listeners) l();
      return d;
    })
    .catch(() => {
      loading = null;
      return null;
    });
  return loading;
}

export const buildingPercentiles = () => loaded;

/** Re-render when the cut points have loaded. */
export function useBuildingPercentiles(): BuildingPercentiles | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => loaded,
    () => null
  );
}
