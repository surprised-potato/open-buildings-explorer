/**
 * Shared shapes for TwinViewport and the pieces split out of it (deck layer building, map setup, mobility
 * simulation hooks). Each piece takes a `Pick<ViewportContext, ...>` of exactly what it reads, so its
 * dependencies are explicit instead of closed over from a 2000-line component.
 */
import type { LayersList } from '@deck.gl/core';
import type { MapLibreOverlay } from '@deck.gl/maplibre';
import type maplibregl from 'maplibre-gl';
import { useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { TwinStoreContextValue } from '../../layers/registry';
import type { TwinLayerDefinition } from '../../layers/types';
import type { MobilitySimulation } from '../../utils/mobilitySim';
import type { CongestedEdgeSegment, MobilityDataset, MobilitySimParams } from '../../utils/mobilityTypes';
import type { useSatelliteSource } from '../../utils/satelliteSource';
import type { MeasureMode } from '../MeasureControl';

export interface TwinViewportProps {
  measureMode: MeasureMode;
  measurePoints: [number, number][];
  onAddMeasurePoint: (coord: [number, number]) => void;
  sitePickMode?: boolean;
  siteCenter?: [number, number] | null;
  siteRadiusM?: number;
  onPickSite?: (coord: [number, number]) => void;
  profileHoverCoord?: [number, number] | null;
  onMapReady: (map: maplibregl.Map | null) => void;
  onNotify: (message: string) => void;
}

/** Props after TwinViewport applies its defaults. */
export type ResolvedViewportProps = Omit<
  TwinViewportProps,
  'sitePickMode' | 'siteCenter' | 'siteRadiusM' | 'profileHoverCoord'
> & {
  sitePickMode: boolean;
  siteCenter: [number, number] | null;
  siteRadiusM: number;
  profileHoverCoord: [number, number] | null;
};

/** At most this many LGU simulations run at once (the ones in view), and this many stay cached. */
export const MAX_VISIBLE_SIM_LGUS = 6;
export const MAX_CACHED_SIM_LGUS = 8;

/** One LGU's simulation, kept alive while panning so traffic continues seamlessly. */
export interface LguSimEntry {
  slug: string;
  baseDataset: MobilityDataset;
  dataset: MobilityDataset;
  sim: MobilitySimulation;
  congestedRoads: CongestedEdgeSegment[];
  lastUsedMs: number;
}

/** The followed traveller: which LGU simulation and slot, and the trip it was on when picked. */
export interface SelectedAgentAnchor {
  slug: string;
  index: number;
  serial: number;
  origin: [number, number];
  dest: [number, number];
}

export interface CursorTelemetry {
  lon: number;
  lat: number;
  elev: number | null;
}

/**
 * Latest store values and props, refreshed every render, for imperative MapLibre / deck.gl handlers that
 * must not be re-bound on every change.
 */
export type LatestSnapshot = Pick<
  TwinStoreContextValue,
  | 'layers'
  | 'layerState'
  | 'theme'
  | 'buildingColorMode'
  | 'populationSource'
  | 'demSource'
  | 'buildingConfidenceFilter'
  | 'powerGridFilters'
  | 'roadInventoryColorBy'
  | 'socioHeatmapMetric'
  | 'lensMapIndicator'
  | 'barangayChoropleth'
  | 'barangayAnalytics'
  | 'selectedBarangayName'
  | 'setSelectedBarangayName'
  | 'poiCategoryFilter'
  | 'buildingPois'
  | 'terrainEnabled'
  | 'terrainExaggeration'
  | 'sunHour'
  | 'selectedFeature'
  | 'demManifest'
  | 'sampleElevation'
  | 'mobilityPlaying'
  | 'mobilityTimeHours'
  | 'mobilitySpeed'
  | 'mobilityAgentCount'
  | 'mobilityBetaScale'
  | 'mobilityEnabledModes'
  | 'mobilityBarangayFilter'
  | 'mobilityCongestionEnabled'
  | 'mobilityCongestionLoad'
  | 'mobilityGravityLambda'
  | 'mobilityAttrBlend'
  | 'mobilityColorMode'
  | 'mobilityShowCongestedRoads'
  | 'mobilitySignalsEnabled'
  | 'mobilitySignalControlMode'
  | 'mobilityShowSignals'
  | 'selectedAgentRoute'
  | 'followAgent'
> &
  Pick<
    ResolvedViewportProps,
    'measureMode' | 'measurePoints' | 'sitePickMode' | 'siteCenter' | 'siteRadiusM' | 'profileHoverCoord'
  >;

/** Every ref TwinViewport keeps across renders: the map, the deck overlay, pointer state, and the LGU simulations. */
export function useViewportRefs(initialTheme: string, initialMobilityTimeHours: number) {
  return {
    containerRef: useRef<HTMLDivElement | null>(null),
    mapRef: useRef<maplibregl.Map | null>(null),
    selectedAgentRef: useRef<SelectedAgentAnchor | null>(null),
    overlayRef: useRef<MapLibreOverlay | null>(null),
    styleReadyRef: useRef(false),
    // Night starts with Black Marble only; the theme effect then swaps in the style with settlement lights.
    prevStyleKeyRef: useRef<string>(initialTheme === 'night' ? 'night:initial' : `${initialTheme}:default`),
    hoveredBuildingIdRef: useRef<string | number | null>(null),
    prevSelectedBuildingIdRef: useRef<string | number | null>(null),
    prevCatMatchIdsRef: useRef<string[]>([]),
    cursorRafRef: useRef<number | null>(null),
    cursorPendingRef: useRef<[number, number] | null>(null),
    pickableLayerMetaRef: useRef<Array<{ mapLayerId: string; def: TwinLayerDefinition }>>([]),
    tripBuildingIdsRef: useRef<{ origin: string | null; dest: string | null }>({ origin: null, dest: null }),
    groundTimerRef: useRef<number | null>(null),
    // Mobility: per-LGU simulations and the animation clock
    mobilitySimsRef: useRef<Map<string, LguSimEntry>>(new Map()),
    mobilityVisibleSlugsRef: useRef<string[]>([]),
    mobilitySimLiveVersionRef: useRef(0),
    mobilityLoadingSlugsRef: useRef<Set<string>>(new Set()),
    mobilityFailedSlugsRef: useRef<Set<string>>(new Set()),
    mobilityAbortControllersRef: useRef<Map<string, AbortController>>(new Map()),
    mobilityFrameTickRef: useRef(0),
    mobilitySimTimeRef: useRef(initialMobilityTimeHours),
    mobilityLastSyncedTimeRef: useRef(initialMobilityTimeHours),
    mobilityLastUiSyncMsRef: useRef(0),
    mobilityLastRibbonMsRef: useRef(0),
  };
}

export type ViewportRefs = ReturnType<typeof useViewportRefs>;

/** Component-level values and callbacks the split-out pieces use. */
export interface ViewportLocals {
  latestRef: MutableRefObject<LatestSnapshot>;
  satelliteSource: ReturnType<typeof useSatelliteSource>;
  mobilityVisible: boolean;
  mobilityOpacity: number;
  mobilityLoadedTick: number;
  setMobilityLoadedTick: Dispatch<SetStateAction<number>>;
  setCursorTelemetry: Dispatch<SetStateAction<CursorTelemetry | null>>;
  setTripBuildingHighlights: (origin: string | null, dest: string | null) => void;
  syncBuildingFeatureStates: (map: maplibregl.Map) => void;
  buildAllDeckLayers: () => LayersList;
  applyMapLibreScene: (map: maplibregl.Map) => void;
  syncUrlHash: (map: maplibregl.Map) => void;
  scheduleGroundRefresh: () => void;
  buildMobilityParams: (slug: string) => MobilitySimParams;
}

export type ViewportContext = ViewportRefs & TwinStoreContextValue & ResolvedViewportProps & ViewportLocals;
