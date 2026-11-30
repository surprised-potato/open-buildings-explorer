import {
  IconLayer,
  LineLayer,
  PathLayer,
  PolygonLayer,
  ScatterplotLayer,
  TextLayer,
} from '@deck.gl/layers';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { Mountain } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { BOUNDARIES_CITY_FILL_ID, BOUNDARIES_FILL_ID } from '../layers/builtins/boundariesLayer';
import { buildingLabelFilter, useLabeledBuildingIds } from '../layers/mapLabels';
import { POWER_GRID_SOURCE_ID } from '../layers/builtins/powerGridLayer';
import { TERRAIN_SOURCE_ID } from '../layers/builtins/terrainLayer';
import { DEM_RELIEF_LAYER_ID, DEM_RELIEF_SOURCE_ID } from '../layers/builtins/demReliefLayer';
import { DEM_SLOPE_LAYER_ID, DEM_SLOPE_SOURCE_ID } from '../layers/builtins/demSlopeLayer';
import {
  CONTOURS_LABEL_LAYER_ID,
  CONTOURS_MAJOR_LAYER_ID,
  CONTOURS_MINOR_LAYER_ID,
  CONTOURS_SOURCE_ID,
} from '../layers/builtins/contoursLayer';
import {
  BUILDINGS_LABELS_LAYER_ID,
  BUILDINGS_SOURCE_ID,
  buildingLayerIds,
  isBuildingLayerId,
  setBuildingState,
} from '../layers/builtins/buildingsLayer';
import { createGeoJsonLayerDef } from '../layers/customVectorLoader';
import { useTwinStore } from '../layers/registry';
import type {
  BasemapTheme,
  LayerStateEntry,
  SelectedFeature,
  TwinLayerDefinition,
} from '../layers/types';
import { formatElevation } from '../utils/demSampler';
import {
  computePathLengthMeters,
  computePolygonAreaSqMeters,
  formatArea,
  formatDistance,
} from '../utils/geometry';
import {
  buildGoogleSatelliteTileUrl,
  createGoogleSatelliteSession,
} from '../utils/googleTiles';
import { buildGoogleKeylessStyle, useSatelliteSource } from '../utils/satelliteSource';
import { pickMapFeature } from '../utils/mapPick';
import { loadMobilityDataset } from '../utils/mobilityLoader';
import {
  MobilitySimulation,
  aggregateMobilityStats,
  getActiveSimulation,
  setActiveSimulation,
} from '../utils/mobilitySim';
import type {
  SignalApproachHighlightItem,
  SignalCountdownArcRenderItem,
  SignalHeadRenderItem,
  SignalJunctionRenderItem,
  SignalStopBarRenderItem,
} from '../utils/junctionSignals';
import type {
  CongestedEdgeSegment,
  MobilityDataset,
  MobilitySimParams,
  MobilitySimStats,
  SelectedAgentInfo,
} from '../utils/mobilityTypes';
import { decodeUrlState, encodeUrlState } from '../utils/urlState';
import { buildNightStyle, loadNightLightsMeta } from '../utils/nightBasemap';
import { regionFile } from '../utils/regionTiles';
import { FOLLOW_DEBOUNCE_MS, FOLLOW_MIN_ZOOM, lguAt, lgusInBounds, loadLguOutlines } from '../utils/activePlace';
import type { MeasureMode } from './MeasureControl';
import { PLACE_SLUG, getPlaceMeta, setActivePlace } from '../utils/place';
import { idAt, loadBuildingPopulation, residentsAt } from '../utils/buildingPopulation';
import { electrificationIdAt, loadBuildingElectrification } from '../utils/buildingElectrification';
import { loadBuildingSocio, socioIdAt, socioPercents, vehicleHomeWeights } from '../utils/buildingSocio';
import { loadBuildingZonal, zonalIdAt, zonalValueAt } from '../utils/buildingZonal';
import { hazardCodeAt, hazardIdAt, loadBuildingHazard } from '../utils/buildingHazard';
import {
  clearLandValueVoronoi,
  updateLandValueVoronoi,
} from '../layers/builtins/landValueVoronoiLayer';
import { firstSeenIdAt, loadBuildingFirstSeen } from '../utils/buildingFirstSeen';
import { STATUS, hexToRgb } from '../theme/palette';
import { getPlanState, handlePlanClick, liveScenario, subscribePlan } from '../scenario/store';
import { applySignalTimings } from '../scenario/applyScenario';
import { updateScenarioOverlay } from '../layers/builtins/scenarioLayer';
import {
  RECORDS_3D_EXTRUSION_ID,
  RECORDS_CIRCLE_LAYER_ID,
  RECORDS_DRAFT_MIDPOINTS_ID,
  RECORDS_DRAFT_VERTICES_ID,
  updateRecordsOverlay,
  updateSelectedRecordHighlight,
} from '../layers/builtins/recordsOverlayLayer';
import { extractPrimaryRing, ringAreaM2 } from '../records/buildingGeometry';
import {
  addDrawVertex,
  addSplitPoint,
  beginEditBuilding,
  beginSplitBuilding,
  commitDrawnBuilding,
  getRecordsState,
  insertDrawVertex,
  moveDrawVertex,
  quickDeleteBuilding,
  removeDrawVertex,
  setPlacePinSpec,
  subscribeRecords,
} from '../records/store';
import {
  WATERSHED_CANDIDATES_ID,
  WATERSHED_STREAMS_LINE_ID,
  updateWatershedOverlay,
} from '../layers/builtins/watershedLayer';
import {
  addDamAxisPoint,
  getWaterState,
  handleHydroMapClick,
  selectWaterReach,
  setWaterTab,
  subscribeWater,
} from '../watershed/store';
import {
  ROAD_INV_BRIDGE_ID,
  ROAD_INV_JUNCTION_ID,
  ROAD_INV_JUNCTION_MINOR_ID,
  ROAD_INV_JUNCTION_SOURCE_ID,
  ROAD_INV_LINE_ID,
  ROAD_INV_MINOR_ID,
  ROAD_INV_SELECTED_ID,
  ROAD_INV_SOURCE_ID,
} from '../layers/builtins/roadInventoryLayer';


const TRAFFIC_LIGHT_SPRITE_SVG = (() => {
  const lamp = (cx: number, cy: number, color: string, lit: boolean, glowId: string) =>
    lit
      ? `<circle cx="${cx}" cy="${cy}" r="11" fill="url(#${glowId})" opacity="0.85"/><circle cx="${cx}" cy="${cy}" r="6.8" fill="${color}" stroke="#ffffff" stroke-opacity="0.65" stroke-width="1"/>`
      : `<circle cx="${cx}" cy="${cy}" r="6.2" fill="${color}" opacity="0.22"/>`;

  const housing = (xOff: number, active: 'red' | 'amber' | 'green' | 'off') => {
    const cx = xOff + 32;
    return [
      `<rect x="${cx - 2.2}" y="74" width="4.4" height="18" rx="1.5" fill="#475569" stroke="#0f172a" stroke-width="1"/>`,
      `<rect x="${cx - 13}" y="8" width="26" height="68" rx="7" fill="#0f172a" stroke="#64748b" stroke-width="2"/>`,
      lamp(cx, 23, '#ef4444', active === 'red', 'glowR'),
      lamp(cx, 42, '#f59e0b', active === 'amber', 'glowA'),
      lamp(cx, 61, '#10b981', active === 'green', 'glowG'),
    ].join('');
  };

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="96" viewBox="0 0 256 96">
    <defs>
      <radialGradient id="glowR"><stop offset="0%" stop-color="#ff6b6b" stop-opacity="1"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>
      <radialGradient id="glowA"><stop offset="0%" stop-color="#fde047" stop-opacity="1"/><stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/></radialGradient>
      <radialGradient id="glowG"><stop offset="0%" stop-color="#6ee7b7" stop-opacity="1"/><stop offset="100%" stop-color="#10b981" stop-opacity="0"/></radialGradient>
    </defs>
    ${housing(0, 'red')}
    ${housing(64, 'amber')}
    ${housing(128, 'green')}
    ${housing(192, 'off')}
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
})();

const TRAFFIC_LIGHT_ICON_MAPPING = {
  red: { x: 0, y: 0, width: 64, height: 96, anchorY: 92 },
  amber: { x: 64, y: 0, width: 64, height: 96, anchorY: 92 },
  green: { x: 128, y: 0, width: 64, height: 96, anchorY: 92 },
  off: { x: 192, y: 0, width: 64, height: 96, anchorY: 92 },
};

/** Map layers and sources drawn from the active LGU's own files; removed and re-added when it changes. */
const PLACE_SCOPED_LAYERS = [
  DEM_RELIEF_LAYER_ID,
  DEM_SLOPE_LAYER_ID,
  CONTOURS_LABEL_LAYER_ID,
  CONTOURS_MAJOR_LAYER_ID,
  CONTOURS_MINOR_LAYER_ID,
  ROAD_INV_BRIDGE_ID,
  ROAD_INV_MINOR_ID,
  ROAD_INV_LINE_ID,
  ROAD_INV_SELECTED_ID,
  ROAD_INV_JUNCTION_MINOR_ID,
  ROAD_INV_JUNCTION_ID,
];
const PLACE_SCOPED_SOURCES = [
  DEM_RELIEF_SOURCE_ID,
  DEM_SLOPE_SOURCE_ID,
  CONTOURS_SOURCE_ID,
  ROAD_INV_SOURCE_ID,
  ROAD_INV_JUNCTION_SOURCE_ID,
];
/** Congestion and queue colours: the shared status palette as RGB for deck.gl. */
const LOS_RGB = {
  good: hexToRgb(STATUS.good),
  warning: hexToRgb(STATUS.warning),
  serious: hexToRgb(STATUS.serious),
  critical: hexToRgb(STATUS.critical),
  severe: hexToRgb(STATUS.severe),
};
/** Share of the gap to a followed traveller closed each frame (smooth tracking, quick catch-up after a gesture). */
const FOLLOW_GLIDE = 0.3;
/** Area layers a click selects only when no road, junction, stream or other feature is within reach. */
const BACKGROUND_PICK_LAYERS: ReadonlySet<string> = new Set([BOUNDARIES_FILL_ID, BOUNDARIES_CITY_FILL_ID]);
const NO_BACKGROUND_LAYERS: ReadonlySet<string> = new Set();

const ESRI_SATELLITE_STYLE: StyleSpecification = {
  version: 8,
  projection: { type: 'mercator' },
  sources: {
    'esri-world-imagery': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 18,
      attribution: 'Tiles © Esri',
    },
  },
  layers: [
    {
      id: 'esri-world-imagery-layer',
      type: 'raster',
      source: 'esri-world-imagery',
    },
  ],
};

function buildGoogleSatelliteStyle(
  session: string,
  apiKey: string
): StyleSpecification {
  return {
    version: 8,
    projection: { type: 'mercator' },
    sources: {
      'google-satellite': {
        type: 'raster',
        tiles: [buildGoogleSatelliteTileUrl(session, apiKey)],
        tileSize: 256,
        maxzoom: 20,
        attribution: 'Imagery © Google',
      },
    },
    layers: [
      {
        id: 'google-satellite-layer',
        type: 'raster',
        source: 'google-satellite',
      },
    ],
  };
}

/** Car and motorcycle trips start from vehicle-owning homes (building_socio.bin); skipped when it is absent. */
function attachHomeVehicles(sim: MobilitySimulation, ds: MobilityDataset): void {
  const b = ds.buildings;
  if (!b?.gersIds) return;
  void loadBuildingSocio(import.meta.env?.BASE_URL ?? '/').then((t) => {
    if (t && b.gersIds) sim.setHomeVehicleWeights(vehicleHomeWeights(t, b.gersIds, b.count));
  });
}

let pmtilesProtocolRegistered = false;

function ensurePmtilesProtocol(): void {
  if (pmtilesProtocolRegistered) return;
  const protocol = new Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);
  pmtilesProtocolRegistered = true;
}

function getBasemapStyle(theme: BasemapTheme): string | StyleSpecification {
  if (theme === 'light') {
    return 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';
  }
  if (theme === 'satellite') {
    return ESRI_SATELLITE_STYLE;
  }
  if (theme === 'night') {
    return buildNightStyle(null, '');
  }
  return 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';
}

function computeSunLightAndSky(sunHour: number, theme: BasemapTheme) {
  const clamped = Math.max(6, Math.min(19, sunHour));
  const t = (clamped - 6) / 13; // 0 at 06:00, 1 at 19:00
  const azimuth = 85 + t * 190; // East -> South -> West
  const noonDist = Math.abs(clamped - 12.5) / 6.5;
  const polar = 22 + noonDist * 56; // 22 deg near solar noon, 78 deg low sun
  const isGolden = clamped < 8 || clamped > 16.5;

  const lightColor = isGolden
    ? '#ffd9a8'
    : theme === 'light'
      ? '#fffcf5'
      : '#f8fafc';
  const intensity = isGolden ? 0.52 : 0.42;

  const skyColor =
    theme === 'light'
      ? isGolden
        ? '#f59e0b'
        : '#38bdf8'
      : isGolden
        ? '#1e1b4b'
        : '#0f172a';
  const horizonColor =
    theme === 'light'
      ? isGolden
        ? '#fde68a'
        : '#e0f2fe'
      : isGolden
        ? '#7c2d12'
        : '#1e293b';

  return {
    light: {
      anchor: 'viewport' as const,
      color: lightColor,
      intensity,
      position: [1.35, azimuth, polar] as [number, number, number],
    },
    sky: {
      'sky-color': skyColor,
      'horizon-color': horizonColor,
      'sky-horizon-blend': 0.5,
      'atmosphere-blend': theme === 'light' ? 0.7 : 0.45,
    },
  };
}

function computePolygonCentroid(points: [number, number][]): [number, number] {
  if (points.length === 0) return [0, 0];
  let sumLon = 0;
  let sumLat = 0;
  for (const [lon, lat] of points) {
    sumLon += lon;
    sumLat += lat;
  }
  return [sumLon / points.length, sumLat / points.length];
}

function buildMeasureDeckLayers(
  mode: MeasureMode,
  points: [number, number][],
  getGroundZ: (lon: number, lat: number) => number
) {
  if (mode === 'off' || points.length === 0) return [];

  const result = [];
  const liftPath = points.map(
    ([lon, lat]): [number, number, number] => [lon, lat, getGroundZ(lon, lat) + 2]
  );

  if (mode === 'distance' && points.length >= 2) {
    result.push(
      new PathLayer({
        id: 'measure-path',
        data: [{ path: liftPath }],
        getPath: (d: { path: [number, number, number][] }) => d.path,
        getColor: [56, 189, 248, 240],
        getWidth: 4,
        widthUnits: 'pixels',
        pickable: false,
      })
    );

    const last = points[points.length - 1];
    result.push(
      new TextLayer({
        id: 'measure-distance-label',
        data: [
          {
            position: [last[0], last[1], getGroundZ(last[0], last[1]) + 14],
            text: formatDistance(computePathLengthMeters(points)),
          },
        ],
        getPosition: (d: { position: [number, number, number] }) => d.position,
        getText: (d: { text: string }) => d.text,
        getSize: 13,
        sizeUnits: 'pixels',
        getPixelOffset: [0, -18],
        getColor: [248, 250, 252, 255],
        background: true,
        getBackgroundColor: [15, 23, 42, 220],
        backgroundPadding: [6, 3],
        characterSet: 'auto',
        fontFamily: 'JetBrains Mono, monospace',
        fontWeight: 700,
      })
    );
  }

  if (mode === 'area') {
    if (points.length === 2) {
      result.push(
        new PathLayer({
          id: 'measure-area-edge',
          data: [{ path: liftPath }],
          getPath: (d: { path: [number, number, number][] }) => d.path,
          getColor: [251, 191, 36, 235],
          getWidth: 3,
          widthUnits: 'pixels',
        })
      );
    } else if (points.length >= 3) {
      result.push(
        new PolygonLayer({
          id: 'measure-area-poly',
          data: [{ contour: liftPath }],
          getPolygon: (d: { contour: [number, number, number][] }) => d.contour,
          filled: true,
          stroked: true,
          getFillColor: [251, 191, 36, 72],
          getLineColor: [251, 191, 36, 240],
          getLineWidth: 3,
          lineWidthUnits: 'pixels',
        })
      );

      const center = computePolygonCentroid(points);
      result.push(
        new TextLayer({
          id: 'measure-area-label',
          data: [
            {
              position: [
                center[0],
                center[1],
                getGroundZ(center[0], center[1]) + 14,
              ],
              text: formatArea(computePolygonAreaSqMeters(points)),
            },
          ],
          getPosition: (d: { position: [number, number, number] }) => d.position,
          getText: (d: { text: string }) => d.text,
          getSize: 13,
          sizeUnits: 'pixels',
          getColor: [254, 243, 199, 255],
          background: true,
          getBackgroundColor: [15, 23, 42, 220],
          backgroundPadding: [6, 3],
          characterSet: 'auto',
          fontFamily: 'JetBrains Mono, monospace',
          fontWeight: 700,
        })
      );
    }
  }

  result.push(
    new ScatterplotLayer({
      id: 'measure-vertices',
      data: points.map((p, idx) => ({
        position: [p[0], p[1], getGroundZ(p[0], p[1]) + 4],
        idx,
      })),
      getPosition: (d: { position: [number, number, number] }) => d.position,
      getRadius: 6,
      radiusUnits: 'pixels',
      stroked: true,
      getFillColor: [255, 255, 255, 255],
      getLineColor: mode === 'area' ? [251, 191, 36, 255] : [56, 189, 248, 255],
      lineWidthMinPixels: 2,
    })
  );

  return result;
}

interface TwinViewportProps {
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

function buildAgentFeatureProps(info: SelectedAgentInfo, arrived: boolean) {
  return {
    origin_barangay: info.originZone,
    dest_barangay: info.destZone,
    purpose: info.purpose,
    purpose_label: info.purposeLabel,
    mode: info.mode,
    mode_label: info.modeLabel,
    passengers: info.passengers,
    pcu: info.pcu,
    channel: info.channel,
    free_flow_speed_kmh: info.freeFlowSpeedKmh,
    speed_kmh: arrived ? 0 : info.speedKmh,
    current_link_vc: info.currentLinkVc,
    distance_km: info.distanceKm,
    duration_min: info.durationMin,
    progress_pct: arrived ? 100 : info.progressPct,
    eta_min: arrived ? 0 : info.etaMin,
    arrived,
    trip_serial: info.tripSerial,
    sample_scale: info.sampleScale,
    represented_travellers: info.representedTravellers,
    depart_hours: info.departHours,
    elapsed_min: info.elapsedMin,
    delay_min: info.delayMin,
    travelled_km: arrived ? info.distanceKm : info.distanceTravelledKm,
    remaining_km: arrived ? 0 : info.distanceRemainingKm,
    link_index: info.linkIndex,
    link_count: info.linkCount,
    origin_bldg_class: info.originBuilding?.bclass,
    origin_bldg_name: info.originBuilding?.name ?? undefined,
    origin_bldg_area_m2: info.originBuilding?.areaM2,
    origin_bldg_role: info.originBuilding?.role,
    origin_bldg_access_m: info.originBuilding?.accessM,
    origin_bldg_id: info.originBuilding?.id ?? undefined,
    origin_bldg_lon: info.originBuilding?.lon,
    origin_bldg_lat: info.originBuilding?.lat,
    dest_bldg_class: info.destBuilding?.bclass,
    dest_bldg_name: info.destBuilding?.name ?? undefined,
    dest_bldg_area_m2: info.destBuilding?.areaM2,
    dest_bldg_role: info.destBuilding?.role,
    dest_bldg_access_m: info.destBuilding?.accessM,
    dest_bldg_id: info.destBuilding?.id ?? undefined,
    dest_bldg_lon: info.destBuilding?.lon,
    dest_bldg_lat: info.destBuilding?.lat,
  };
}

export function TwinViewport({
  measureMode,
  measurePoints,
  onAddMeasurePoint,
  sitePickMode = false,
  siteCenter = null,
  siteRadiusM = 500,
  onPickSite,
  profileHoverCoord = null,
  onMapReady,
  onNotify,
}: TwinViewportProps) {
  const {
    layers,
    layerState,
    theme,
    buildingColorMode,
    populationSource,
    demSource,
    buildingConfidenceFilter,
    powerGridFilters,
    roadInventoryColorBy,
    socioHeatmapMetric,
    barangayChoropleth,
    barangayAnalytics,
    selectedBarangayName,
    setSelectedBarangayName,
    poiCategoryFilter,
    buildingPois,
    terrainEnabled,
    terrainExaggeration,
    sunHour,
    selectedFeature,
    setSelectedFeature,
    demManifest,
    sampleElevation,
    googleMapsApiKey,
    initialUrlState,
    registerLayer,
    mobilityPlaying,
    placeVersion,
    followView,
    mobilityTimeHours,
    setMobilityTimeHours,
    mobilitySpeed,
    mobilityAgentCount,
    mobilityBetaScale,
    mobilityEnabledModes,
    mobilityBarangayFilter,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityGravityLambda,
    mobilityAttrBlend,
    mobilityColorMode,
    mobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    mobilitySignalControlMode,
    mobilityShowSignals,
    setMobilityStats,
    selectedAgentRoute,
    setSelectedAgentRoute,
    followAgent,
    setFollowAgent,
  } = useTwinStore();
  const satelliteSource = useSatelliteSource();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const selectedAgentRef = useRef<{
    slug: string;
    index: number;
    serial: number;
    origin: [number, number];
    dest: [number, number];
  } | null>(null);
  const overlayRef = useRef<MapLibreOverlay | null>(null);
  const styleReadyRef = useRef(false);
  // Night starts with Black Marble only; the theme effect then swaps in the style with settlement lights.
  const prevStyleKeyRef = useRef<string>(theme === 'night' ? 'night:initial' : `${theme}:default`);
  const hoveredBuildingIdRef = useRef<string | number | null>(null);
  const prevSelectedBuildingIdRef = useRef<string | number | null>(null);
  const prevCatMatchIdsRef = useRef<string[]>([]);
  const cursorRafRef = useRef<number | null>(null);
  const cursorPendingRef = useRef<[number, number] | null>(null);
  const pickableLayerMetaRef = useRef<
    Array<{ mapLayerId: string; def: TwinLayerDefinition }>
  >([]);

  interface LguSimEntry {
    slug: string;
    baseDataset: MobilityDataset;
    dataset: MobilityDataset;
    sim: MobilitySimulation;
    congestedRoads: CongestedEdgeSegment[];
    lastUsedMs: number;
  }
  const MAX_VISIBLE_SIM_LGUS = 6;
  const MAX_CACHED_SIM_LGUS = 8;

  const mobilitySimsRef = useRef<Map<string, LguSimEntry>>(new Map());
  const mobilityVisibleSlugsRef = useRef<string[]>([]);
  const mobilitySimLiveVersionRef = useRef(0);

  // While following a traveller, the wheel and pinch zoom around the screen centre (the traveller), not the cursor.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const opts = followAgent ? { around: 'center' as const } : undefined;
    if (map.scrollZoom.isEnabled()) map.scrollZoom.enable(opts);
    if (map.touchZoomRotate.isEnabled()) map.touchZoomRotate.enable(opts);
  }, [followAgent]);

  // "People" colour mode: give every building its estimated residents as feature state 'res'
  // (building_population.bin, or the WorldPop-only estimate), in chunks so the map stays responsive.
  useEffect(() => {
    if (buildingColorMode !== 'population') return;
    // Region tiles carry these values as attributes: no per-building loop needed.
    if (regionFile('buildings')) return;
    let cancelled = false;
    void loadBuildingPopulation(import.meta.env?.BASE_URL ?? '/', populationSource).then((table) => {
      if (!table || cancelled) return;
      let i = 0;
      const step = () => {
        const map = mapRef.current;
        if (cancelled) return;
        if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) {
          // Map or building tiles not ready yet (first load with this mode in the URL): try again shortly.
          window.setTimeout(step, 300);
          return;
        }
        const end = Math.min(table.n, i + 6000);
        for (; i < end; i += 1) {
          map.setFeatureState(
            { source: BUILDINGS_SOURCE_ID, sourceLayer: 'buildings', id: idAt(table, i) },
            { res: residentsAt(table, i) }
          );
        }
        if (i < table.n) requestAnimationFrame(step);
      };
      step();
    });
    return () => {
      cancelled = true;
    };
  }, [buildingColorMode, populationSource, theme]);

  // "Year built" colour mode: first year each building shows up in Open Buildings 2.5D Temporal, as
  // feature state 'fy' (building_first_seen.bin), in chunks like the People mode above.
  useEffect(() => {
    if (buildingColorMode !== 'yearBuilt') return;
    // Region tiles carry these values as attributes: no per-building loop needed.
    if (regionFile('buildings')) return;
    let cancelled = false;
    void loadBuildingFirstSeen(import.meta.env?.BASE_URL ?? '/').then((table) => {
      if (!table || cancelled) return;
      let i = 0;
      const step = () => {
        const map = mapRef.current;
        if (cancelled) return;
        if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) {
          // Map or building tiles not ready yet (first load with this mode in the URL): try again shortly.
          window.setTimeout(step, 300);
          return;
        }
        const end = Math.min(table.n, i + 6000);
        for (; i < end; i += 1) {
          map.setFeatureState(
            { source: BUILDINGS_SOURCE_ID, sourceLayer: 'buildings', id: firstSeenIdAt(table, i) },
            { fy: table.code[i] }
          );
        }
        if (i < table.n) requestAnimationFrame(step);
      };
      step();
    });
    return () => {
      cancelled = true;
    };
  }, [buildingColorMode, theme]);

  // "Electricity" colour mode: night-light electrification class per building (HREA 2020) as feature
  // state 'el' (building_electrification.bin), in chunks like the People mode above.
  useEffect(() => {
    if (buildingColorMode !== 'electricity') return;
    // Region tiles carry these values as attributes: no per-building loop needed.
    if (regionFile('buildings')) return;
    let cancelled = false;
    void loadBuildingElectrification(import.meta.env?.BASE_URL ?? '/').then((table) => {
      if (!table || cancelled) return;
      let i = 0;
      const step = () => {
        const map = mapRef.current;
        if (cancelled) return;
        if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) {
          // Map or building tiles not ready yet (first load with this mode in the URL): try again shortly.
          window.setTimeout(step, 300);
          return;
        }
        const end = Math.min(table.n, i + 6000);
        for (; i < end; i += 1) {
          map.setFeatureState(
            { source: BUILDINGS_SOURCE_ID, sourceLayer: 'buildings', id: electrificationIdAt(table, i) },
            { el: table.cls[i] }
          );
        }
        if (i < table.n) requestAnimationFrame(step);
      };
      step();
    });
    return () => {
      cancelled = true;
    };
  }, [buildingColorMode, theme]);

  // "Vehicles" / "Poverty" colour modes: whole-percent car-household share 'cs' and poverty likelihood 'pv'
  // per building (building_socio.bin) as feature state, in chunks like the Electricity mode above.
  useEffect(() => {
    if (buildingColorMode !== 'vehicles' && buildingColorMode !== 'poverty') return;
    // Region tiles carry these values as attributes.
    if (regionFile('buildings')) return;
    let cancelled = false;
    void loadBuildingSocio(import.meta.env?.BASE_URL ?? '/').then((table) => {
      if (!table || cancelled) return;
      let i = 0;
      const step = () => {
        const map = mapRef.current;
        if (cancelled) return;
        if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) {
          window.setTimeout(step, 300);
          return;
        }
        const end = Math.min(table.n, i + 6000);
        for (; i < end; i += 1) {
          const v = socioPercents(table, i);
          if (v) map.setFeatureState({ source: BUILDINGS_SOURCE_ID, sourceLayer: 'buildings', id: socioIdAt(table, i) }, v);
        }
        if (i < table.n) requestAnimationFrame(step);
      };
      step();
    });
    return () => {
      cancelled = true;
    };
  }, [buildingColorMode, theme]);

  // "Land Value & RPT" colour mode: per-building BIR zonal price/m² (building_zonal.bin) as feature-state 'zv'
  // plus a live building-seeded Voronoi land surface underneath the 3D buildings.
  // Building names: only the ones switched on from the inspector (see layers/mapLabels).
  const labeledBuildingIds = useLabeledBuildingIds();
  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer(BUILDINGS_LABELS_LAYER_ID)) map.setFilter(BUILDINGS_LABELS_LAYER_ID, buildingLabelFilter(labeledBuildingIds));
  }, [labeledBuildingIds]);

  useEffect(() => {
    const map = mapRef.current;
    if (buildingColorMode !== 'landValue') {
      if (map) clearLandValueVoronoi(map);
      return;
    }
    let cancelled = false;
    const baseUrl = import.meta.env?.BASE_URL ?? '/';

    const refreshVoronoi = () => {
      const m = mapRef.current;
      if (!m || cancelled) return;
      void updateLandValueVoronoi(
        m,
        latestRef.current.barangayAnalytics?.barangays ?? [],
        baseUrl
      );
    };

    void loadBuildingZonal(baseUrl).then((table) => {
      if (!table || cancelled) return;
      let i = 0;
      const step = () => {
        const m = mapRef.current;
        if (cancelled) return;
        if (!m || !m.getSource(BUILDINGS_SOURCE_ID)) {
          window.setTimeout(step, 300);
          return;
        }
        const end = Math.min(table.n, i + 6000);
        for (; i < end; i += 1) {
          setBuildingState(m, zonalIdAt(table, i), { zv: zonalValueAt(table, i) });
        }
        if (i < table.n) requestAnimationFrame(step);
      };
      step();
      refreshVoronoi();
    });

    let debounceTimer: number | null = null;
    const onMove = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        refreshVoronoi();
      }, 140);
    };

    if (map) {
      map.on('moveend', onMove);
      refreshVoronoi();
    }

    return () => {
      cancelled = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      if (map) {
        map.off('moveend', onMove);
        clearLandValueVoronoi(map);
      }
    };
  }, [buildingColorMode, theme, placeVersion]);

  // "Hazards & DRRM" colour mode: per-building storm surge / low-lying exposure (building_hazard.bin) as feature-state 'hz'.
  useEffect(() => {
    if (buildingColorMode !== 'hazard') return;
    let cancelled = false;
    void loadBuildingHazard(import.meta.env?.BASE_URL ?? '/').then((table) => {
      if (!table || cancelled) return;
      let i = 0;
      const step = () => {
        const map = mapRef.current;
        if (cancelled) return;
        if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) {
          window.setTimeout(step, 300);
          return;
        }
        const end = Math.min(table.n, i + 6000);
        for (; i < end; i += 1) {
          const code = hazardCodeAt(table, i);
          if (code > 0) setBuildingState(map, hazardIdAt(table, i), { hz: code });
        }
        if (i < table.n) requestAnimationFrame(step);
      };
      step();
    });
    return () => {
      cancelled = true;
    };
  }, [buildingColorMode, theme, placeVersion]);
  const groundTimerRef = useRef<number | null>(null);

  /**
   * Sample the terrain MapLibre actually draws at the road vertices in and around the view, so mobility
   * particles and route lines sit on the visible ground instead of on a separate elevation estimate.
   * Debounced: runs after moves, terrain tile loads, and terrain / exaggeration changes.
   */
  const scheduleGroundRefresh = useCallback(() => {
    if (groundTimerRef.current !== null) window.clearTimeout(groundTimerRef.current);
    groundTimerRef.current = window.setTimeout(() => {
      groundTimerRef.current = null;
      const map = mapRef.current;
      const snap = latestRef.current;
      if (!map || !snap.terrainEnabled) return;
      const terrain = (map as unknown as {
        terrain?: { getElevationForLngLatZoom(lnglat: maplibregl.LngLat, zoom: number): number } | null;
      }).terrain;
      if (!terrain) return;
      const b = map.getBounds();
      const padX = (b.getEast() - b.getWest()) * 0.25;
      const padY = (b.getNorth() - b.getSouth()) * 0.25;
      const sampleElev = (lon: number, lat: number) =>
        terrain.getElevationForLngLatZoom(new maplibregl.LngLat(lon, lat), 13);
      const bounds: [number, number, number, number] = [
        b.getWest() - padX,
        b.getSouth() - padY,
        b.getEast() + padX,
        b.getNorth() + padY,
      ];
      // Zoom 13 = the terrain tiles' max zoom; MapLibre falls back to the loaded parent tile when needed.
      for (const entry of mobilitySimsRef.current.values()) {
        entry.sim.updateGroundHeights(sampleElev, snap.terrainExaggeration, bounds);
      }
    }, 250);
  }, []);

  useEffect(() => {
    scheduleGroundRefresh();
  }, [terrainEnabled, terrainExaggeration, demSource, scheduleGroundRefresh]);
  const mobilityLoadingSlugsRef = useRef<Set<string>>(new Set());
  const mobilityFailedSlugsRef = useRef<Set<string>>(new Set());
  const mobilityAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const mobilityFrameTickRef = useRef(0);
  const mobilitySimTimeRef = useRef(mobilityTimeHours);
  const mobilityLastSyncedTimeRef = useRef(mobilityTimeHours);
  const mobilityLastUiSyncMsRef = useRef(0);
  const mobilityLastRibbonMsRef = useRef(0);
  const [mobilityLoadedTick, setMobilityLoadedTick] = useState(0);

  const [dragOver, setDragOver] = useState(false);
  const [cursorTelemetry, setCursorTelemetry] = useState<{
    lon: number;
    lat: number;
    elev: number | null;
  } | null>(null);

  // Latest state refs for imperative MapLibre event handlers
  const latestRef = useRef({
    layers,
    layerState,
    theme,
    buildingColorMode,
    populationSource,
    demSource,
    buildingConfidenceFilter,
    powerGridFilters,
    roadInventoryColorBy,
    socioHeatmapMetric,
    barangayChoropleth,
    barangayAnalytics,
    selectedBarangayName,
    setSelectedBarangayName,
    poiCategoryFilter,
    buildingPois,
    terrainEnabled,
    terrainExaggeration,
    sunHour,
    selectedFeature,
    demManifest,
    sampleElevation,
    measureMode,
    measurePoints,
    sitePickMode,
    siteCenter,
    siteRadiusM,
    profileHoverCoord,
    mobilityPlaying,
    mobilityTimeHours,
    mobilitySpeed,
    mobilityAgentCount,
    mobilityBetaScale,
    mobilityEnabledModes,
    mobilityBarangayFilter,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityGravityLambda,
    mobilityAttrBlend,
    mobilityColorMode,
    mobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    mobilitySignalControlMode,
    mobilityShowSignals,
    selectedAgentRoute,
    followAgent,
  });
  latestRef.current = {
    layers,
    layerState,
    theme,
    buildingColorMode,
    populationSource,
    demSource,
    buildingConfidenceFilter,
    powerGridFilters,
    roadInventoryColorBy,
    socioHeatmapMetric,
    barangayChoropleth,
    barangayAnalytics,
    selectedBarangayName,
    setSelectedBarangayName,
    poiCategoryFilter,
    buildingPois,
    terrainEnabled,
    terrainExaggeration,
    sunHour,
    selectedFeature,
    demManifest,
    sampleElevation,
    measureMode,
    measurePoints,
    sitePickMode,
    siteCenter,
    siteRadiusM,
    profileHoverCoord,
    mobilityPlaying,
    mobilityTimeHours,
    mobilitySpeed,
    mobilityAgentCount,
    mobilityBetaScale,
    mobilityEnabledModes,
    mobilityBarangayFilter,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityGravityLambda,
    mobilityAttrBlend,
    mobilityColorMode,
    mobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    mobilitySignalControlMode,
    mobilityShowSignals,
    selectedAgentRoute,
    followAgent,
  };

  const tripBuildingIdsRef = useRef<{ origin: string | null; dest: string | null }>({
    origin: null,
    dest: null,
  });

  /** Colour the followed traveller's origin (green) and destination (red) buildings. */
  const setTripBuildingHighlights = useCallback(
    (origin: string | null, dest: string | null) => {
      const map = mapRef.current;
      const prev = tripBuildingIdsRef.current;
      tripBuildingIdsRef.current = { origin, dest };
      if (!map || !map.getSource(BUILDINGS_SOURCE_ID)) return;
      const apply = (id: string | null, key: 'tripOrigin' | 'tripDest', on: boolean) => {
        if (!id) return;
        setBuildingState(map, id, { [key]: on });
      };
      apply(prev.origin, 'tripOrigin', false);
      apply(prev.dest, 'tripDest', false);
      apply(origin, 'tripOrigin', true);
      apply(dest, 'tripDest', true);
    },
    []
  );

  const syncBuildingFeatureStates = useCallback((map: maplibregl.Map) => {
    const selectedRecordId =
      latestRef.current.selectedFeature?.layerId === 'records-overlay'
        ? String(
            latestRef.current.selectedFeature.properties?.recordId ??
              latestRef.current.selectedFeature.id ??
              ''
          )
        : null;
    updateSelectedRecordHighlight(map, selectedRecordId || null);

    if (!map.getSource(BUILDINGS_SOURCE_ID)) return;

    const currentSelectedId =
      latestRef.current.selectedFeature?.layerId === 'buildings'
        ? latestRef.current.selectedFeature.id ?? null
        : null;

    if (
      prevSelectedBuildingIdRef.current !== null &&
      prevSelectedBuildingIdRef.current !== currentSelectedId
    ) {
      setBuildingState(map, prevSelectedBuildingIdRef.current, { selected: false });
    }

    if (currentSelectedId !== null) {
      setBuildingState(map, currentSelectedId, { selected: true });
    }
    prevSelectedBuildingIdRef.current = currentSelectedId;

    if (hoveredBuildingIdRef.current !== null) {
      setBuildingState(map, hoveredBuildingIdRef.current, { hover: true });
    }

    for (const prevId of prevCatMatchIdsRef.current) {
      setBuildingState(map, prevId, { catMatch: false });
    }

    const activeCat = latestRef.current.poiCategoryFilter;
    const nextMatchedIds: string[] = [];
    if (activeCat && activeCat !== 'all') {
      for (const rec of Object.values(latestRef.current.buildingPois)) {
        if (rec.pois?.some((p) => p.category === activeCat)) {
          nextMatchedIds.push(rec.id);
          setBuildingState(map, rec.id, { catMatch: true });
        }
      }
    }
    prevCatMatchIdsRef.current = nextMatchedIds;
  }, []);

  const buildAllDeckLayers = useCallback(() => {
    const snap = latestRef.current;
    const deckLayers = snap.layers
      .filter((layer) => layer.engine === 'deck' && layer.buildDeckLayer)
      .flatMap((layer) => {
        const entry: LayerStateEntry = snap.layerState[layer.id] ?? {
          visible: layer.defaultVisible,
          opacity: layer.defaultOpacity,
          style: layer.defaultStyle,
        };
        const built = layer.buildDeckLayer?.({
          visible: entry.visible,
          opacity: entry.opacity,
          theme: snap.theme,
          buildingColorMode: snap.buildingColorMode,
          sunHour: snap.sunHour,
          terrainEnabled: snap.terrainEnabled,
          terrainExaggeration: snap.terrainExaggeration,
          sampleElevation: snap.sampleElevation,
          style: entry.style ?? layer.defaultStyle,
          selectedFeature: snap.selectedFeature,
          onSelectFeature: (feature) => {
            const recSt = getRecordsState();
            if (
              latestRef.current.measureMode === 'off' &&
              !latestRef.current.sitePickMode &&
              !recSt.placePinSpec &&
              !recSt.placeBuildingMode &&
              recSt.buildingDraw.tool === 'none'
            ) {
              setSelectedFeature(feature);
            }
          },
        });
        if (!built) return [];
        return Array.isArray(built) ? built : [built];
      });

    const getGroundZ = (lon: number, lat: number): number => {
      if (!snap.terrainEnabled) return 0;
      const e = snap.sampleElevation(lon, lat);
      return e !== null ? e * snap.terrainExaggeration : 0;
    };

    const overlayLayers = [];

    if (snap.siteCenter) {
      const [sLon, sLat] = snap.siteCenter;
      const sZ = getGroundZ(sLon, sLat) + 3;
      overlayLayers.push(
        new ScatterplotLayer({
          id: 'site-catchment-ring',
          data: [{ position: [sLon, sLat, sZ] }],
          getPosition: (d: { position: [number, number, number] }) => d.position,
          getRadius: snap.siteRadiusM,
          radiusUnits: 'meters',
          filled: true,
          stroked: true,
          getFillColor: [16, 185, 129, 40],
          getLineColor: [52, 211, 153, 235],
          lineWidthMinPixels: 2,
          pickable: false,
        }),
        new ScatterplotLayer({
          id: 'site-catchment-pin',
          data: [{ position: [sLon, sLat, sZ + 2] }],
          getPosition: (d: { position: [number, number, number] }) => d.position,
          getRadius: 7,
          radiusUnits: 'pixels',
          filled: true,
          stroked: true,
          getFillColor: [16, 185, 129, 255],
          getLineColor: [255, 255, 255, 255],
          lineWidthMinPixels: 2,
          pickable: false,
        })
      );
    }

    if (snap.profileHoverCoord) {
      const [hLon, hLat] = snap.profileHoverCoord;
      const hZ = getGroundZ(hLon, hLat) + 6;
      overlayLayers.push(
        new ScatterplotLayer({
          id: 'profile-hover-marker',
          data: [{ position: [hLon, hLat, hZ] }],
          getPosition: (d: { position: [number, number, number] }) => d.position,
          getRadius: 8,
          radiusUnits: 'pixels',
          filled: true,
          stroked: true,
          getFillColor: [253, 224, 71, 255],
          getLineColor: [15, 23, 42, 255],
          lineWidthMinPixels: 2,
          pickable: false,
        })
      );
    }

    const mobilityLayers = [];
    const mobilityEntry = snap.layerState.mobility;
    const mobilityVisible = Boolean(mobilityEntry?.visible);
    const mobilityOpacity = mobilityEntry?.opacity ?? 0.95;

    if (mobilityVisible) {
      const zoom = mapRef.current?.getZoom() ?? 13.5;
      const isStreetZoom = zoom >= 14.3;
      const tick = mobilityFrameTickRef.current;
      const selJunctionSlug =
        (snap.selectedFeature?.properties?.lguSlug as string | undefined) ?? PLACE_SLUG;

      for (const slug of mobilityVisibleSlugsRef.current) {
        const entry = mobilitySimsRef.current.get(slug);
        if (!entry) continue;
        const sim = entry.sim;

        if (
          snap.mobilityShowCongestedRoads &&
          snap.mobilityCongestionEnabled &&
          entry.congestedRoads.length > 0
        ) {
          const jammed = entry.congestedRoads.filter((d) => d.vc >= 0.85);
          if (jammed.length > 0) {
            mobilityLayers.push(
              new PathLayer<CongestedEdgeSegment>({
                id: `mobility-congested-glow-${slug}`,
                data: jammed,
                getPath: (d) => d.path,
                getColor: (d): [number, number, number, number] =>
                  d.vc >= 1.25
                    ? [...LOS_RGB.severe, 70]
                    : d.vc >= 1.05
                      ? [...LOS_RGB.critical, 68]
                      : [...LOS_RGB.serious, 55],
                getWidth: (d) =>
                  (3.5 + Math.min(7, Math.sqrt(Math.max(1, d.pcu)) * 0.55)) * 2.1,
                widthUnits: 'pixels',
                capRounded: true,
                jointRounded: true,
                pickable: false,
                opacity: mobilityOpacity,
              })
            );
          }
          mobilityLayers.push(
            new PathLayer<CongestedEdgeSegment>({
              id: `mobility-congested-roads-${slug}`,
              data: entry.congestedRoads,
              getPath: (d) => d.path,
              getColor: (d): [number, number, number, number] =>
                // Level of service in the shared status colours: B-C good, D warning, E serious, F critical, F+ severe.
                d.vc >= 1.25
                  ? [...LOS_RGB.severe, 235]
                  : d.vc >= 1.05
                    ? [...LOS_RGB.critical, 230]
                    : d.vc >= 0.85
                      ? [...LOS_RGB.serious, 210]
                      : d.vc >= 0.6
                        ? [...LOS_RGB.warning, 165]
                        : [...LOS_RGB.good, 115],
              getWidth: (d) =>
                1.6 + Math.min(5.5, Math.sqrt(Math.max(1, d.pcu)) * 0.48) + Math.min(2, d.vc),
              widthUnits: 'pixels',
              capRounded: true,
              jointRounded: true,
              pickable: false,
              opacity: mobilityOpacity,
            })
          );
        }

        const slice = sim.getRenderSlice();
        if (slice.count > 0) {
          const handleAgentClick = (info: { index?: number }) => {
            const cur = latestRef.current;
            if (cur.measureMode !== 'off' || cur.sitePickMode) return false;
            const activeSim = mobilitySimsRef.current.get(slug)?.sim;
            if (
              !activeSim ||
              typeof info.index !== 'number' ||
              info.index < 0
            ) {
              return false;
            }
            const agentInfo = activeSim.getAgentInfo(
              info.index,
              cur.terrainEnabled,
              cur.terrainExaggeration,
              cur.mobilityCongestionEnabled
            );
            if (!agentInfo) return false;

            setSelectedAgentRoute(agentInfo.routePath);
            setTripBuildingHighlights(
              agentInfo.originBuilding?.id ?? null,
              agentInfo.destBuilding?.id ?? null
            );
            selectedAgentRef.current = {
              slug,
              index: agentInfo.agentId,
              serial: agentInfo.tripSerial,
              origin: agentInfo.originCoords,
              dest: agentInfo.destCoords,
            };
            setSelectedFeature({
              layerId: 'mobility',
              layerName: 'Mobility Traveller',
              id: agentInfo.agentId,
              coordinates: agentInfo.coordinates,
              properties: buildAgentFeatureProps(agentInfo, false),
            });
            return true;
          };

          if (isStreetZoom) {
            mobilityLayers.push(
              new LineLayer({
                id: `mobility-swarm-capsules-${slug}`,
                data: {
                  length: slice.count,
                  attributes: {
                    getSourcePosition: { value: slice.tailPositions, size: 3 },
                    getTargetPosition: { value: slice.positions, size: 3 },
                    getColor: { value: slice.colors, size: 4, normalized: true },
                    getWidth: { value: slice.widths, size: 1 },
                  },
                },
                widthUnits: 'meters',
                widthMinPixels: 2.0,
                widthMaxPixels: 14.0,
                opacity: mobilityOpacity,
                pickable: true,
                autoHighlight: true,
                highlightColor: [255, 255, 255, 220],
                updateTriggers: {
                  getSourcePosition: tick,
                  getTargetPosition: tick,
                  getColor: tick,
                  getWidth: tick,
                },
                onClick: handleAgentClick,
              })
            );
            if (slice.brakeCount > 0) {
              mobilityLayers.push(
                new ScatterplotLayer({
                  id: `mobility-brake-lights-${slug}`,
                  data: {
                    length: slice.brakeCount,
                    attributes: {
                      getPosition: { value: slice.brakePositions, size: 3 },
                    },
                  },
                  getFillColor: [...LOS_RGB.critical, 235],
                  getRadius: 1.0,
                  radiusUnits: 'meters',
                  radiusMinPixels: 1.8,
                  radiusMaxPixels: 4.5,
                  opacity: mobilityOpacity,
                  pickable: false,
                  updateTriggers: {
                    getPosition: tick,
                  },
                })
              );
            }
          } else {
            mobilityLayers.push(
              new ScatterplotLayer({
                id: `mobility-swarm-dots-${slug}`,
                data: {
                  length: slice.count,
                  attributes: {
                    getPosition: { value: slice.positions, size: 3 },
                    getFillColor: { value: slice.colors, size: 4, normalized: true },
                    getRadius: { value: slice.radii, size: 1 },
                  },
                },
                radiusUnits: 'pixels',
                radiusMinPixels: 1.6,
                radiusMaxPixels: 5.5,
                opacity: mobilityOpacity,
                pickable: true,
                autoHighlight: true,
                highlightColor: [255, 255, 255, 220],
                updateTriggers: {
                  getPosition: tick,
                  getFillColor: tick,
                  getRadius: tick,
                },
                onClick: handleAgentClick,
              })
            );
          }
        }

        if (snap.mobilitySignalsEnabled && snap.mobilityShowSignals) {
          const sigItems = sim.getSignalRenderItems(
            snap.terrainEnabled,
            snap.terrainExaggeration
          );
          const selJunctionId =
            snap.selectedFeature?.layerId === 'junction-signal' && selJunctionSlug === slug
              ? Number(snap.selectedFeature.id)
              : -1;

          if (selJunctionId >= 0) {
            const selApproaches = sim.getSelectedJunctionApproaches(
              selJunctionId,
              snap.terrainEnabled,
              snap.terrainExaggeration
            );
            if (selApproaches.length > 0) {
              mobilityLayers.push(
                new PathLayer<SignalApproachHighlightItem>({
                  id: `mobility-signal-approaches-${slug}`,
                  data: selApproaches,
                  getPath: (d) => d.path,
                  getColor: (d) => d.color,
                  getWidth: 5,
                  widthUnits: 'pixels',
                  capRounded: true,
                  jointRounded: true,
                  pickable: false,
                  opacity: mobilityOpacity,
                })
              );
            }
          }

          const queuedJunctions = sigItems.junctions.filter((j) => j.enabled && j.queuePcu > 2);
          if (queuedJunctions.length > 0) {
            mobilityLayers.push(
              new ScatterplotLayer<SignalJunctionRenderItem>({
                id: `mobility-signal-queue-halos-${slug}`,
                data: queuedJunctions,
                getPosition: (d) => d.position,
                getFillColor: (d) =>
                  d.queuePcu >= 20 ? [...LOS_RGB.critical, 52] : [...LOS_RGB.warning, 44],
                getLineColor: (d) =>
                  d.queuePcu >= 20 ? [...LOS_RGB.critical, 175] : [...LOS_RGB.warning, 145],
                getRadius: (d) => Math.min(42, 10 + Math.sqrt(d.queuePcu) * 4.5),
                radiusUnits: 'meters',
                radiusMinPixels: 8,
                radiusMaxPixels: 28,
                stroked: true,
                lineWidthUnits: 'pixels',
                getLineWidth: 1.5,
                opacity: mobilityOpacity,
                pickable: false,
              })
            );
          }

          const handleJunctionPick = (junctionId: number) => {
            const cur = latestRef.current;
            if (cur.measureMode !== 'off' || cur.sitePickMode) return false;
            const activeSim = mobilitySimsRef.current.get(slug)?.sim;
            if (!activeSim) return false;
            const jSnap = activeSim.getJunctionSnapshot(junctionId);
            if (!jSnap) return false;
            selectedAgentRef.current = null;
            setSelectedAgentRoute(null);
            setFollowAgent(false);
            setSelectedFeature({
              layerId: 'junction-signal',
              layerName: 'Signalized Junction',
              id: jSnap.id,
              coordinates: [jSnap.lon, jSnap.lat],
              properties: { ...(jSnap as unknown as Record<string, unknown>), lguSlug: slug },
            });
            return true;
          };

          if (zoom >= 13.5 && sigItems.stopBars.length > 0) {
            mobilityLayers.push(
              new PathLayer<SignalStopBarRenderItem>({
                id: `mobility-signal-stopbars-${slug}`,
                data: sigItems.stopBars,
                getPath: (d) => d.path,
                getColor: (d) => d.color,
                getWidth: 1.4,
                widthUnits: 'meters',
                widthMinPixels: 2.5,
                widthMaxPixels: 6.5,
                capRounded: true,
                opacity: mobilityOpacity,
                pickable: false,
              })
            );
          }

          if (zoom >= 13.5 && sigItems.heads.length > 0) {
            mobilityLayers.push(
              new IconLayer<SignalHeadRenderItem>({
                id: `mobility-signal-sprites-${slug}`,
                data: sigItems.heads,
                iconAtlas: TRAFFIC_LIGHT_SPRITE_SVG,
                iconMapping: TRAFFIC_LIGHT_ICON_MAPPING,
                getIcon: (d) => d.aspect,
                getPosition: (d) => d.position,
                getSize: zoom >= 15.8 ? 30 : zoom >= 14.5 ? 24 : 18,
                sizeUnits: 'pixels',
                billboard: true,
                opacity: mobilityOpacity,
                pickable: true,
                onClick: (info) => {
                  const item = info.object as SignalHeadRenderItem | undefined;
                  return item ? handleJunctionPick(item.junctionId) : false;
                },
              })
            );
          } else if (sigItems.heads.length > 0) {
            mobilityLayers.push(
              new ScatterplotLayer<SignalHeadRenderItem>({
                id: `mobility-signal-heads-${slug}`,
                data: sigItems.heads,
                getPosition: (d) => d.position,
                getFillColor: (d) => d.color,
                getLineColor: [15, 23, 42, 230],
                getRadius: 3.5,
                radiusUnits: 'pixels',
                radiusMinPixels: 2.5,
                radiusMaxPixels: 5,
                stroked: true,
                lineWidthUnits: 'pixels',
                getLineWidth: 1,
                opacity: mobilityOpacity,
                pickable: false,
              })
            );
          }

          const visibleArcs =
            zoom >= 14.2
              ? sigItems.countdownArcs
              : selJunctionId >= 0
                ? sigItems.countdownArcs.filter((a) => a.junctionId === selJunctionId)
                : [];
          if (visibleArcs.length > 0) {
            mobilityLayers.push(
              new PathLayer<SignalCountdownArcRenderItem>({
                id: `mobility-signal-countdowns-${slug}`,
                data: visibleArcs,
                getPath: (d) => d.path,
                getColor: (d) => d.color,
                getWidth: 2.5,
                widthUnits: 'pixels',
                capRounded: true,
                jointRounded: true,
                opacity: mobilityOpacity,
                pickable: false,
              })
            );
          }

          if (sigItems.junctions.length > 0) {
            mobilityLayers.push(
              new ScatterplotLayer<SignalJunctionRenderItem>({
                id: `mobility-signal-junctions-${slug}`,
                data: sigItems.junctions,
                getPosition: (d) => d.position,
                getFillColor: (d) =>
                  d.junctionId === selJunctionId
                    ? [56, 189, 248, 220]
                    : d.enabled
                      ? [15, 23, 42, 185]
                      : [100, 116, 139, 130],
                getLineColor: (d) =>
                  d.junctionId === selJunctionId
                    ? [255, 255, 255, 255]
                    : d.enabled
                      ? [226, 232, 240, 210]
                      : [148, 163, 184, 150],
                getRadius: (d) => (d.junctionId === selJunctionId ? 8 : 5.5),
                radiusUnits: 'pixels',
                stroked: true,
                lineWidthUnits: 'pixels',
                getLineWidth: (d) => (d.junctionId === selJunctionId ? 2.5 : 1.5),
                opacity: mobilityOpacity,
                pickable: true,
                autoHighlight: true,
                highlightColor: [56, 189, 248, 220],
                onClick: (info) => {
                  const item = info.object as SignalJunctionRenderItem | undefined;
                  return item ? handleJunctionPick(item.junctionId) : false;
                },
              })
            );
          }
        }
      }
    }

    const selAgent = selectedAgentRef.current;
    const selAgentSim = selAgent ? mobilitySimsRef.current.get(selAgent.slug)?.sim : undefined;
    if (mobilityVisible && selAgent && selAgentSim) {
      const pos = selAgentSim.getAgentPosition(selAgent.index, selAgent.serial);
      mobilityLayers.push(
        new ScatterplotLayer({
          id: 'selected-agent-endpoints',
          data: [
            { p: selAgent.origin, c: [74, 222, 128, 255] },
            { p: selAgent.dest, c: [248, 113, 113, 255] },
          ],
          getPosition: (d: { p: [number, number] }) => [d.p[0], d.p[1], getGroundZ(d.p[0], d.p[1]) + 4],
          getFillColor: (d: { c: number[] }) => d.c as [number, number, number, number],
          getLineColor: [255, 255, 255, 255],
          getRadius: 7,
          radiusUnits: 'pixels',
          stroked: true,
          lineWidthUnits: 'pixels',
          getLineWidth: 2,
          pickable: false,
        })
      );
      if (pos) {
        mobilityLayers.push(
          new ScatterplotLayer({
            id: 'selected-agent-ring',
            data: [{ p: pos }],
            getPosition: (d: { p: [number, number, number] }) => d.p,
            getRadius: 12,
            radiusUnits: 'pixels',
            stroked: true,
            filled: false,
            lineWidthUnits: 'pixels',
            getLineWidth: 3,
            getLineColor: [255, 255, 255, 255],
            pickable: false,
            updateTriggers: { getPosition: mobilityFrameTickRef.current },
          })
        );
      }
    }

    if (mobilityVisible && snap.selectedAgentRoute && snap.selectedAgentRoute.length >= 2) {
      mobilityLayers.push(
        new PathLayer({
          id: 'selected-agent-route-glow',
          data: [{ path: snap.selectedAgentRoute }],
          getPath: (d: { path: [number, number, number][] }) => d.path,
          getColor: [56, 189, 248, 95],
          getWidth: 9,
          widthUnits: 'pixels',
          capRounded: true,
          jointRounded: true,
          pickable: false,
        }),
        new PathLayer({
          id: 'selected-agent-route',
          data: [{ path: snap.selectedAgentRoute }],
          getPath: (d: { path: [number, number, number][] }) => d.path,
          getColor: [251, 191, 36, 245],
          getWidth: 4,
          widthUnits: 'pixels',
          capRounded: true,
          jointRounded: true,
          pickable: false,
        })
      );
    }

    return [
      ...deckLayers,
      ...mobilityLayers,
      ...overlayLayers,
      ...buildMeasureDeckLayers(snap.measureMode, snap.measurePoints, getGroundZ),
    ];
  }, [setSelectedAgentRoute, setSelectedFeature]);

  const applyMapLibreScene = useCallback(
    (map: maplibregl.Map) => {
      if (!styleReadyRef.current) return;
      const snap = latestRef.current;
      const nextPickable: Array<{ mapLayerId: string; def: TwinLayerDefinition }> =
        [];

      for (const layer of snap.layers) {
        if (layer.engine !== 'maplibre' || !layer.maplibre) continue;
        const entry = snap.layerState[layer.id] ?? {
          visible: layer.defaultVisible,
          opacity: layer.defaultOpacity,
          style: layer.defaultStyle,
        };
        const returnedIds = layer.maplibre({
          map,
          visible: entry.visible,
          opacity: entry.opacity,
          theme: snap.theme,
          buildingColorMode: snap.buildingColorMode,
          populationSource: snap.populationSource,
          buildingConfidenceFilter: snap.buildingConfidenceFilter,
          powerGridFilters: snap.powerGridFilters,
          roadInventoryColorBy: snap.roadInventoryColorBy,
          socioHeatmapMetric: snap.socioHeatmapMetric,
          barangayChoropleth: snap.barangayChoropleth,
          selectedBarangayName: snap.selectedBarangayName,
          poiCategoryFilter: snap.poiCategoryFilter,
          buildingPois: snap.buildingPois,
          terrainEnabled: snap.terrainEnabled,
          terrainExaggeration: snap.terrainExaggeration,
          demSource: snap.demSource,
          demManifest: snap.demManifest,
          style: entry.style ?? layer.defaultStyle,
          selectedFeature: snap.selectedFeature,
          hoveredFeatureId: hoveredBuildingIdRef.current,
        });

        const ids = Array.isArray(returnedIds)
          ? returnedIds
          : layer.pickableLayerIds ?? [];
        for (const mapLayerId of ids) {
          nextPickable.push({ mapLayerId, def: layer });
        }
      }

      pickableLayerMetaRef.current = nextPickable;

      const { light, sky } = computeSunLightAndSky(snap.sunHour, snap.theme);
      try {
        map.setLight(light);
      } catch {
        // Ignore if style rejects light update during transition
      }
      try {
        map.setSky(sky as never);
      } catch {
        // Ignore if style does not support sky
      }

      syncBuildingFeatureStates(map);
    },
    [syncBuildingFeatureStates]
  );

  const syncUrlHash = useCallback((map: maplibregl.Map) => {
    const snap = latestRef.current;
    const center = map.getCenter();
    const hiddenLayers = snap.layers
      .filter((l) => {
        const st = snap.layerState[l.id];
        return st ? !st.visible : !l.defaultVisible;
      })
      .map((l) => l.id);

    const hash = encodeUrlState({
      center: [center.lng, center.lat],
      zoom: map.getZoom(),
      pitch: map.getPitch(),
      bearing: map.getBearing(),
      theme: snap.theme,
      colorMode: snap.buildingColorMode,
      populationSource: snap.populationSource,
      demSource: snap.demSource,
      terrainEnabled: snap.terrainEnabled,
      terrainExaggeration: snap.terrainExaggeration,
      sunHour: snap.sunHour,
      hiddenLayers,
      view: decodeUrlState(window.location.hash).view,
      place: PLACE_SLUG,
    });

    // Keep the Reports deep link (owned by ReportsPanel) when the camera rewrites the hash.
    const reports = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('reports');
    const withReports = reports ? `${hash || '#'}${hash ? '&' : ''}reports=${encodeURIComponent(reports)}` : hash;
    const nextUrl = withReports || window.location.pathname + window.location.search;
    window.history.replaceState(null, '', nextUrl);
  }, []);

  // Initialize MapLibre + MapLibreOverlay once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    ensurePmtilesProtocol();

    const map = new maplibregl.Map({
      container,
      style: getBasemapStyle(latestRef.current.theme),
      center: initialUrlState.center ?? getPlaceMeta().homeView.center,
      zoom: initialUrlState.zoom ?? getPlaceMeta().homeView.zoom,
      pitch: initialUrlState.pitch ?? getPlaceMeta().homeView.pitch,
      bearing: initialUrlState.bearing ?? getPlaceMeta().homeView.bearing,
      maxPitch: 85,
      canvasContextAttributes: { antialias: true },
      attributionControl: {
        compact: true,
        customAttribution:
          'Data © OpenStreetMap contributors (ODbL), Overture Maps, Project NOAH (UP), PSA, WorldPop, ESA WorldCover (CC BY 4.0)',
      },
    });

    mapRef.current = map;
    if (import.meta.env.DEV) (window as unknown as { __twinMap?: unknown }).__twinMap = map;
    if (window.matchMedia('(max-width: 720px)').matches) {
      // Start with the credits collapsed behind the (i) button on phones.
      const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      attrib?.classList.remove('maplibregl-compact-show');
      attrib?.removeAttribute('open');
    }
    // Panning away stops following a traveller; a two-finger pinch or twist (zoom, orbit) does not.
    map.on('dragstart', (e) => {
      const oe = (e as { originalEvent?: Event }).originalEvent;
      if (oe && 'touches' in oe && (oe as TouchEvent).touches.length > 1) return;
      setFollowAgent(false);
    });
    map.on('moveend', scheduleGroundRefresh);
    map.on('sourcedata', (e) => {
      if (e.sourceId?.startsWith(TERRAIN_SOURCE_ID) && e.isSourceLoaded) scheduleGroundRefresh();
    });
    onMapReady(map);

    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');

    const overlay = new MapLibreOverlay({
      interleaved: true,
      layers: buildAllDeckLayers(),
    });
    overlayRef.current = overlay;
    map.addControl(overlay);

    const handleStyleLoad = () => {
      styleReadyRef.current = true;
      applyMapLibreScene(map);
      overlay.setProps({ layers: buildAllDeckLayers() });
    };

    const handleMoveEnd = () => {
      syncUrlHash(map);
    };

    let draggingVertexIdx: number | null = null;

    const handleMouseDown = (e: maplibregl.MapMouseEvent) => {
      const drawSt = getRecordsState().buildingDraw;
      if ((drawSt.tool !== 'edit' && drawSt.tool !== 'draw') || e.originalEvent.button !== 0) return;
      if (!map.getLayer(RECORDS_DRAFT_VERTICES_ID)) return;
      const box: [[number, number], [number, number]] = [
        [e.point.x - 9, e.point.y - 9],
        [e.point.x + 9, e.point.y + 9],
      ];
      const vHits = map.queryRenderedFeatures(box, { layers: [RECORDS_DRAFT_VERTICES_ID] });
      const idx = vHits[0]?.properties?.idx;
      if (typeof idx === 'number') {
        draggingVertexIdx = idx;
        map.dragPan.disable();
        map.getCanvas().style.cursor = 'grabbing';
        e.preventDefault();
      }
    };

    const handleMouseUp = () => {
      if (draggingVertexIdx !== null) {
        draggingVertexIdx = null;
        map.dragPan.enable();
      }
    };

    const handleContextMenu = (e: maplibregl.MapMouseEvent) => {
      const drawSt = getRecordsState().buildingDraw;
      if (drawSt.tool !== 'edit' && drawSt.tool !== 'draw') return;
      if (!map.getLayer(RECORDS_DRAFT_VERTICES_ID)) return;
      const box: [[number, number], [number, number]] = [
        [e.point.x - 9, e.point.y - 9],
        [e.point.x + 9, e.point.y + 9],
      ];
      const vHits = map.queryRenderedFeatures(box, { layers: [RECORDS_DRAFT_VERTICES_ID] });
      const idx = vHits[0]?.properties?.idx;
      if (typeof idx === 'number') {
        e.preventDefault();
        removeDrawVertex(idx);
      }
    };

    const handleDblClick = (e: maplibregl.MapMouseEvent) => {
      const drawSt = getRecordsState().buildingDraw;
      if (drawSt.tool === 'draw' && drawSt.draftVertices.length >= 3) {
        e.preventDefault();
        void commitDrawnBuilding().then((saved) => {
          if (saved) onNotify(`Created 3D building (${saved.payload.footprintM2} m², ${saved.payload.actualFloors}F)`);
        });
      }
    };

    const handleMouseMove = (e: maplibregl.MapMouseEvent) => {
      if (draggingVertexIdx !== null) {
        moveDrawVertex(draggingVertexIdx, [e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      cursorPendingRef.current = [e.lngLat.lng, e.lngLat.lat];
      if (cursorRafRef.current === null) {
        cursorRafRef.current = window.requestAnimationFrame(() => {
          cursorRafRef.current = null;
          const pos = cursorPendingRef.current;
          if (!pos) return;
          const elev = latestRef.current.sampleElevation(pos[0], pos[1]);
          setCursorTelemetry({ lon: pos[0], lat: pos[1], elev });
        });
      }

      const canvas = map.getCanvas();
      const recMove = getRecordsState();
      if (
        latestRef.current.measureMode !== 'off' ||
        latestRef.current.sitePickMode ||
        getPlanState().tool !== 'none' ||
        Boolean(recMove.placePinSpec) ||
        recMove.placeBuildingMode ||
        recMove.buildingDraw.tool !== 'none'
      ) {
        canvas.style.cursor = 'crosshair';
        return;
      }

      let hoveringDeck = false;
      try {
        const deckHit = overlay.pickObject({
          x: e.point.x,
          y: e.point.y,
          radius: 4,
        });
        hoveringDeck = Boolean(
          deckHit && (deckHit.object || (deckHit.layer && deckHit.index >= 0))
        );
      } catch {
        hoveringDeck = false;
      }

      const activeLayerIds = pickableLayerMetaRef.current
        .map((m) => m.mapLayerId)
        .filter((id) => Boolean(map.getLayer(id)));

      const picked =
        !hoveringDeck && activeLayerIds.length > 0
          ? pickMapFeature(map, e.point, activeLayerIds, BACKGROUND_PICK_LAYERS)
          : null;

      const hoveredBuilding =
        picked && (isBuildingLayerId(picked.layer?.id) || picked.layer?.id === BUILDINGS_LABELS_LAYER_ID)
          ? picked
          : undefined;
      const nextHoveredId =
        (hoveredBuilding?.properties?.id as string | number | undefined) ??
        hoveredBuilding?.id ??
        null;

      if (hoveredBuildingIdRef.current !== nextHoveredId) {
        if (
          hoveredBuildingIdRef.current !== null &&
          map.getSource(BUILDINGS_SOURCE_ID)
        ) {
          setBuildingState(map, hoveredBuildingIdRef.current, { hover: false });
        }
        hoveredBuildingIdRef.current = nextHoveredId;
        if (nextHoveredId !== null && map.getSource(BUILDINGS_SOURCE_ID)) {
          setBuildingState(map, nextHoveredId, { hover: true });
        }
      }

      const hasInteractiveHit =
        hoveringDeck || (picked !== null && !BACKGROUND_PICK_LAYERS.has(picked.layer?.id ?? ''));
      canvas.style.cursor = hasInteractiveHit ? 'pointer' : '';
    };

    const handleClick = (e: maplibregl.MapMouseEvent) => {
      if (latestRef.current.measureMode !== 'off') {
        onAddMeasurePoint([e.lngLat.lng, e.lngLat.lat]);
        return;
      }

      if (latestRef.current.sitePickMode && onPickSite) {
        onPickSite([e.lngLat.lng, e.lngLat.lat]);
        return;
      }

      // Plan view tools: pick roads / junctions, draw a road.
      if (getPlanState().tool !== 'none') {
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - 10, e.point.y - 10],
          [e.point.x + 10, e.point.y + 10],
        ];
        const present = (ids: string[]) => ids.filter((id) => Boolean(map.getLayer(id)));
        const lineIds = present([ROAD_INV_LINE_ID]);
        const junctionIds = present([ROAD_INV_JUNCTION_ID, ROAD_INV_JUNCTION_MINOR_ID]);
        const seg = lineIds.length
          ? map.queryRenderedFeatures(box, { layers: lineIds }).map((f) => f.properties?.seg).find((v) => typeof v === 'number')
          : undefined;
        const node = junctionIds.length
          ? map.queryRenderedFeatures(box, { layers: junctionIds }).map((f) => f.properties?.sim_node).find((v) => typeof v === 'number')
          : undefined;
        if (handlePlanClick({ lngLat: [e.lngLat.lng, e.lngLat.lat], segment: seg ?? null, junctionNode: node ?? null })) return;
      }

      const recState = getRecordsState();
      const drawSt = recState.buildingDraw;

      // 3D Building Graphical CRUD Tools: Draw, Edit, Split, Delete
      if (drawSt.tool !== 'none') {
        const pickBuildingAtPoint = () => {
          // 1. Check user-drawn / edited 3D buildings first
          if (map.getLayer(RECORDS_3D_EXTRUSION_ID)) {
            const hits3d = map.queryRenderedFeatures(e.point, { layers: [RECORDS_3D_EXTRUSION_ID] });
            const h = hits3d[0];
            if (h && typeof h.properties?.recordId === 'string') {
              const rec = recState.byId[h.properties.recordId];
              if (rec && rec.footprint) {
                return {
                  recordId: rec.id,
                  baselineId: rec.targetId ?? null,
                  ring: rec.footprint,
                  bclass: rec.payload.actualClass,
                  floors: rec.payload.actualFloors,
                  heightM: rec.payload.actualHeightM,
                  barangay: rec.barangay,
                  label: rec.payload.label,
                };
              }
            }
          }
          // 2. Check baseline Overture / OSM 3D buildings
          const bLayers = buildingLayerIds().filter((id) => Boolean(map.getLayer(id)));
          if (bLayers.length > 0) {
            const bHits = map.queryRenderedFeatures(e.point, { layers: bLayers });
            const bh = bHits[0];
            if (bh) {
              const ring = extractPrimaryRing(bh.geometry);
              const bid =
                bh.properties?.id !== undefined && bh.properties?.id !== null
                  ? String(bh.properties.id)
                  : bh.id !== undefined
                    ? String(bh.id)
                    : null;
              if (ring && bid) {
                const p = bh.properties ?? {};
                const h = Number(p.effective_height ?? p.height);
                const fl = Number(p.num_floors);
                let detectedBrgy = typeof p.barangay === 'string' ? p.barangay : undefined;
                if (!detectedBrgy && map.getLayer(BOUNDARIES_FILL_ID)) {
                  const brgyHit = map
                    .queryRenderedFeatures(e.point, { layers: [BOUNDARIES_FILL_ID] })
                    .find((f) => f.properties?.level === 'barangay' && typeof f.properties?.name === 'string');
                  if (brgyHit) detectedBrgy = String(brgyHit.properties.name).trim();
                }
                return {
                  recordId: null,
                  baselineId: bid,
                  ring,
                  bclass: typeof p.bclass === 'string' ? p.bclass : 'residential',
                  floors: Number.isFinite(fl) && fl > 0 ? fl : undefined,
                  heightM: Number.isFinite(h) && h > 0 ? h : undefined,
                  barangay: detectedBrgy,
                  label: typeof p.name === 'string' ? p.name : undefined,
                };
              }
            }
          }
          return null;
        };

        if (drawSt.tool === 'draw') {
          addDrawVertex([e.lngLat.lng, e.lngLat.lat]);
          return;
        }

        if (drawSt.tool === 'edit') {
          if (drawSt.draftVertices.length >= 3 && map.getLayer(RECORDS_DRAFT_MIDPOINTS_ID)) {
            const box: [[number, number], [number, number]] = [
              [e.point.x - 8, e.point.y - 8],
              [e.point.x + 8, e.point.y + 8],
            ];
            const mHit = map.queryRenderedFeatures(box, { layers: [RECORDS_DRAFT_MIDPOINTS_ID] })[0];
            const afterIdx = mHit?.properties?.afterIdx;
            if (typeof afterIdx === 'number') {
              insertDrawVertex(afterIdx, [e.lngLat.lng, e.lngLat.lat]);
              return;
            }
          }
          if (drawSt.draftVertices.length === 0) {
            const picked = pickBuildingAtPoint();
            if (picked) {
              beginEditBuilding(picked);
              onNotify('Drag corners to reshape · Click blue midpoints to add · Press Save Shape');
            } else {
              onNotify('Click directly on a 3D building to edit its shape');
            }
          }
          return;
        }

        if (drawSt.tool === 'split') {
          if (drawSt.draftVertices.length === 0) {
            const picked = pickBuildingAtPoint();
            if (picked) {
              beginSplitBuilding(picked);
              onNotify('Now click 2 points across the building to draw the split line');
            } else {
              onNotify('Click directly on a 3D building to select it for splitting');
            }
          } else {
            addSplitPoint([e.lngLat.lng, e.lngLat.lat]);
          }
          return;
        }

        if (drawSt.tool === 'delete') {
          const picked = pickBuildingAtPoint();
          if (picked) {
            void quickDeleteBuilding({
              recordId: picked.recordId,
              baselineId: picked.baselineId,
              coords: [e.lngLat.lng, e.lngLat.lat],
              barangay: picked.barangay,
              bclass: picked.bclass,
              floors: picked.floors,
              heightM: picked.heightM,
              footprintM2: Math.round(ringAreaM2(picked.ring)),
            }).then(() => {
              onNotify(
                picked.baselineId
                  ? 'Building demolished / hidden (revert anytime in Records Table)'
                  : 'Deleted custom 3D building'
              );
            });
          } else {
            onNotify('Click directly on a 3D building to delete it');
          }
          return;
        }
      }

      if (recState.placePinSpec || recState.placeBuildingMode) {
        const spec = recState.placePinSpec ?? {
          track: 'governance',
          entityType: 'custom_building',
          label: 'New Missing Building',
        };
        let detectedBarangay = '';
        let barangayApprox = false;
        if (map.getLayer(BOUNDARIES_FILL_ID)) {
          const bHits = map.queryRenderedFeatures(e.point, { layers: [BOUNDARIES_FILL_ID] });
          const bHit = bHits.find((f) => f.properties?.level === 'barangay' && typeof f.properties?.name === 'string');
          if (bHit) {
            detectedBarangay = String(bHit.properties.name).trim();
            const bSrc = String(bHit.properties.boundary_source ?? '');
            barangayApprox = bSrc.toLowerCase().includes('approximate');
          }
        }
        if (!detectedBarangay) {
          const list = latestRef.current.barangayAnalytics?.barangays ?? [];
          let bestDist = Infinity;
          for (const b of list) {
            if (!b.centroid) continue;
            const dx = b.centroid[0] - e.lngLat.lng;
            const dy = b.centroid[1] - e.lngLat.lat;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestDist) {
              bestDist = d2;
              detectedBarangay = b.name;
              barangayApprox = true;
            }
          }
        }
        setPlacePinSpec(null);
        setSelectedFeature({
          layerId: 'records-overlay',
          layerName: 'Field & Tax Records',
          id: `new-${spec.entityType}`,
          coordinates: [e.lngLat.lng, e.lngLat.lat],
          properties: {
            name: spec.label,
            mode: 'create',
            track: spec.track,
            entityType: spec.entityType,
            barangay: detectedBarangay,
            barangayApprox,
          },
        });
        return;
      }

      if (map.getLayer(RECORDS_CIRCLE_LAYER_ID) || map.getLayer(RECORDS_3D_EXTRUSION_ID)) {
        const recLayers = [RECORDS_CIRCLE_LAYER_ID, RECORDS_3D_EXTRUSION_ID].filter((id) => Boolean(map.getLayer(id)));
        const box: [[number, number], [number, number]] = [
          [e.point.x - 8, e.point.y - 8],
          [e.point.x + 8, e.point.y + 8],
        ];
        const recHits = map.queryRenderedFeatures(box, { layers: recLayers });
        const recHit = recHits[0];
        if (recHit && recHit.properties?.recordId) {
          const coords =
            recHit.geometry.type === 'Point'
              ? ([recHit.geometry.coordinates[0], recHit.geometry.coordinates[1]] as [number, number])
              : ([e.lngLat.lng, e.lngLat.lat] as [number, number]);
          setSelectedFeature({
            layerId: 'records-overlay',
            layerName: 'Field & Tax Records',
            id: String(recHit.properties.recordId),
            coordinates: coords,
            properties: {
              name: String(recHit.properties.label || 'Field Record'),
              recordId: String(recHit.properties.recordId),
              targetId: String(recHit.properties.targetId || ''),
            },
          });
          return;
        }
      }

      const wsState = getWaterState();
      if (wsState.damDrawMode) {
        addDamAxisPoint([e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      if (wsState.hydroPickMode) {
        handleHydroMapClick([e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      if (wsState.loaded && map.getLayer(WATERSHED_STREAMS_LINE_ID)) {
        const wsLayers = [WATERSHED_CANDIDATES_ID, WATERSHED_STREAMS_LINE_ID].filter((id) => map.getLayer(id));
        if (wsLayers.length > 0) {
          const nearest = pickMapFeature(map, e.point, wsLayers, NO_BACKGROUND_LAYERS);
          const hit =
            nearest && (typeof nearest.properties?.reach_id === 'number' || typeof nearest.properties?.id === 'number')
              ? nearest
              : undefined;
          if (hit) {
            const rid =
              typeof hit.properties?.reach_id === 'number'
                ? hit.properties.reach_id
                : (hit.properties?.id as number);
            selectWaterReach(rid);
            if (wsState.tab === 'screener') setWaterTab('catchment');
            return;
          }
        }
      }

      try {
        const deckHit = overlay.pickObject({
          x: e.point.x,
          y: e.point.y,
          radius: 4,
        });
        if (deckHit && (deckHit.object || (deckHit.layer && deckHit.index >= 0))) {
          return;
        }
      } catch {
        // Ignore if deck is mid-transition
      }

      const activeLayerIds = pickableLayerMetaRef.current
        .map((m) => m.mapLayerId)
        .filter((id) => Boolean(map.getLayer(id)));

      if (activeLayerIds.length === 0) {
        setSelectedFeature(null);
        setSelectedBarangayName(null);
        return;
      }

      // Nearby roads, junctions, streams and points win over the area under the cursor; the barangay
      // fill is chosen only when nothing else is within reach (see utils/mapPick.ts).
      const preferred = pickMapFeature(map, e.point, activeLayerIds, BACKGROUND_PICK_LAYERS);

      if (!preferred) {
        setSelectedFeature(null);
        setSelectedBarangayName(null);
        return;
      }

      const meta = pickableLayerMetaRef.current.find(
        (m) => m.mapLayerId === preferred.layer?.id
      );

      const props = (preferred.properties ?? {}) as Record<string, unknown>;
      const isBuildingOrLabel =
        isBuildingLayerId(preferred.layer?.id) ||
        preferred.layer?.id === BUILDINGS_LABELS_LAYER_ID;
      const featureId =
        (typeof props.id === 'string' || typeof props.id === 'number'
          ? props.id
          : undefined) ?? preferred.id;

      if (
        preferred.layer?.id === BOUNDARIES_FILL_ID &&
        props.level === 'barangay' &&
        typeof props.name === 'string' &&
        props.name.trim()
      ) {
        setSelectedBarangayName(props.name.trim());
      }

      const nextFeature: SelectedFeature = {
        layerId: isBuildingOrLabel
          ? 'buildings'
          : meta?.def.id ?? preferred.layer?.id ?? 'unknown',
        layerName: isBuildingOrLabel
          ? '3D Buildings'
          : meta?.def.name ?? preferred.layer?.id ?? 'Layer',
        id: featureId,
        coordinates: [e.lngLat.lng, e.lngLat.lat],
        properties: props,
      };
      setSelectedFeature(nextFeature);
    };

    map.on('style.load', handleStyleLoad);
    map.on('moveend', handleMoveEnd);
    map.on('mousedown', handleMouseDown);
    map.on('mouseup', handleMouseUp);
    map.on('contextmenu', handleContextMenu);
    map.on('dblclick', handleDblClick);
    map.on('mousemove', handleMouseMove);
    map.on('click', handleClick);

    return () => {
      styleReadyRef.current = false;
      if (cursorRafRef.current !== null) {
        window.cancelAnimationFrame(cursorRafRef.current);
        cursorRafRef.current = null;
      }
      map.off('style.load', handleStyleLoad);
      map.off('moveend', handleMoveEnd);
      map.off('mousedown', handleMouseDown);
      map.off('mouseup', handleMouseUp);
      map.off('contextmenu', handleContextMenu);
      map.off('dblclick', handleDblClick);
      map.off('mousemove', handleMouseMove);
      map.off('click', handleClick);
      onMapReady(null);
      mapRef.current = null;
      overlayRef.current = null;
      map.remove();
    };
  }, [
    applyMapLibreScene,
    buildAllDeckLayers,
    initialUrlState.bearing,
    initialUrlState.center,
    initialUrlState.pitch,
    initialUrlState.zoom,
    onAddMeasurePoint,
    onMapReady,
    onPickSite,
    setSelectedBarangayName,
    setSelectedFeature,
    syncUrlHash,
  ]);

  // Switch basemap style cleanly when theme or Google Satellite API key changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const trimmedKey = googleMapsApiKey.trim();
    // Google satellite uses the official Map Tiles API when a key is set, otherwise Google's tile servers directly.
    const useGoogleApi = theme === 'satellite' && satelliteSource === 'google' && !!trimmedKey;
    const styleKey =
      theme === 'satellite'
        ? useGoogleApi
          ? `satellite:google-api:${trimmedKey}`
          : `satellite:${satelliteSource}`
        : `${theme}:default`;

    if (prevStyleKeyRef.current === styleKey) return;
    const prevKey = prevStyleKeyRef.current;
    prevStyleKeyRef.current = styleKey;

    let cancelled = false;
    let applied = false;

    async function applyThemeStyle() {
      if (!map) return;
      const swapStyle = (nextStyle: string | StyleSpecification) => {
        styleReadyRef.current = false;
        try {
          if (map.getTerrain()) {
            map.setTerrain(null);
          }
        } catch {
          // Ignore if terrain already cleared
        }
        map.setStyle(nextStyle, { diff: false });
        applied = true;
      };

      if (useGoogleApi) {
        try {
          const sessionData = await createGoogleSatelliteSession(trimmedKey);
          if (cancelled) return;
          swapStyle(buildGoogleSatelliteStyle(sessionData.session, trimmedKey));
          return;
        } catch (err) {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : 'Session error';
          onNotify(`Google Map Tiles API unavailable (${msg}); using Google tiles without a key`);
          swapStyle(buildGoogleKeylessStyle('s'));
          return;
        }
      }

      if (theme === 'satellite' && satelliteSource !== 'esri') {
        if (cancelled) return;
        swapStyle(buildGoogleKeylessStyle(satelliteSource === 'google-hybrid' ? 'y' : 's'));
        return;
      }

      if (theme === 'night') {
        const dataBase = `${import.meta.env?.BASE_URL ?? '/'}data/_region/`;
        const meta = await loadNightLightsMeta(dataBase);
        if (cancelled) return;
        swapStyle(buildNightStyle(meta, dataBase));
        return;
      }

      if (cancelled) return;
      swapStyle(getBasemapStyle(theme));
    }

    void applyThemeStyle();
    return () => {
      cancelled = true;
      // Cancelled before the (async) swap: forget the key so the next run applies it (StrictMode re-runs effects).
      if (!applied) prevStyleKeyRef.current = prevKey;
    };
  }, [theme, googleMapsApiKey, satelliteSource, onNotify]);

  // Re-apply MapLibre layer visibility, styles, terrain, sun light, and selection
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (styleReadyRef.current) {
      applyMapLibreScene(map);
    }
    syncUrlHash(map);
  }, [
    layers,
    layerState,
    theme,
    buildingColorMode,
    populationSource,
    demSource,
    buildingConfidenceFilter,
    powerGridFilters,
    roadInventoryColorBy,
    socioHeatmapMetric,
    barangayChoropleth,
    barangayAnalytics,
    selectedBarangayName,
    setSelectedBarangayName,
    poiCategoryFilter,
    buildingPois,
    terrainEnabled,
    terrainExaggeration,
    demManifest,
    sunHour,
    selectedFeature,
    applyMapLibreScene,
    syncUrlHash,
  ]);

  // Sync interleaved deck.gl layers and live measure geometry
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    overlay.setProps({ layers: buildAllDeckLayers() });
  }, [
    layers,
    layerState,
    theme,
    buildingColorMode,
    buildingConfidenceFilter,
    terrainEnabled,
    terrainExaggeration,
    demManifest,
    sunHour,
    selectedFeature,
    selectedAgentRoute,
    measureMode,
    measurePoints,
    siteCenter,
    siteRadiusM,
    profileHoverCoord,
    mobilityLoadedTick,
    buildAllDeckLayers,
  ]);

  useEffect(() => {
    const onPowerGridUpdated = () => {
      const map = mapRef.current;
      if (!map) return;
      const src = map.getSource(POWER_GRID_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (src) {
        const base = import.meta.env?.BASE_URL ?? '/';
        src.setData(`${base}data/_region/power_grid.geojson?t=${Date.now()}`);
      }
    };
    window.addEventListener('twin:power-grid-updated', onPowerGridUpdated);
    return () => window.removeEventListener('twin:power-grid-updated', onPowerGridUpdated);
  }, []);

  useEffect(() => {
    if (selectedFeature?.layerId !== 'mobility') {
      selectedAgentRef.current = null;
      setTripBuildingHighlights(null, null);
    }
  }, [selectedFeature, setTripBuildingHighlights]);

  const mobilityVisible = Boolean(layerState.mobility?.visible);
  const mobilityOpacity = layerState.mobility?.opacity ?? 0.95;

  // Active LGU switched (place switcher or following the view): update the active simulation pointer and
  // per-LGU map images. Cached LGU simulations stay alive so panning with traffic sim on is seamless.
  const placeVersionSeenRef = useRef(placeVersion);
  useEffect(() => {
    if (placeVersion === placeVersionSeenRef.current) return;
    placeVersionSeenRef.current = placeVersion;
    const activeEntry = mobilitySimsRef.current.get(PLACE_SLUG);
    setActiveSimulation(activeEntry?.sim ?? null, true);
    overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
    const map = mapRef.current;
    if (!map) return;
    for (const id of PLACE_SCOPED_LAYERS) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of PLACE_SCOPED_SOURCES) if (map.getSource(id)) map.removeSource(id);
    if (styleReadyRef.current) applyMapLibreScene(map);
    syncUrlHash(map);
  }, [placeVersion, buildAllDeckLayers, applyMapLibreScene, syncUrlHash]);

  // Province-wide tiles: after the map settles, make the LGU at the centre of the view the active one (its
  // simulation, reports and search). Not when zoomed far out, and not while a simulation is playing on screen.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !followView) return;
    const base = import.meta.env?.BASE_URL ?? '/';
    const outlines = loadLguOutlines(base);
    if (!outlines) return;
    let timer: number | null = null;
    const check = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const snap = latestRef.current;
        if (map.getZoom() < FOLLOW_MIN_ZOOM) return;
        if (snap.layerState.mobility?.visible && snap.mobilityPlaying) return;
        void outlines.then((list) => {
          const c = map.getCenter();
          const slug = lguAt(list, c.lng, c.lat);
          if (slug && slug !== PLACE_SLUG) {
            setActivePlace(base, slug).catch((err: Error) => onNotify(`Could not switch to ${slug}: ${err.message}`));
          }
        });
      }, FOLLOW_DEBOUNCE_MS);
    };
    map.on('moveend', check);
    return () => {
      map.off('moveend', check);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [followView, onNotify]);

  // Helper to build MobilitySimParams for a specific LGU slug
  const buildMobilityParams = useCallback((slug: string): MobilitySimParams => {
    const snap = latestRef.current;
    return {
      targetAgents: snap.mobilityAgentCount,
      betaScale: snap.mobilityBetaScale,
      enabledModes: snap.mobilityEnabledModes,
      selectedBarangayName: slug === PLACE_SLUG ? snap.selectedBarangayName : null,
      barangayFilter: snap.mobilityBarangayFilter,
      terrainEnabled: snap.terrainEnabled,
      terrainExaggeration: snap.terrainExaggeration,
      opacity: snap.layerState.mobility?.opacity ?? 0.95,
      congestionEnabled: snap.mobilityCongestionEnabled,
      congestionLoadScale: snap.mobilityCongestionLoad,
      signalsEnabled: snap.mobilitySignalsEnabled,
      signalControlMode: snap.mobilitySignalControlMode,
      gravityLambdaKm: snap.mobilityGravityLambda,
      attrBlend: snap.mobilityAttrBlend,
      colorMode: snap.mobilityColorMode,
    };
  }, []);

  // Lazily fetch and simulate all LGUs currently in view when the mobility layer is visible
  useEffect(() => {
    if (!mobilityVisible) {
      for (const ctrl of mobilityAbortControllersRef.current.values()) ctrl.abort();
      mobilityAbortControllersRef.current.clear();
      mobilityLoadingSlugsRef.current.clear();
      for (const entry of mobilitySimsRef.current.values()) entry.sim.setLive(false);
      return;
    }

    const base = import.meta.env?.BASE_URL ?? '/';
    const outlinesPromise = loadLguOutlines(base);
    let disposed = false;

    const refreshVisibleStatsAndLayers = () => {
      const snap = latestRef.current;
      const statsList: MobilitySimStats[] = [];
      for (const slug of mobilityVisibleSlugsRef.current) {
        const entry = mobilitySimsRef.current.get(slug);
        if (!entry) continue;
        statsList.push(entry.sim.refreshVisuals(buildMobilityParams(slug), mobilitySimTimeRef.current));
        entry.congestedRoads =
          snap.mobilityShowCongestedRoads && snap.mobilityCongestionEnabled
            ? entry.sim.getCongestedEdges(snap.terrainEnabled, snap.terrainExaggeration)
            : [];
      }
      mobilityFrameTickRef.current += 1;
      if (statsList.length > 0) setMobilityStats(aggregateMobilityStats(statsList));
      overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
    };

    const syncVisibleLgus = async () => {
      if (disposed) return;
      const map = mapRef.current;
      let nextSlugs: string[] = [PLACE_SLUG];
      if (map && outlinesPromise) {
        const list = await outlinesPromise;
        if (disposed) return;
        if (list.length > 0) {
          const b = map.getBounds();
          const c = map.getCenter();
          const inView = lgusInBounds(
            list,
            [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
            [c.lng, c.lat],
            MAX_VISIBLE_SIM_LGUS
          );
          if (inView.length > 0) nextSlugs = inView;
        }
      }

      const prevSlugs = mobilityVisibleSlugsRef.current;
      mobilityVisibleSlugsRef.current = nextSlugs;
      const nextSet = new Set(nextSlugs);
      const now = performance.now();

      // Abort fetches for LGUs that left the viewport
      for (const [slug, ctrl] of mobilityAbortControllersRef.current.entries()) {
        if (!nextSet.has(slug)) {
          ctrl.abort();
          mobilityAbortControllersRef.current.delete(slug);
          mobilityLoadingSlugsRef.current.delete(slug);
        }
      }

      // Pause workers for off-screen LGUs and evict oldest beyond cache limit
      for (const [slug, entry] of mobilitySimsRef.current.entries()) {
        if (nextSet.has(slug)) {
          entry.lastUsedMs = now;
          entry.sim.setLive(true);
        } else {
          entry.sim.setLive(false);
        }
      }
      if (mobilitySimsRef.current.size > MAX_CACHED_SIM_LGUS) {
        const offscreen = Array.from(mobilitySimsRef.current.values())
          .filter((e) => !nextSet.has(e.slug))
          .sort((a, b) => a.lastUsedMs - b.lastUsedMs);
        while (mobilitySimsRef.current.size > MAX_CACHED_SIM_LGUS && offscreen.length > 0) {
          const victim = offscreen.shift()!;
          victim.sim.setLive(false);
          mobilitySimsRef.current.delete(victim.slug);
        }
      }

      // Ensure activeSimulation points to PLACE_SLUG's sim (or primary visible sim)
      const primaryEntry =
        mobilitySimsRef.current.get(PLACE_SLUG) ??
        mobilitySimsRef.current.get(nextSlugs[0]);
      if (primaryEntry && getActiveSimulation() !== primaryEntry.sim) {
        setActiveSimulation(primaryEntry.sim, true);
      }

      let changed =
        prevSlugs.length !== nextSlugs.length ||
        prevSlugs.some((s, i) => s !== nextSlugs[i]);

      if (changed) {
        refreshVisibleStatsAndLayers();
        setMobilityLoadedTick((t) => t + 1);
      }

      // Fetch any visible LGUs not yet loaded
      for (const slug of nextSlugs) {
        if (
          mobilitySimsRef.current.has(slug) ||
          mobilityLoadingSlugsRef.current.has(slug) ||
          mobilityFailedSlugsRef.current.has(slug)
        ) {
          continue;
        }
        mobilityLoadingSlugsRef.current.add(slug);
        const controller = new AbortController();
        mobilityAbortControllersRef.current.set(slug, controller);

        loadMobilityDataset(base, controller.signal, slug)
          .then((dataset) => {
            if (disposed || controller.signal.aborted) return;
            const live = slug === PLACE_SLUG ? liveScenario() : null;
            const simDataset = live?.dataset ?? dataset;
            const sim = new MobilitySimulation(simDataset);
            if (live?.signalTimings.length) applySignalTimings(sim, live.signalTimings);
            attachHomeVehicles(sim, simDataset);
            if (slug === PLACE_SLUG) mobilitySimLiveVersionRef.current = getPlanState().liveVersion;

            const isVisibleNow = mobilityVisibleSlugsRef.current.includes(slug);
            if (isVisibleNow) sim.setLive(true);

            mobilitySimsRef.current.set(slug, {
              slug,
              baseDataset: dataset,
              dataset: simDataset,
              sim,
              congestedRoads: [],
              lastUsedMs: performance.now(),
            });

            if (slug === PLACE_SLUG || !getActiveSimulation()) {
              setActiveSimulation(sim, true);
            }
            scheduleGroundRefresh();

            if (import.meta.env.DEV && slug === PLACE_SLUG) {
              (window as unknown as { __twinDebug?: unknown }).__twinDebug = {
                sim,
                getMap: () => mapRef.current,
              };
            }

            if (isVisibleNow) {
              refreshVisibleStatsAndLayers();
              setMobilityLoadedTick((t) => t + 1);
            }
          })
          .catch((err) => {
            if (disposed || controller.signal.aborted) return;
            mobilityFailedSlugsRef.current.add(slug);
            if (slug === PLACE_SLUG || mobilitySimsRef.current.size === 0) {
              const msg = err instanceof Error ? err.message : 'Network unavailable';
              onNotify(`Mobility swarm data unavailable (${msg})`);
            }
          })
          .finally(() => {
            mobilityLoadingSlugsRef.current.delete(slug);
            mobilityAbortControllersRef.current.delete(slug);
          });
      }
    };

    void syncVisibleLgus();

    const map = mapRef.current;
    let moveTimer: number | null = null;
    const onMoveThrottled = () => {
      if (moveTimer !== null) return;
      moveTimer = window.setTimeout(() => {
        moveTimer = null;
        void syncVisibleLgus();
      }, 250);
    };
    const onMoveEnd = () => {
      if (moveTimer !== null) {
        window.clearTimeout(moveTimer);
        moveTimer = null;
      }
      void syncVisibleLgus();
    };

    if (map) {
      map.on('move', onMoveThrottled);
      map.on('moveend', onMoveEnd);
    }

    return () => {
      disposed = true;
      if (moveTimer !== null) window.clearTimeout(moveTimer);
      if (map) {
        map.off('move', onMoveThrottled);
        map.off('moveend', onMoveEnd);
      }
      for (const ctrl of mobilityAbortControllersRef.current.values()) ctrl.abort();
      mobilityAbortControllersRef.current.clear();
      mobilityLoadingSlugsRef.current.clear();
    };
  }, [mobilityVisible, buildAllDeckLayers, buildMobilityParams, onNotify, scheduleGroundRefresh, setMobilityStats, placeVersion]);

  // Sync external time scrub (from slider) into simulation clock and refresh visuals
  useEffect(() => {
    if (Math.abs(mobilityTimeHours - mobilityLastSyncedTimeRef.current) <= 1e-5) {
      return;
    }
    mobilitySimTimeRef.current = mobilityTimeHours;
    mobilityLastSyncedTimeRef.current = mobilityTimeHours;

    if (!mobilityVisible) return;
    const snap = latestRef.current;
    const statsList: MobilitySimStats[] = [];
    for (const slug of mobilityVisibleSlugsRef.current) {
      const entry = mobilitySimsRef.current.get(slug);
      if (!entry) continue;
      statsList.push(entry.sim.refreshVisuals(buildMobilityParams(slug), mobilityTimeHours));
      entry.congestedRoads =
        snap.mobilityShowCongestedRoads && snap.mobilityCongestionEnabled
          ? entry.sim.getCongestedEdges(snap.terrainEnabled, snap.terrainExaggeration)
          : [];
    }
    if (statsList.length === 0) return;
    mobilityFrameTickRef.current += 1;
    setMobilityStats(aggregateMobilityStats(statsList));
    overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
  }, [
    mobilityTimeHours,
    mobilityVisible,
    mobilityOpacity,
    buildAllDeckLayers,
    buildMobilityParams,
    setMobilityStats,
  ]);

  // Refresh visuals immediately when filter/style/terrain parameters change while paused
  useEffect(() => {
    if (!mobilityVisible || mobilityPlaying) return;

    const statsList: MobilitySimStats[] = [];
    for (const slug of mobilityVisibleSlugsRef.current) {
      const entry = mobilitySimsRef.current.get(slug);
      if (!entry) continue;
      statsList.push(
        entry.sim.refreshVisuals(
          {
            targetAgents: mobilityAgentCount,
            betaScale: mobilityBetaScale,
            enabledModes: mobilityEnabledModes,
            selectedBarangayName: slug === PLACE_SLUG ? selectedBarangayName : null,
            barangayFilter: mobilityBarangayFilter,
            terrainEnabled,
            terrainExaggeration,
            opacity: mobilityOpacity,
            congestionEnabled: mobilityCongestionEnabled,
            congestionLoadScale: mobilityCongestionLoad,
            signalsEnabled: mobilitySignalsEnabled,
            signalControlMode: mobilitySignalControlMode,
            gravityLambdaKm: latestRef.current.mobilityGravityLambda,
            attrBlend: latestRef.current.mobilityAttrBlend,
            colorMode: mobilityColorMode,
          },
          mobilitySimTimeRef.current
        )
      );
      entry.congestedRoads =
        mobilityShowCongestedRoads && mobilityCongestionEnabled
          ? entry.sim.getCongestedEdges(terrainEnabled, terrainExaggeration)
          : [];
    }
    if (statsList.length === 0) return;
    mobilityFrameTickRef.current += 1;
    setMobilityStats(aggregateMobilityStats(statsList));
    overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
  }, [
    mobilityVisible,
    mobilityPlaying,
    mobilityAgentCount,
    mobilityBetaScale,
    mobilityEnabledModes,
    selectedBarangayName,
    mobilityBarangayFilter,
    mobilityCongestionEnabled,
    mobilityCongestionLoad,
    mobilityColorMode,
    mobilityShowCongestedRoads,
    mobilitySignalsEnabled,
    mobilitySignalControlMode,
    mobilityShowSignals,
    terrainEnabled,
    terrainExaggeration,
    mobilityOpacity,
    mobilityLoadedTick,
    buildAllDeckLayers,
    setMobilityStats,
  ]);

  // Drive 60 FPS mobility animation loop when visible and playing
  useEffect(() => {
    const hasLoadedVisible = mobilityVisibleSlugsRef.current.some((s) =>
      mobilitySimsRef.current.has(s)
    );
    if (!mobilityVisible || !mobilityPlaying || !hasLoadedVisible) {
      return;
    }

    let rafId = 0;
    let lastFrameMs = performance.now();
    mobilityLastUiSyncMsRef.current = lastFrameMs;
    mobilityLastRibbonMsRef.current = lastFrameMs;

    const tick = (now: number) => {
      const dtRealSec = Math.min(0.1, Math.max(0, (now - lastFrameMs) / 1000));
      lastFrameMs = now;

      const snap = latestRef.current;
      const nextHours =
        (mobilitySimTimeRef.current + (dtRealSec * snap.mobilitySpeed) / 3600) % 24;
      mobilitySimTimeRef.current = nextHours;

      const statsList: MobilitySimStats[] = [];
      const refreshRibbon = now - mobilityLastRibbonMsRef.current >= 500;
      if (refreshRibbon) mobilityLastRibbonMsRef.current = now;

      for (const slug of mobilityVisibleSlugsRef.current) {
        const entry = mobilitySimsRef.current.get(slug);
        if (!entry) continue;
        statsList.push(
          entry.sim.step(dtRealSec, snap.mobilitySpeed, nextHours, buildMobilityParams(slug))
        );
        if (refreshRibbon) {
          entry.congestedRoads =
            snap.mobilityShowCongestedRoads && snap.mobilityCongestionEnabled
              ? entry.sim.getCongestedEdges(snap.terrainEnabled, snap.terrainExaggeration)
              : [];
        }
      }

      if (statsList.length === 0) return;

      const selAgent = selectedAgentRef.current;
      const selAgentSim = selAgent ? mobilitySimsRef.current.get(selAgent.slug)?.sim : undefined;
      let agentArrived = false;
      if (selAgent && selAgentSim) {
        const pos = selAgentSim.getAgentPosition(selAgent.index, selAgent.serial);
        if (!pos) {
          agentArrived = true;
        } else if (snap.followAgent) {
          // Leave the camera alone while the user zooms or orbits (jumpTo would cancel the gesture), then glide
          // back onto the traveller instead of snapping.
          const map = mapRef.current;
          if (map && !map.isMoving()) {
            const c = map.getCenter();
            const k = FOLLOW_GLIDE;
            map.jumpTo({ center: [c.lng + (pos[0] - c.lng) * k, c.lat + (pos[1] - c.lat) * k] });
          }
        }
      }

      mobilityFrameTickRef.current += 1;
      overlayRef.current?.setProps({ layers: buildAllDeckLayers() });

      if (selAgent && agentArrived) {
        // Trip finished: freeze the card at 100 %, stop following, keep route + endpoints.
        selectedAgentRef.current = null;
        setFollowAgent(false);
        const last = latestRef.current.selectedFeature;
        if (last && last.layerId === 'mobility') {
          setSelectedFeature({
            ...last,
            properties: {
              ...last.properties,
              arrived: true,
              progress_pct: 100,
              eta_min: 0,
              speed_kmh: 0,
              remaining_km: 0,
              travelled_km: last.properties?.distance_km ?? 0,
            },
          });
        }
      }

      if (now - mobilityLastUiSyncMsRef.current >= 250) {
        if (selectedAgentRef.current) {
          const liveSel = selectedAgentRef.current;
          const liveSim = mobilitySimsRef.current.get(liveSel.slug)?.sim;
          const liveInfo = liveSim?.getAgentInfo(
            liveSel.index,
            snap.terrainEnabled,
            snap.terrainExaggeration,
            snap.mobilityCongestionEnabled,
            liveSel.serial
          );
          const lastFeature = latestRef.current.selectedFeature;
          if (liveInfo && lastFeature && lastFeature.layerId === 'mobility') {
            setSelectedFeature({
              ...lastFeature,
              coordinates: liveInfo.coordinates,
              properties: buildAgentFeatureProps(liveInfo, false),
            });
          }
        } else {
          const lastFeature = latestRef.current.selectedFeature;
          if (lastFeature && lastFeature.layerId === 'junction-signal') {
            const jSlug = (lastFeature.properties?.lguSlug as string | undefined) ?? PLACE_SLUG;
            const jSnap = mobilitySimsRef.current
              .get(jSlug)
              ?.sim.getJunctionSnapshot(Number(lastFeature.id));
            if (jSnap) {
              setSelectedFeature({
                ...lastFeature,
                properties: { ...(jSnap as unknown as Record<string, unknown>), lguSlug: jSlug },
              });
            }
          }
        }
        mobilityLastUiSyncMsRef.current = now;
        mobilityLastSyncedTimeRef.current = nextHours;
        setMobilityTimeHours(nextHours);
        setMobilityStats(aggregateMobilityStats(statsList));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    mobilityVisible,
    mobilityPlaying,
    mobilityLoadedTick,
    buildAllDeckLayers,
    buildMobilityParams,
    setMobilityTimeHours,
    setMobilityStats,
  ]);

  // Plan view: redraw the scenario overlay when it changes, and swap the simulation onto the scenario
  // network (or back to today's) when "run in Simulate" changes.
  useEffect(() => {
    let overlaySeen = getPlanState().overlayVersion;
    return subscribePlan(() => {
      const st = getPlanState();
      const map = mapRef.current;
      if (map && st.overlayVersion !== overlaySeen) {
        overlaySeen = st.overlayVersion;
        updateScenarioOverlay(map);
      }
      const entry = mobilitySimsRef.current.get(PLACE_SLUG);
      if (!entry || st.liveVersion === mobilitySimLiveVersionRef.current) return;
      mobilitySimLiveVersionRef.current = st.liveVersion;
      const live = liveScenario();
      const ds = live?.dataset ?? entry.baseDataset;
      entry.dataset = ds;
      const sim = new MobilitySimulation(ds);
      if (live?.signalTimings.length) applySignalTimings(sim, live.signalTimings);
      attachHomeVehicles(sim, ds);
      if (mobilityVisibleSlugsRef.current.includes(PLACE_SLUG)) sim.setLive(true);
      entry.sim.setLive(false);
      entry.sim = sim;
      setActiveSimulation(sim, true);
      overlayRef.current?.setProps({ layers: buildAllDeckLayers() });
      onNotify(live ? `Simulating scenario “${st.scenario?.name ?? ''}”` : 'Simulating today’s network');
    });
  }, [buildAllDeckLayers, onNotify]);

  // Water view: redraw watershed overlays (candidates, upstream catchment, dam axis, reservoir) on store updates
  useEffect(() => {
    let overlaySeen = getWaterState().overlayVersion;
    return subscribeWater(() => {
      const st = getWaterState();
      const map = mapRef.current;
      if (map && st.overlayVersion !== overlaySeen) {
        overlaySeen = st.overlayVersion;
        updateWatershedOverlay(map);
      }
      if (map) {
        map.getCanvas().style.cursor = st.damDrawMode || st.hydroPickMode ? 'crosshair' : '';
      }
    });
  }, []);

  // Governance CRUD: redraw records overlay pins & sync crosshair cursor for placeBuildingMode
  useEffect(() => {
    let overlaySeen = getRecordsState().overlayVersion;
    return subscribeRecords(() => {
      const st = getRecordsState();
      const map = mapRef.current;
      if (map && st.overlayVersion !== overlaySeen) {
        overlaySeen = st.overlayVersion;
        updateRecordsOverlay(map);
      }
      if (map && (st.placePinSpec || st.placeBuildingMode || st.buildingDraw.tool !== 'none')) {
        map.getCanvas().style.cursor = 'crosshair';
      } else if (map && !getWaterState().damDrawMode && !getWaterState().hydroPickMode) {
        map.getCanvas().style.cursor = '';
      }
    });
  }, []);

  // Keep cursor synchronized with measure and site-pick modes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor =
      measureMode !== 'off' || sitePickMode ? 'crosshair' : '';
  }, [measureMode, sitePickMode]);

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      setDragOver(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (!/\.(geo)?json$/i.test(file.name)) {
      onNotify('Drop a .geojson or .json file to mount it on the map');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as GeoJSON.GeoJSON;
      const name = file.name.replace(/\.(geo)?json$/i, '') || 'Dropped GeoJSON';
      const def = createGeoJsonLayerDef({ name, geojson: parsed });
      registerLayer(def);
      onNotify(`Mounted "${name}"`);
    } catch {
      onNotify(`Could not parse "${file.name}" as GeoJSON`);
    }
  };

  return (
    <div
      className={`twin-viewport ${dragOver ? 'drop-active' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
    >
      <div
        ref={containerRef}
        style={{ width: '100%', height: '100%' }}
        aria-label={`${getPlaceMeta().displayName} 3D Digital Twin Map`}
      />
      {cursorTelemetry && (
        <div
          className="hud-cursor-telemetry glass-panel"
          aria-live="off"
          title="Cursor coordinates & Copernicus GLO-30 ground elevation"
        >
          <Mountain size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span>
            {cursorTelemetry.lat.toFixed(4)}° N, {cursorTelemetry.lon.toFixed(4)}° E
          </span>
          <span className="telemetry-sep" aria-hidden="true">
            ·
          </span>
          <strong style={{ color: 'var(--text-primary)' }}>
            {formatElevation(cursorTelemetry.elev)}
          </strong>
        </div>
      )}
    </div>
  );
}
