/**
 * Module store for the Water Resources & Watershed Simulation workspace (useSyncExternalStore).
 * Shared by WaterPanel, TwinViewport (stream click & dam-axis polyline drawing), and watershedLayer.
 */
import { useSyncExternalStore } from 'react';
import { designDamFromAxis } from './damDesigner';
import { delineateUpstream } from './delineate';
import { loadReachGraph, loadWaterCandidates, loadWatershedGrids } from './loader';
import type {
  DamDesignResult,
  DamType,
  DelineationResult,
  ReachGraph,
  WatershedCandidates,
  WatershedGrids,
  WhatIfParams,
} from './types';

export type WaterTab = 'screener' | 'catchment' | 'dam';

export interface WaterState {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  graph: ReachGraph | null;
  candidates: WatershedCandidates | null;
  grids: WatershedGrids | null;
  tab: WaterTab;
  selectedReachId: number | null;
  whatIf: WhatIfParams;
  delineation: DelineationResult | null;
  damDrawMode: boolean;
  damAxis: [number, number][];
  damHeightOverride: number | null;
  damTypeOverride: DamType | null;
  damFlipUpstream: boolean;
  damDesign: DamDesignResult | null;
  overlayVersion: number;
}

const DEFAULT_WHAT_IF: WhatIfParams = {
  climate: 'normal',
  eflowPct: 20,
  forestDeltaPct: 0,
};

let state: WaterState = {
  loading: false,
  loaded: false,
  error: null,
  graph: null,
  candidates: null,
  grids: null,
  tab: 'screener',
  selectedReachId: null,
  whatIf: { ...DEFAULT_WHAT_IF },
  delineation: null,
  damDrawMode: false,
  damAxis: [],
  damHeightOverride: null,
  damTypeOverride: null,
  damFlipUpstream: false,
  damDesign: null,
  overlayVersion: 0,
};

const listeners = new Set<() => void>();

function emit(patch: Partial<WaterState>, bumpOverlay = false): void {
  state = {
    ...state,
    ...patch,
    overlayVersion: bumpOverlay ? state.overlayVersion + 1 : state.overlayVersion,
  };
  for (const fn of listeners) fn();
}

export function getWaterState(): WaterState {
  return state;
}

export function subscribeWater(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWaterStore(): WaterState {
  return useSyncExternalStore(subscribeWater, getWaterState, getWaterState);
}

export async function ensureWatershedLoaded(): Promise<void> {
  if (state.loaded || state.loading) return;
  emit({ loading: true, error: null });
  const base = import.meta.env?.BASE_URL ?? '/';
  try {
    const [graph, candidates, grids] = await Promise.all([
      loadReachGraph(base),
      loadWaterCandidates(base),
      loadWatershedGrids(base),
    ]);
    if (!graph && !candidates) {
      emit({
        loading: false,
        loaded: false,
        error: 'Watershed dataset not found. Run npm run data:watershed.',
      });
      return;
    }
    emit({ loading: false, loaded: true, graph, candidates, grids }, true);
  } catch (err) {
    emit({
      loading: false,
      loaded: false,
      error: err instanceof Error ? err.message : 'Failed to load watershed data',
    });
  }
}

export function setWaterTab(tab: WaterTab): void {
  emit({
    tab,
    damDrawMode: tab === 'dam' ? state.damDrawMode : false,
  });
}

export function selectWaterReach(reachId: number | null): void {
  if (reachId === null || !state.graph) {
    emit({ selectedReachId: null, delineation: null }, true);
    return;
  }
  const delin = delineateUpstream(state.graph, reachId, state.whatIf);
  emit({ selectedReachId: reachId, delineation: delin }, true);
}

export function setWaterWhatIf(patch: Partial<WhatIfParams>): void {
  const next = { ...state.whatIf, ...patch };
  const delin =
    state.graph && state.selectedReachId !== null
      ? delineateUpstream(state.graph, state.selectedReachId, next)
      : null;
  emit({ whatIf: next, delineation: delin });
}

function recomputeDam(
  axis: [number, number][],
  heightOverride: number | null,
  typeOverride: DamType | null,
  flipUpstream: boolean
): DamDesignResult | null {
  if (!state.grids || axis.length < 2) return null;
  return designDamFromAxis(state.grids, axis, {
    overrideHeightM: heightOverride ?? undefined,
    overrideType: typeOverride ?? undefined,
    flipUpstream,
  });
}

export function setDamDrawMode(active: boolean): void {
  emit({ damDrawMode: active });
}

export function addDamAxisPoint(coord: [number, number]): void {
  const nextAxis = [...state.damAxis, coord];
  const design = recomputeDam(nextAxis, state.damHeightOverride, state.damTypeOverride, state.damFlipUpstream);
  emit({ damAxis: nextAxis, damDesign: design }, true);
}

export function undoDamAxisPoint(): void {
  const nextAxis = state.damAxis.slice(0, -1);
  const design = recomputeDam(nextAxis, state.damHeightOverride, state.damTypeOverride, state.damFlipUpstream);
  emit({ damAxis: nextAxis, damDesign: design }, true);
}

export function clearDamAxis(): void {
  emit(
    {
      damAxis: [],
      damHeightOverride: null,
      damTypeOverride: null,
      damFlipUpstream: false,
      damDesign: null,
    },
    true
  );
}

export function loadCandidateIntoDamDesigner(axis: [number, number][], heightM?: number): void {
  const h = heightM ?? null;
  const design = recomputeDam(axis, h, null, false);
  emit(
    {
      tab: 'dam',
      damDrawMode: false,
      damAxis: axis,
      damHeightOverride: h,
      damTypeOverride: null,
      damFlipUpstream: false,
      damDesign: design,
    },
    true
  );
}

export function setDamHeightOverride(heightM: number | null): void {
  const design = recomputeDam(state.damAxis, heightM, state.damTypeOverride, state.damFlipUpstream);
  emit({ damHeightOverride: heightM, damDesign: design }, true);
}

export function setDamTypeOverride(damType: DamType | null): void {
  const design = recomputeDam(state.damAxis, state.damHeightOverride, damType, state.damFlipUpstream);
  emit({ damTypeOverride: damType, damDesign: design }, true);
}

export function toggleDamFlipUpstream(): void {
  const nextFlip = !state.damFlipUpstream;
  const design = recomputeDam(state.damAxis, state.damHeightOverride, state.damTypeOverride, nextFlip);
  emit({ damFlipUpstream: nextFlip, damDesign: design }, true);
}

/** Build the GeoJSON FeatureCollection for candidate pins, dam axis, and live reservoir inundation. */
export function waterOverlayGeoJson(): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];

  // Candidate project pins
  if (state.candidates) {
    for (const h of state.candidates.hydro) {
      features.push({
        type: 'Feature',
        properties: {
          overlayKind: 'cand-hydro',
          id: h.id,
          reach_id: h.reach_id,
          label: `${h.name} · ${Math.round(h.design_kw)} kW`,
        },
        geometry: { type: 'Point', coordinates: h.coord },
      });
    }
    for (const b of state.candidates.bulk_water) {
      features.push({
        type: 'Feature',
        properties: {
          overlayKind: 'cand-bulk',
          id: b.id,
          reach_id: b.reach_id,
          label: `${b.name} · ${b.yield_mld} MLD`,
        },
        geometry: { type: 'Point', coordinates: b.coord },
      });
    }
    for (const imp of state.candidates.impounding) {
      features.push({
        type: 'Feature',
        properties: {
          overlayKind: 'cand-impound',
          id: imp.id,
          reach_id: imp.reach_id,
          label: `${imp.name} · ${imp.storage_mcm} MCM`,
        },
        geometry: { type: 'Point', coordinates: imp.coord },
      });
    }
  }

  // Live reservoir inundation polygon
  if (state.damDesign && state.damDesign.reservoirGeoJson.features.length > 0) {
    for (const f of state.damDesign.reservoirGeoJson.features) {
      features.push({
        type: 'Feature',
        properties: { ...(f.properties ?? {}), overlayKind: 'reservoir' },
        geometry: f.geometry,
      });
    }
  }

  // Drawn dam-axis polyline and vertices
  if (state.damAxis.length >= 2) {
    features.push({
      type: 'Feature',
      properties: { overlayKind: 'dam-axis' },
      geometry: { type: 'LineString', coordinates: state.damAxis },
    });
  }
  for (let i = 0; i < state.damAxis.length; i += 1) {
    features.push({
      type: 'Feature',
      properties: { overlayKind: 'dam-vertex', index: i },
      geometry: { type: 'Point', coordinates: state.damAxis[i] },
    });
  }

  return { type: 'FeatureCollection', features };
}
