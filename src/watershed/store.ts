/**
 * Module store for the Water Resources & Watershed Simulation workspace (useSyncExternalStore).
 * Shared by WaterPanel, TwinViewport (stream click & dam-axis polyline drawing), and watershedLayer.
 */
import { useSyncExternalStore } from 'react';
import { designDamFromAxis } from './damDesigner';
import { delineateUpstream, getGraphIndex } from './delineate';
import { optimizeHydroLayout } from './hydroLayout';
import {
  loadMaragandangCaseStudy,
  loadReachGraph,
  loadWaterCandidates,
  loadWatershedGrids,
} from './loader';
import type {
  BankSide,
  DamDesignResult,
  DamType,
  DelineationResult,
  HydroLayoutResult,
  MaragandangCaseStudy,
  ReachGraph,
  WatershedCandidates,
  WatershedGrids,
  WhatIfParams,
} from './types';
import { DATA_BASE } from '../utils/appBase';

export type WaterTab = 'screener' | 'catchment' | 'hydro' | 'dam';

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
  hydroPickMode: boolean;
  hydroWeirCoord: [number, number] | null;
  hydroPowerhouseCoord: [number, number] | null;
  hydroBank: BankSide;
  hydroFlowCms: number;
  hydroFirmFlowCms: number;
  hydroGridKm: number;
  hydroLabel: string | null;
  hydroLayout: HydroLayoutResult | null;
  caseStudy: MaragandangCaseStudy | null;
  showCaseStudyOverlay: boolean;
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
  hydroPickMode: false,
  hydroWeirCoord: null,
  hydroPowerhouseCoord: null,
  hydroBank: 'auto',
  hydroFlowCms: 0.67,
  hydroFirmFlowCms: 0.28,
  hydroGridKm: 2.0,
  hydroLabel: null,
  hydroLayout: null,
  caseStudy: null,
  showCaseStudyOverlay: false,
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
  const base = DATA_BASE;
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
    hydroPickMode: tab === 'hydro' ? state.hydroPickMode : false,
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

function recomputeHydro(
  weir: [number, number] | null,
  ph: [number, number] | null,
  flow: number,
  firm: number,
  bank: BankSide,
  gridKm: number
): HydroLayoutResult | null {
  if (!state.grids || !weir || !ph) return null;
  return optimizeHydroLayout(state.grids, weir, ph, flow, firm, { bank, gridKm });
}

export function setHydroPickMode(active: boolean): void {
  emit({ hydroPickMode: active, damDrawMode: false });
}

export function handleHydroMapClick(coord: [number, number]): void {
  if (!state.hydroWeirCoord || (state.hydroWeirCoord && state.hydroPowerhouseCoord)) {
    emit(
      {
        hydroWeirCoord: coord,
        hydroPowerhouseCoord: null,
        hydroLayout: null,
        hydroLabel: 'Custom layout',
      },
      true
    );
    return;
  }
  const layout = recomputeHydro(
    state.hydroWeirCoord,
    coord,
    state.hydroFlowCms,
    state.hydroFirmFlowCms,
    state.hydroBank,
    state.hydroGridKm
  );
  emit(
    {
      hydroPowerhouseCoord: coord,
      hydroPickMode: false,
      hydroLayout: layout,
    },
    true
  );
}

export function loadHydroReachLayout(reachId: number, gridKm = 2.0): void {
  if (!state.graph) return;
  const rec = getGraphIndex(state.graph).byId.get(reachId);
  if (!rec) return;
  const qDes = Math.max(0.1, Math.round(rec.q50 * 0.8 * 100) / 100);
  const qFirm = Math.max(0.05, Math.round(rec.q80 * 0.8 * 100) / 100);
  const layout = recomputeHydro(rec.start, rec.end, qDes, qFirm, 'auto', gridKm);
  emit(
    {
      tab: 'hydro',
      hydroPickMode: false,
      hydroWeirCoord: rec.start,
      hydroPowerhouseCoord: rec.end,
      hydroBank: 'auto',
      hydroFlowCms: qDes,
      hydroFirmFlowCms: qFirm,
      hydroGridKm: gridKm,
      hydroLabel: rec.name || `Reach #${rec.id}`,
      hydroLayout: layout,
    },
    true
  );
}

export async function loadMaragandangBenchmark(): Promise<void> {
  const base = DATA_BASE;
  const cs = state.caseStudy ?? (await loadMaragandangCaseStudy(base));
  const weir: [number, number] = cs?.meta.weir_coord ?? [123.088844, 10.459347];
  const ph: [number, number] = cs?.meta.powerhouse_coord ?? [123.065775, 10.455344];
  const qDes = cs?.meta.study_design_flow_cms ?? 0.67;
  const qFirm = cs?.meta.study_firm_flow_cms ?? 0.28;
  const gridKm = cs?.meta.study_grid_km ?? 0.6;
  const layout = recomputeHydro(weir, ph, qDes, qFirm, 'auto', gridKm);
  emit(
    {
      tab: 'hydro',
      hydroPickMode: false,
      hydroWeirCoord: weir,
      hydroPowerhouseCoord: ph,
      hydroBank: 'auto',
      hydroFlowCms: qDes,
      hydroFirmFlowCms: qFirm,
      hydroGridKm: gridKm,
      hydroLabel: 'Maragandang 2 Case Study (Bago)',
      hydroLayout: layout,
      caseStudy: cs,
      showCaseStudyOverlay: Boolean(cs),
    },
    true
  );
}

export function toggleCaseStudyOverlay(): void {
  emit({ showCaseStudyOverlay: !state.showCaseStudyOverlay }, true);
}

export function setHydroBank(bank: BankSide): void {
  const layout = recomputeHydro(
    state.hydroWeirCoord,
    state.hydroPowerhouseCoord,
    state.hydroFlowCms,
    state.hydroFirmFlowCms,
    bank,
    state.hydroGridKm
  );
  emit({ hydroBank: bank, hydroLayout: layout }, true);
}

export function setHydroFlowCms(flowCms: number): void {
  const firm = Math.round(flowCms * 0.45 * 100) / 100;
  const layout = recomputeHydro(
    state.hydroWeirCoord,
    state.hydroPowerhouseCoord,
    flowCms,
    firm,
    state.hydroBank,
    state.hydroGridKm
  );
  emit({ hydroFlowCms: flowCms, hydroFirmFlowCms: firm, hydroLayout: layout }, true);
}

export function clearHydroLayout(): void {
  emit(
    {
      hydroPickMode: false,
      hydroWeirCoord: null,
      hydroPowerhouseCoord: null,
      hydroLabel: null,
      hydroLayout: null,
      showCaseStudyOverlay: false,
    },
    true
  );
}

/** Build the GeoJSON FeatureCollection for candidate pins, dam axis, and live reservoir inundation. */
export function waterOverlayGeoJson(): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];

  // Candidate project pins + province-wide pre-screened hydro layouts
  if (state.candidates) {
    for (const kp of state.candidates.known_projects ?? []) {
      const label = `${kp.short_name} · ${kp.installed_mw} MW (${kp.status})`;
      if (kp.headrace_path && kp.headrace_path.length > 1) {
        features.push({
          type: 'Feature',
          properties: { overlayKind: 'known-headrace', id: kp.id },
          geometry: { type: 'LineString', coordinates: kp.headrace_path },
        });
      }
      const pen = kp.penstock_path ?? (kp.forebay_coord ? [kp.forebay_coord, kp.powerhouse_coord] : null);
      if (pen && pen.length > 1) {
        features.push({
          type: 'Feature',
          properties: { overlayKind: 'known-penstock', id: kp.id },
          geometry: { type: 'LineString', coordinates: pen },
        });
      }
      features.push(
        {
          type: 'Feature',
          properties: { overlayKind: 'known-node', id: kp.id, nodeLabel: `${label} – weir` },
          geometry: { type: 'Point', coordinates: kp.weir_coord },
        },
        {
          type: 'Feature',
          properties: { overlayKind: 'known-node', id: kp.id, nodeLabel: `${kp.short_name} – powerhouse` },
          geometry: { type: 'Point', coordinates: kp.powerhouse_coord },
        }
      );
    }
    for (const h of [...state.candidates.hydro, ...(state.candidates.diversion ?? [])]) {
      features.push({
        type: 'Feature',
        properties: {
          overlayKind: 'cand-hydro',
          id: h.id,
          reach_id: h.reach_id,
          label: `${h.name} · ${h.design_kw >= 1000 ? `${(h.design_kw / 1000).toFixed(1)} MW` : `${Math.round(h.design_kw)} kW`}`,
        },
        geometry: { type: 'Point', coordinates: h.weir_coord ?? h.coord },
      });
      if (h.weir_coord && h.forebay_coord && h.powerhouse_coord) {
        features.push(
          {
            type: 'Feature',
            properties: { overlayKind: 'cand-headrace', reach_id: h.reach_id },
            geometry: {
              type: 'LineString',
              coordinates:
                h.headrace_path && h.headrace_path.length > 1 ? h.headrace_path : [h.weir_coord, h.forebay_coord],
            },
          },
          {
            type: 'Feature',
            properties: { overlayKind: 'cand-penstock', reach_id: h.reach_id },
            geometry: { type: 'LineString', coordinates: [h.forebay_coord, h.powerhouse_coord] },
          }
        );
      }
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

  // Run-of-river Hydro Layout (Weir -> Headrace -> Forebay -> Penstock -> Powerhouse)
  if (state.hydroLayout) {
    const hl = state.hydroLayout;
    if (hl.headracePath.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { overlayKind: 'hydro-headrace', label: `Headrace ${hl.headraceLengthM} m` },
        geometry: { type: 'LineString', coordinates: hl.headracePath },
      });
    }
    if (hl.penstockPath.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { overlayKind: 'hydro-penstock', label: `Penstock ${hl.penstockLengthM} m` },
        geometry: { type: 'LineString', coordinates: hl.penstockPath },
      });
    }
    features.push(
      {
        type: 'Feature',
        properties: { overlayKind: 'hydro-weir', nodeLabel: `Weir (${hl.weirElevM} m)` },
        geometry: { type: 'Point', coordinates: hl.weirCoord },
      },
      {
        type: 'Feature',
        properties: { overlayKind: 'hydro-forebay', nodeLabel: `Forebay (${hl.forebayElevM} m)` },
        geometry: { type: 'Point', coordinates: hl.forebayCoord },
      },
      {
        type: 'Feature',
        properties: { overlayKind: 'hydro-powerhouse', nodeLabel: `Powerhouse (${hl.powerhouseElevM} m)` },
        geometry: { type: 'Point', coordinates: hl.powerhouseCoord },
      }
    );
  } else if (state.hydroWeirCoord) {
    features.push({
      type: 'Feature',
      properties: { overlayKind: 'hydro-weir', nodeLabel: 'Weir (click powerhouse)' },
      geometry: { type: 'Point', coordinates: state.hydroWeirCoord },
    });
  }

  // Maragandang 2 ground-survey traverse overlay (2,190 total-station points)
  if (state.showCaseStudyOverlay && state.caseStudy) {
    const cs = state.caseStudy;
    if (cs.corridor.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { overlayKind: 'survey-corridor' },
        geometry: { type: 'LineString', coordinates: cs.corridor },
      });
    }
    for (const [lon, lat, elev] of cs.sample_points) {
      features.push({
        type: 'Feature',
        properties: { overlayKind: 'survey-point', elev },
        geometry: { type: 'Point', coordinates: [lon, lat] },
      });
    }
    for (const lm of cs.landmarks) {
      features.push({
        type: 'Feature',
        properties: { overlayKind: 'survey-landmark', nodeLabel: `${lm.label} (${lm.elev_m} m)` },
        geometry: { type: 'Point', coordinates: lm.coord },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}
