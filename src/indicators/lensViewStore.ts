/**
 * Which lens view is on, and the map state to go back to. The snapshot is taken once, when you leave the normal view,
 * so hopping between lenses and then pressing "Normal view" restores the layers, building colours and lens map you had
 * before any lens. Each lens also remembers the last indicator you drew in it this session.
 */
import { useSyncExternalStore } from 'react';
import type { BarangayChoroplethMetric, BuildingColorMode, RoadInventoryColorBy } from '../layers/types';
import type { LensId } from './registry';

export interface PreLensSnapshot {
  layerVisibility: Record<string, boolean>;
  buildingColorMode: BuildingColorMode;
  barangayChoropleth: BarangayChoroplethMetric;
  roadInventoryColorBy: RoadInventoryColorBy;
  lensMapIndicator: string;
}

export interface LensViewState {
  activeLensId: LensId | null;
  /** The palette's lens group is expanded. */
  paletteOpen: boolean;
  savedSnapshot: PreLensSnapshot | null;
  /** Last lens-map choice drawn in each lens. */
  remembered: Partial<Record<LensId, string>>;
}

let state: LensViewState = { activeLensId: null, paletteOpen: true, savedSnapshot: null, remembered: {} };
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

export const toggleLensPalette = (): void => emit({ paletteOpen: !state.paletteOpen });

/** Turn a lens view on; the snapshot is kept from the first lens. */
export function activateLensView(id: LensId, current: PreLensSnapshot): void {
  emit({ activeLensId: id, savedSnapshot: state.savedSnapshot ?? current });
}

export function rememberLensChoice(id: LensId, choice: string): void {
  if (state.remembered[id] !== choice) emit({ remembered: { ...state.remembered, [id]: choice } });
}

/** Leave the lens view; returns the snapshot to restore. */
export function exitLensView(): PreLensSnapshot | null {
  const snap = state.savedSnapshot;
  emit({ activeLensId: null, savedSnapshot: null });
  return snap;
}
