/**
 * Which lens view is on, and the map state to go back to. Lenses come in three levels (tiers): LGU and barangay lenses
 * colour the map by an indicator drawn at that level, building lenses colour the 3D buildings. The tier also decides
 * what a map click opens (lensViews.ts lensClickLevel).
 *
 * The snapshot is taken once, when you leave the normal view, so hopping between lenses and then pressing "Normal
 * view" restores the layers, building colours and lens map you had before any lens. Each lens remembers the last
 * indicator you drew in it at each level this session.
 */
import { useSyncExternalStore } from 'react';
import type { BarangayChoroplethMetric, BuildingColorMode, RoadInventoryColorBy } from '../layers/types';
import type { LensId } from './registry';

export type LensTier = 'lgu' | 'barangay' | 'building';
/** How lens maps, numeric building colourings and the inspector bars show a value: its percentile among the units
 *  of its level (5 bands of 20%), or the value itself on a continuous scale. */
export type ColorBy = 'percentile' | 'value';

export interface PreLensSnapshot {
  layerVisibility: Record<string, boolean>;
  buildingColorMode: BuildingColorMode;
  barangayChoropleth: BarangayChoroplethMetric;
  roadInventoryColorBy: RoadInventoryColorBy;
  lensMapIndicator: string;
}

export interface LensViewState {
  /** The level whose lenses the palette lists. */
  tier: LensTier;
  /** The sector lens on (LGU or barangay tier). */
  activeLensId: LensId | null;
  /** The building lens on (building tier): the building colouring. */
  buildingLens: BuildingColorMode | null;
  /** The palette's lens group is expanded. */
  paletteOpen: boolean;
  savedSnapshot: PreLensSnapshot | null;
  /** Last lens-map choice drawn in each lens, keyed "tier:lens". */
  remembered: Record<string, string>;
  colorBy: ColorBy;
}

const COLOR_BY_KEY = 'twin.colorBy';
function readColorBy(): ColorBy {
  try {
    return globalThis.localStorage?.getItem(COLOR_BY_KEY) === 'value' ? 'value' : 'percentile';
  } catch {
    return 'percentile';
  }
}

let state: LensViewState = { tier: 'lgu', activeLensId: null, buildingLens: null, paletteOpen: true, savedSnapshot: null, remembered: {}, colorBy: readColorBy() };
const listeners = new Set<() => void>();

function emit(patch: Partial<LensViewState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

export const getLensViewState = (): LensViewState => state;

export function subscribeLensView(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const useLensViewState = (): LensViewState => useSyncExternalStore(subscribeLensView, getLensViewState, getLensViewState);

/** A lens view (sector or building) is on. */
export const lensViewOn = (s: LensViewState = state): boolean => s.activeLensId !== null || s.buildingLens !== null;

export function setColorBy(colorBy: ColorBy): void {
  if (state.colorBy === colorBy) return;
  emit({ colorBy });
  try {
    globalThis.localStorage?.setItem(COLOR_BY_KEY, colorBy);
  } catch {
    // storage blocked: keep it for this session
  }
}

export const toggleLensPalette = (): void => emit({ paletteOpen: !state.paletteOpen });

/** Switch the palette to another level without entering a lens. */
export const setLensTier = (tier: LensTier): void => {
  if (state.tier !== tier) emit({ tier });
};

/** Turn a sector lens on at the LGU or barangay level; the snapshot is kept from the first lens. */
export function activateLensView(id: LensId, current: PreLensSnapshot, tier: Exclude<LensTier, 'building'> = 'lgu'): void {
  emit({ tier, activeLensId: id, buildingLens: null, savedSnapshot: state.savedSnapshot ?? current });
}

/** Turn a building lens on. */
export function activateBuildingLens(mode: BuildingColorMode, current: PreLensSnapshot): void {
  emit({ tier: 'building', activeLensId: null, buildingLens: mode, savedSnapshot: state.savedSnapshot ?? current });
}

export const rememberKey = (tier: LensTier, id: LensId) => `${tier}:${id}`;

export function rememberLensChoice(tier: LensTier, id: LensId, choice: string): void {
  const k = rememberKey(tier, id);
  if (state.remembered[k] !== choice) emit({ remembered: { ...state.remembered, [k]: choice } });
}

/** Leave the lens view; returns the snapshot to restore. */
export function exitLensView(): PreLensSnapshot | null {
  const snap = state.savedSnapshot;
  emit({ activeLensId: null, buildingLens: null, savedSnapshot: null });
  return snap;
}
