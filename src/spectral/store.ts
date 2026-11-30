/**
 * Reactive store for Cities: Skylines-style Spectral Vision (Info Views).
 *
 * Captures a one-time snapshot of the user's normal map state before entering
 * any Spectral lens so switching between multiple lenses and later exiting
 * cleanly restores the exact pre-spectral configuration.
 */
import { useSyncExternalStore } from 'react';
import type {
  BarangayChoroplethMetric,
  BuildingColorMode,
  RoadInventoryColorBy,
} from '../layers/types';
import type { SpectralLensId } from './catalog';

export interface PreSpectralSnapshot {
  layerVisibility: Record<string, boolean>;
  buildingColorMode: BuildingColorMode;
  barangayChoropleth: BarangayChoroplethMetric;
  roadInventoryColorBy: RoadInventoryColorBy;
}

export interface SpectralState {
  activeLensId: SpectralLensId | null;
  dockOpen: boolean;
  savedSnapshot: PreSpectralSnapshot | null;
}

let state: SpectralState = {
  activeLensId: null,
  dockOpen: false,
  savedSnapshot: null,
};

const listeners = new Set<() => void>();

function emit(patch: Partial<SpectralState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

export function getSpectralState(): SpectralState {
  return state;
}

export function subscribeSpectral(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSpectralState(): SpectralState {
  return useSyncExternalStore(subscribeSpectral, getSpectralState, getSpectralState);
}

export function setSpectralDockOpen(open: boolean): void {
  emit({ dockOpen: open });
}

export function toggleSpectralDock(): void {
  emit({ dockOpen: !state.dockOpen });
}

/**
 * Activate a Spectral Vision lens. Only saves the snapshot on the initial
 * transition from Normal View -> Spectral View so hopping across lenses
 * always preserves the original user state.
 */
export function activateSpectralLens(
  lensId: SpectralLensId,
  currentSnapshot: PreSpectralSnapshot
): void {
  emit({
    activeLensId: lensId,
    savedSnapshot: state.savedSnapshot ?? currentSnapshot,
  });
}

/**
 * Exit Spectral Vision and return the saved pre-spectral snapshot so the
 * caller can restore layer visibility, building color mode, and choropleth.
 */
export function exitSpectralView(): PreSpectralSnapshot | null {
  const snap = state.savedSnapshot;
  emit({
    activeLensId: null,
    savedSnapshot: null,
  });
  return snap;
}
